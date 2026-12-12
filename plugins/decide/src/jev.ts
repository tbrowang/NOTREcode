import { Clock, Effect, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { ContentHash } from '@notrecode/kernel/hash'
import { jevDefaults, type JevConfig } from './config.ts'
import { judgePrompt } from './rules.ts'

/**
 * TypeSafe's Jev classifier as a `decide.ask` second opinion. The wire shape is `@dshfiles/jev`'s (`POST
 * /v1/systemone`: one Noul question, the material in `state`, the bearer key in the header), so the owner's existing
 * key answers the same way here. Nothing in this module is fatal to a verdict: a missing key, a timeout, a refused
 * status, an unreadable answer or a spent budget abstains, and the caller judges with the rule it already had.
 */

/** Resolves the configured `secret:ALIAS` server-side; the runtime passes its Secrets service. */
export type ResolveSecret = (ref: string) => Effect.Effect<Redacted.Redacted<string>, { readonly message: string; readonly hint?: string }>

/** Why a call abstained. Each one is expected: the caller falls back to its own rule and the record says why. */
const jevAbstainReasons = ['budget', 'missing-secret', 'timeout', 'transport', 'status', 'unreadable'] as const
export type JevAbstain = (typeof jevAbstainReasons)[number]

/** What one attempt gave: a verdict, or the reason the caller should decide for itself. */
type JevAttempt =
  | {
      readonly _tag: 'Classified'
      /** The verdict the probability maps to at the configured threshold. */
      readonly verdict: 'pass' | 'fail'
      readonly reason: string
      /** Jev's own probability that the criteria hold. */
      readonly probability: number
      /** Served from the verdict cache: no call was made. */
      readonly cached: boolean
    }
  | {
      readonly _tag: 'Abstained'
      readonly reason: JevAbstain
      readonly message: string
      /** The one next step in the user's words. */
      readonly hint: string
    }

/**
 * One recorded call, for audit: when it finished, how long it took, the verdict, Jev's probability, the tokens the
 * endpoint reported and a content address of the inputs. Never the key, never the question, the criteria or the text.
 */
export interface JevCall {
  /** Epoch milliseconds, from the Effect `Clock`. */
  readonly at: number
  /** A 64-bit address of the inputs: enough to find a call, never the text itself. */
  readonly input: string
  readonly outcome: 'verdict' | 'abstained'
  readonly verdict: 'pass' | 'fail' | null
  readonly probability: number | null
  readonly abstain: JevAbstain | null
  readonly hint: string | null
  readonly durationMillis: number
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly cached: boolean
}

/** The classifier one plugin generation owns: its cache, its budget and its audit ledger live as long as it does. */
export interface JevClassifier {
  readonly ask: (input: {
    readonly question: string
    readonly criteria: string
    readonly evidence?: string | undefined
  }) => Effect.Effect<JevAttempt, never, HttpClient.HttpClient>
  /** The calls this generation made, oldest first, bounded to the newest `auditEntries`. */
  readonly calls: () => ReadonlyArray<JevCall>
}

/** Calls kept for audit per generation: enough for a session's worth, bounded so a long run cannot grow. */
const auditEntries = 128

/** What a `false` answer means to Jev, next to the caller's own `true` criteria. */
const falseCriteria = 'the evidence does not show every condition the criteria require'

const tokenCount = Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1_000_000))

/** Jev's answer, as `@dshfiles/jev` decodes it. */
const JevAnswer = Schema.Struct({
  model: Schema.optionalKey(Schema.String),
  answers: Schema.Struct({
    verdict: Schema.Struct({
      type: Schema.Literal('noul'),
      noul: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
    }),
  }),
  usage: Schema.optionalKey(Schema.Struct({ input_tokens: Schema.optionalKey(tokenCount), output_tokens: Schema.optionalKey(tokenCount) })),
})

interface Unavailable {
  readonly _tag: 'JevUnavailable'
  readonly reason: 'timeout' | 'transport'
}

const unavailable = (reason: 'timeout' | 'transport'): Unavailable => ({ _tag: 'JevUnavailable', reason })

/** A 64-bit content address of the call's inputs: a cache key, not a security hash (the shape `plugins/runs` uses). */
const addressOf = (parts: ReadonlyArray<string>) => {
  return ContentHash.long(JSON.stringify(parts))
}

const rejectedHint = (status: number) => {
  if (status === 401 || status === 403)
    return 'Jev rejected the key: check the `credential` field of the `decide.jev` setting (the alias resolves from `NOTRECODE_SECRET_<ALIAS>`), store it with `notre secrets set <ALIAS>`, then retry. The judge turn decides meanwhile.'
  if (status === 429)
    return 'Jev rate limit reached: the judge turn decides until the limit clears; retry later, or lower `budget.calls` in the `decide.jev` setting so calls are spread out.'
  return `Jev answered HTTP ${status}: the judge turn decides meanwhile; retry, or turn Jev off with \`notre config unset decide.jev\`.`
}

/**
 * The classifier one generation owns. `config` is the decoded `decide.jev` section; `resolveSecret` is read once per
 * call that reaches the endpoint, so a key written after the plugin loaded works without a reload.
 */
export const makeJevClassifier = (options: { readonly config: JevConfig; readonly resolveSecret: ResolveSecret }) =>
  Effect.sync(() => {
    const settings = {
      endpoint: options.config.endpoint ?? jevDefaults.endpoint,
      model: options.config.model ?? jevDefaults.model,
      credential: options.config.credential ?? jevDefaults.credential,
      timeoutMillis: options.config.timeoutMillis ?? jevDefaults.timeoutMillis,
      threshold: options.config.threshold ?? jevDefaults.threshold,
      cacheEntries: options.config.cacheEntries ?? jevDefaults.cacheEntries,
      budgetCalls: options.config.budget?.calls ?? jevDefaults.budgetCalls,
      budgetWindowMillis: options.config.budget?.windowMillis ?? jevDefaults.budgetWindowMillis,
    }
    /** Verdicts by input address; insertion order is the eviction order. */
    const cache = new Map<string, { readonly verdict: 'pass' | 'fail'; readonly probability: number; readonly reason: string }>()
    const ledger: Array<JevCall> = []
    /** When each call that reached the endpoint started, trimmed to the budget window. */
    const spent: Array<number> = []

    const record = (call: JevCall) => {
      ledger.push(call)
      if (ledger.length > auditEntries) ledger.shift()
    }

    const remember = (address: string, value: { readonly verdict: 'pass' | 'fail'; readonly probability: number; readonly reason: string }) => {
      if (settings.cacheEntries === 0) return
      cache.set(address, value)
      if (cache.size > settings.cacheEntries) {
        const oldest = cache.keys().next()
        if (!oldest.done) cache.delete(oldest.value)
      }
    }

    /** Notes an abstain: one ledger record, one span annotation, and the reason the caller falls back with. */
    const abstained = (startedAt: number, address: string, refused: { readonly reason: JevAbstain; readonly message: string; readonly hint: string }) =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis
        record({
          at,
          input: address,
          outcome: 'abstained',
          verdict: null,
          probability: null,
          abstain: refused.reason,
          hint: refused.hint,
          durationMillis: Math.max(0, Math.round(at - startedAt)),
          inputTokens: null,
          outputTokens: null,
          cached: false,
        })
        yield* Effect.annotateCurrentSpan({ 'decide.jev.outcome': 'abstained', 'decide.jev.abstain': refused.reason, 'decide.jev.input': address })
        return { _tag: 'Abstained' as const, ...refused }
      })

    const ask = (input: { readonly question: string; readonly criteria: string; readonly evidence?: string | undefined }) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        /** What Jev classifies: the evidence the caller passed, or the one prompt the judge turn would read. */
        const text = input.evidence ?? judgePrompt({ question: input.question, criteria: input.criteria })
        const address = addressOf([settings.model, input.question, input.criteria, text])

        const cached = cache.get(address)
        if (cached !== undefined) {
          const at = yield* Clock.currentTimeMillis
          record({
            at,
            input: address,
            outcome: 'verdict',
            verdict: cached.verdict,
            probability: cached.probability,
            abstain: null,
            hint: null,
            durationMillis: 0,
            inputTokens: null,
            outputTokens: null,
            cached: true,
          })
          yield* Effect.annotateCurrentSpan({ 'decide.jev.outcome': 'cached', 'decide.jev.verdict': cached.verdict, 'decide.jev.input': address })
          return { _tag: 'Classified' as const, ...cached, cached: true }
        }

        const resolved = yield* options.resolveSecret(settings.credential).pipe(
          Effect.match({
            onFailure: error => ({
              _tag: 'Missing' as const,
              message: error.message,
              hint: error.hint ?? 'Write the key with `notre secrets set DSH_JEV_MEMORY`, or turn Jev off with `notre config unset decide.jev`.',
            }),
            onSuccess: key => ({ _tag: 'Key' as const, key }),
          }),
        )
        if (resolved._tag === 'Missing')
          return yield* abstained(startedAt, address, { reason: 'missing-secret', message: resolved.message, hint: resolved.hint })

        const now = yield* Clock.currentTimeMillis
        while (spent.length > 0 && now - (spent[0] ?? 0) >= settings.budgetWindowMillis) spent.shift()
        if (spent.length >= settings.budgetCalls)
          return yield* abstained(startedAt, address, {
            reason: 'budget',
            message: `decide.jev has spent its ${settings.budgetCalls} call(s) for the last ${Math.round(settings.budgetWindowMillis / 60_000)} minute(s)`,
            hint: 'Raise `budget.calls` in the `decide.jev` setting (written as one object with `notre config set`), or wait for the window to move; the judge turn decides meanwhile.',
          })
        spent.push(now)
        const client = yield* HttpClient.HttpClient
        const request = HttpClientRequest.post(settings.endpoint).pipe(
          HttpClientRequest.bearerToken(Redacted.value(resolved.key)),
          HttpClientRequest.bodyJsonUnsafe({
            model: settings.model,
            state: { role: 'user', content: text },
            questions: { verdict: { type: 'noul', instructions: input.question, criteria: { true: input.criteria, false: falseCriteria } } },
          }),
        )
        /**
         * A socket that never answers must not hold the caller past its timeout, and Effect runs `fetch` in an
         * uninterruptible promise: the timer aborts the request itself, so the call abstains at the timeout whether or
         * not the endpoint ever answers.
         */
        const controller = new AbortController()
        let timedOut = false
        const sent = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                setTimeout(() => {
                  timedOut = true
                  controller.abort()
                }, settings.timeoutMillis),
              ),
              timer => Effect.sync(() => clearTimeout(timer)),
            )
            const fetchThrough: typeof globalThis.fetch = (input, init) =>
              globalThis.fetch(
                input,
                init?.signal == null ? { ...init, signal: controller.signal } : { ...init, signal: AbortSignal.any([init.signal, controller.signal]) },
              )
            const response = yield* client
              .execute(request)
              .pipe(Effect.provideService(FetchHttpClient.Fetch, fetchThrough), Effect.match({ onFailure: () => null, onSuccess: value => value }))
            if (response === null) return { _tag: 'Unreachable' as const, failure: unavailable(timedOut ? 'timeout' : 'transport') }
            if (response.status < 200 || response.status >= 300) return { _tag: 'Status' as const, status: response.status }
            const answer = yield* HttpClientResponse.schemaBodyJson(JevAnswer)(response).pipe(
              Effect.match({ onFailure: () => null, onSuccess: value => value }),
            )
            if (answer === null && timedOut) return { _tag: 'Unreachable' as const, failure: unavailable('timeout') }
            if (answer === null) return { _tag: 'Unreadable' as const }
            return { _tag: 'Read' as const, value: answer }
          }),
        )
        if (sent._tag === 'Unreachable')
          return yield* abstained(
            startedAt,
            address,
            sent.failure.reason === 'timeout'
              ? {
                  reason: 'timeout',
                  message: `Jev did not answer within ${settings.timeoutMillis} ms`,
                  hint: 'Raise `timeoutMillis` in the `decide.jev` setting, or let the judge turn decide; the verdict already falls back to it.',
                }
              : {
                  reason: 'transport',
                  message: 'Jev could not be reached',
                  hint: 'Check the network, or `endpoint` in the `decide.jev` setting; the judge turn decides meanwhile.',
                },
          )

        if (sent._tag === 'Status')
          return yield* abstained(startedAt, address, {
            reason: 'status',
            message: `Jev answered HTTP ${sent.status}`,
            hint: rejectedHint(sent.status),
          })

        if (sent._tag === 'Unreadable')
          return yield* abstained(startedAt, address, {
            reason: 'unreadable',
            message: 'Jev answered something this client cannot read',
            hint: 'The endpoint changed its answer shape: check `endpoint` in the `decide.jev` setting, or turn Jev off with `notre config unset decide.jev`; the judge turn decides meanwhile.',
          })

        const probability = sent.value.answers.verdict.noul
        const verdict = probability >= settings.threshold ? 'pass' : 'fail'
        const reason = `Jev scored the evidence ${probability.toFixed(2)} against the criteria: ${verdict === 'pass' ? 'at or above' : 'below'} the ${settings.threshold} threshold`
        const classified = { verdict, probability, reason } as const
        remember(address, classified)
        const at = yield* Clock.currentTimeMillis
        const inputTokens = sent.value.usage?.input_tokens ?? null
        const outputTokens = sent.value.usage?.output_tokens ?? null
        const durationMillis = Math.max(0, Math.round(at - startedAt))
        record({
          at,
          input: address,
          outcome: 'verdict',
          verdict,
          probability,
          abstain: null,
          hint: null,
          durationMillis,
          inputTokens,
          outputTokens,
          cached: false,
        })
        yield* Effect.annotateCurrentSpan({
          'decide.jev.outcome': 'verdict',
          'decide.jev.verdict': verdict,
          'decide.jev.probability': probability,
          'decide.jev.model': sent.value.model ?? settings.model,
          'decide.jev.duration_ms': durationMillis,
          'decide.jev.input': address,
        })
        if (inputTokens !== null) yield* Effect.annotateCurrentSpan({ 'gen_ai.usage.input_tokens': inputTokens })
        if (outputTokens !== null) yield* Effect.annotateCurrentSpan({ 'gen_ai.usage.output_tokens': outputTokens })
        return { _tag: 'Classified' as const, ...classified, cached: false }
      }).pipe(Effect.withSpan('jev classify'))

    return { ask, calls: () => ledger } satisfies JevClassifier
  })
