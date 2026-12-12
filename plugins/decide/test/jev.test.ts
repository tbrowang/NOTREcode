import { assert, describe, it } from '@effect/vitest'
import { type Invocation, type KernelShape, makeKernel, withInvocation } from '@notrecode/kernel'
import { modelsPlugin, type ScriptedTurn, scriptedModels } from '@notrecode/models'
import { Deferred, Effect, Fiber, Redacted, type Scope } from 'effect'
import type { Prompt } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { decideAsk, decidePlugin, type DecideOptions, makeJevClassifier, type ResolveSecret } from '../src/index.ts'
import { jevSite, testKey } from './fixtures/jev.ts'

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test' }

/** Real timers and a real socket: `it.effect` runs on the TestClock, which never lets a fetch finish. */
const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

/** Resolves the default alias only, as the runtime's Secrets service would from NOTRECODE_SECRET_DSH_JEV_MEMORY. */
const resolveKey: ResolveSecret = ref =>
  ref === 'secret:DSH_JEV_MEMORY'
    ? Effect.succeed(Redacted.make(testKey))
    : Effect.fail({
        message: `${ref} is not set: export NOTRECODE_SECRET_DSH_JEV_MEMORY in the server's environment`,
        hint: 'Run notre secrets set DSH_JEV_MEMORY.',
      })

const unanswered: ResolveSecret = ref => Effect.fail({ message: `${ref} is not set`, hint: 'Run notre secrets set DSH_JEV_MEMORY.' })

const asked = {
  question: 'did the release pass its checks?',
  criteria: 'typecheck, lint and the touched tests pass',
  evidence: 'checks.run receipt c0ffee: typecheck 0, lint 0, 41 tests passed',
}

const failingTurn = (text: string): ScriptedTurn => ({ text: [text] })

const fakePrice = { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 }

describe('Jev classifier', () => {
  live('turns the probability into a verdict and records the call without the key or the text', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Classified')
      if (attempt._tag !== 'Classified') return
      assert.strictEqual(attempt.verdict, 'pass')
      assert.strictEqual(attempt.probability, 0.92)
      assert.isFalse(attempt.cached)
      assert.include(attempt.reason, '0.92')

      const [request] = server.requests
      assert.strictEqual(request?.authorization, `Bearer ${testKey}`)
      const body = JSON.stringify(request?.body)
      assert.include(body, 'did the release pass its checks?')
      assert.include(body, 'typecheck, lint and the touched tests pass')
      assert.include(body, 'checks.run receipt c0ffee')
      assert.include(body, '"type":"noul"')

      const [call] = classifier.calls()
      assert.deepInclude(call, { outcome: 'verdict', verdict: 'pass', probability: 0.92, inputTokens: 120, outputTokens: 8, cached: false })
      assert.isString(call?.input)
      const recorded = JSON.stringify(classifier.calls())
      assert.notInclude(recorded, testKey, 'the audit ledger never holds the key')
      assert.notInclude(recorded, 'receipt c0ffee', 'the audit ledger never holds the text')
      assert.notInclude(JSON.stringify(attempt), testKey)
    }),
  )

  live('a low probability fails, and the threshold moves the line', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const endpoint = `${server.baseUrl}/jev/fail`
      const strict = yield* makeJevClassifier({ config: { enabled: true, endpoint }, resolveSecret: resolveKey })
      const failed = yield* strict.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(failed._tag === 'Classified' ? failed.verdict : '', 'fail')
      const lenient = yield* makeJevClassifier({ config: { enabled: true, endpoint, threshold: 0.05 }, resolveSecret: resolveKey })
      const passed = yield* lenient.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(passed._tag === 'Classified' ? passed.verdict : '', 'pass')
    }),
  )

  live('abstains on a timeout so the caller keeps its own rule, and the call still reaches the endpoint', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({
        config: { enabled: true, endpoint: `${server.baseUrl}/jev/slow`, timeoutMillis: 100 },
        resolveSecret: resolveKey,
      })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Abstained')
      if (attempt._tag !== 'Abstained') return
      assert.strictEqual(attempt.reason, 'timeout')
      // The hint names the setting `notre config set` accepts, not the config document's own path.
      assert.include(attempt.hint, 'decide.jev')
      assert.include(attempt.hint, 'timeoutMillis')
      assert.notInclude(attempt.hint, 'plugins.builtin')
      assert.lengthOf(server.requests, 1)
      assert.deepInclude(classifier.calls()[0], { outcome: 'abstained', abstain: 'timeout', verdict: null, inputTokens: null })
      // The endpoint answered only now: released so its handler ends with the test.
      yield* server.release
    }),
  )

  live('times out when headers arrive but the body stalls', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { endpoint: `${server.baseUrl}/jev/slow-body`, timeoutMillis: 100 }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer), Effect.timeoutOption('500 millis'))
      yield* server.release
      assert.strictEqual(attempt._tag, 'Some')
      if (attempt._tag === 'Some') assert.strictEqual(attempt.value._tag === 'Abstained' ? attempt.value.reason : '', 'timeout')
    }),
  )

  live('abstains with the recovery hint when the key is missing, and never calls out', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: unanswered })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Abstained')
      if (attempt._tag !== 'Abstained') return
      assert.strictEqual(attempt.reason, 'missing-secret')
      assert.include(attempt.hint, 'notre secrets set DSH_JEV_MEMORY')
      assert.lengthOf(server.requests, 0, 'no key, no call')
      assert.deepInclude(classifier.calls()[0], { abstain: 'missing-secret', hint: 'Run notre secrets set DSH_JEV_MEMORY.' })
    }),
  )

  live('serves an identical input from the verdict cache and records no second call', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      const first = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      const second = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(first._tag === 'Classified' ? first.cached : null, false)
      assert.strictEqual(second._tag === 'Classified' ? second.verdict : '', 'pass')
      assert.strictEqual(second._tag === 'Classified' ? second.cached : null, true)
      assert.lengthOf(server.requests, 1, 'the cache answers the second call')
      assert.lengthOf(classifier.calls(), 2, 'a cache hit is recorded too')
      assert.deepInclude(classifier.calls()[1], { cached: true, verdict: 'pass', inputTokens: null })
      yield* classifier.ask({ ...asked, evidence: 'a different receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.lengthOf(server.requests, 2, 'a different input is a new call')
    }),
  )

  live('abstains on a refused status and on an answer it cannot read', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const refused = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/refused` }, resolveSecret: resolveKey })
      const rejected = yield* refused.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(rejected._tag === 'Abstained' ? rejected.reason : '', 'status')
      const rejectedHint = rejected._tag === 'Abstained' ? rejected.hint : ''
      assert.include(rejectedHint, 'decide.jev')
      assert.include(rejectedHint, 'credential')
      assert.notInclude(rejectedHint, 'plugins.builtin')
      const garbage = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/garbage` }, resolveSecret: resolveKey })
      const unreadable = yield* garbage.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(unreadable._tag === 'Abstained' ? unreadable.reason : '', 'unreadable')
      const unreadableHint = unreadable._tag === 'Abstained' ? unreadable.hint : ''
      assert.include(unreadableHint, 'decide.jev')
      assert.include(unreadableHint, 'endpoint')
      assert.notInclude(unreadableHint, 'plugins.builtin')
    }),
  )

  live('enforces the budget when secret resolution overlaps', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const gate = yield* Deferred.make<void>()
      const ready = yield* Deferred.make<void>()
      let count = 0
      const resolveSecret: ResolveSecret = () =>
        Effect.gen(function* () {
          count++
          if (count === 2) yield* Deferred.succeed(ready, undefined)
          yield* Deferred.await(gate)
          return Redacted.make(testKey)
        })
      const classifier = yield* makeJevClassifier({ config: { endpoint: `${server.baseUrl}/jev/pass`, budget: { calls: 1 } }, resolveSecret })
      const running = yield* Effect.forkChild(
        Effect.all([classifier.ask({ ...asked, evidence: 'first' }), classifier.ask({ ...asked, evidence: 'second' })], { concurrency: 'unbounded' }).pipe(
          Effect.provide(FetchHttpClient.layer),
        ),
      )
      yield* Deferred.await(ready)
      yield* Deferred.succeed(gate, undefined)
      const results = yield* Fiber.join(running)
      assert.lengthOf(server.requests, 1)
      assert.strictEqual(results.filter(result => result._tag === 'Abstained' && result.reason === 'budget').length, 1)
    }),
  )

  live('abstains once this installation has spent its budget', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({
        config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass`, budget: { calls: 1, windowMillis: 60_000 } },
        resolveSecret: resolveKey,
      })
      const first = yield* classifier.ask({ ...asked, evidence: 'first receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(first._tag, 'Classified')
      const second = yield* classifier.ask({ ...asked, evidence: 'second receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(second._tag === 'Abstained' ? second.reason : '', 'budget')
      const budgetHint = second._tag === 'Abstained' ? second.hint : ''
      assert.include(budgetHint, 'decide.jev')
      assert.include(budgetHint, 'budget.calls')
      assert.notInclude(budgetHint, 'plugins.builtin')
      assert.lengthOf(server.requests, 1)
    }),
  )
})

describe('decide.ask with Jev', () => {
  const withKernel = (options: {
    readonly turns: ReadonlyArray<ScriptedTurn>
    readonly prompts: Array<Prompt.Prompt>
    readonly jev: DecideOptions['jev']
    readonly use: (kernel: KernelShape) => Effect.Effect<void, unknown, Scope.Scope>
  }) =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        modelsPlugin(),
        scriptedModels({ provider: 'scripted', models: ['judge'], price: fakePrice, turns: options.turns, onPrompt: prompt => options.prompts.push(prompt) }),
        decidePlugin({ model: 'scripted/judge', jev: options.jev, resolveSecret: resolveKey }),
      ])
      return yield* Effect.scoped(options.use(kernel))
    })

  live('answers with the classifier verdict and calls no model', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"fail"}')],
        prompts,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` },
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, asked).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'pass', decidedBy: 'decide/jev', model: null, costMicros: 0 })
            assert.include(outcome.reason, 'Jev scored the evidence')
            assert.lengthOf(prompts, 0, 'the judge model is not called when the classifier answers')
          }),
      })
    }),
  )

  live('falls back to the judge turn when the classifier abstains', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"fail","reason":"the receipt is missing"}')],
        prompts,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/slow`, timeoutMillis: 100 },
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, asked).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'fail', decidedBy: 'decide/judge-turn', reason: 'the receipt is missing', model: 'scripted/judge' })
            assert.lengthOf(prompts, 1, 'the judge turn decided, as it would without the classifier')
            yield* server.release
          }),
      })
    }),
  )
})
