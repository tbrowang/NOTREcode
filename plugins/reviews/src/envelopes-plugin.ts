import { withApproval } from '@notrecode/kernel/approval'
import { claimApprovalIssuer } from '@notrecode/kernel/approval-claim'
import { contribute } from '@notrecode/kernel/contribution'
import { WireError } from '@notrecode/kernel/errors'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type AnyOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { threadsGet } from '@notrecode/threads/contracts'
import { Clock, Effect, Option, Schema } from 'effect'
import {
  type Envelope,
  type EnvelopeAdmission,
  EnvelopeInvalid,
  EnvelopeNotFound,
  envelopeOperations,
  envelopesCreate,
  EnvelopesFailure,
  envelopesGet,
  envelopesInvoke,
  envelopesList,
  envelopesRevoke,
} from './contracts.ts'
import { envelopeExposures } from './exposures.ts'
import { Humans } from './guards.ts'
import { EnvelopeScopes } from './scope.ts'
import { type EnvelopeListFilter, makeEnvelopeStore } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** `EnvelopeListFilter` with writable fields, so a narrowing is added only when the caller asked for it. */
type EnvelopeFilterFields = { -readonly [Key in keyof EnvelopeListFilter]: EnvelopeListFilter[Key] }

const maxEnvelopeMillis = 24 * 60 * 60 * 1000
/** The units `parseDuration` accepts, and their length in milliseconds. */
const unitMillis = { second: 1_000, minute: 60_000, hour: 3_600_000 }

const isDurationUnit = (text: string | undefined): text is keyof typeof unitMillis => text !== undefined && text in unitMillis

/** `30 minutes`, `2 hours`, `90 seconds`: whole or decimal counts of seconds, minutes or hours. */
const parseDuration = (text: string) => {
  const match = /^(\d+(?:\.\d+)?)\s*(second|minute|hour)s?$/.exec(text.trim())
  const amount = match?.[1]
  const unit = match?.[2]
  return amount === undefined || !isDurationUnit(unit) ? undefined : Number(amount) * unitMillis[unit]
}
const encodeWireError = Schema.encodeUnknownEffect(Schema.toCodecJson(WireError))
const toJson = Schema.decodeUnknownEffect(Schema.Json)

const notFound = (envelopeId: string) => new EnvelopeNotFound({ envelopeId, hint: 'List envelopes with envelopes.list (`notre envelopes list`).' })

const isActive = (envelope: Envelope, now: number) => envelope.revokedAt === null && envelope.expiresAt > now

/** The input as the kernel's guard sees it: decoded by the operation's schema, keys in schema order. */
const decodedInput = (operation: AnyOperation, input: Schema.Json) => Schema.decodeUnknownEffect(Schema.toCodecJson(operation.input))(input)

/**
 * Approval envelopes: a human approves a scope once for a thread (or one run); `envelopes.invoke` admits an asking call
 * inside it with a grant minted by the kernel's approval issuer. Only this plugin's setup can claim that issuer (the
 * runtime lists `envelopes` in `approvalIssuers`), so a plugin that forges an envelope row or an admission cannot turn
 * an `Ask` into a run call: the kernel ignores every grant it did not issue.
 */
export const envelopesPlugin = definePlugin({
  id: 'envelopes',
  version: '0.1.0',
  operations: envelopeOperations,
  setup: Effect.gen(function* () {
    const store = yield* makeEnvelopeStore
    const issuer = Option.getOrUndefined(yield* claimApprovalIssuer)

    const load = (envelopeId: string) =>
      Effect.flatMap(store.find(envelopeId), found => Option.match(found, { onNone: () => Effect.fail(notFound(envelopeId)), onSome: Effect.succeed }))

    const create = (input: typeof envelopesCreate.input.Type) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const now = yield* Clock.currentTimeMillis
        const millis = parseDuration(input.maxDuration ?? '1 hour')
        if (millis === undefined || millis <= 0 || millis > maxEnvelopeMillis)
          return yield* new EnvelopeInvalid({
            message: `maxDuration ${JSON.stringify(input.maxDuration)} is not a duration between a moment and 24 hours`,
            hint: 'Pass a duration such as `30 minutes` or `2 hours`.',
          })
        yield* kernel
          .invoke(threadsGet, { thread: input.threadId })
          .pipe(
            Effect.mapError(
              () => new EnvelopeInvalid({ message: `thread ${input.threadId} was not found`, hint: 'Pass a thread id from `notre threads list`.' }),
            ),
          )
        const envelope: Envelope = {
          id: WallClock.randomId(),
          threadId: input.threadId,
          runId: input.runId ?? null,
          scope: input.scope,
          approvedBy: invocation.participant.id,
          createdAt: now,
          expiresAt: now + millis,
          revokedAt: null,
          uses: [],
        }
        yield* store.save(envelope)

        return envelope
      })

    const revoke = (input: typeof envelopesRevoke.input.Type) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const updated = yield* store.update(input.envelopeId, envelope =>
          Effect.succeed(envelope.revokedAt === null ? { ...envelope, revokedAt: now } : envelope),
        )
        return yield* Option.match(updated, { onNone: () => Effect.fail(notFound(input.envelopeId)), onSome: Effect.succeed })
      })

    /** Records one use, refusing it (in the same transaction) when the envelope ended or is used up meanwhile. */
    const use = (envelope: Envelope, call: { readonly operationId: string; readonly runId: string; readonly at: number }) =>
      store
        .update(envelope.id, current =>
          isActive(current, call.at) && (current.scope.maxCalls === undefined || current.uses.length < current.scope.maxCalls)
            ? Effect.succeed({ ...current, uses: [...current.uses, call] })
            : Effect.fail('ended' as const),
        )
        .pipe(
          Effect.map(Option.isSome),
          Effect.catchIf(
            error => error === 'ended',
            () => Effect.succeed(false),
          ),
        )

    const admit = (input: typeof envelopesInvoke.input.Type) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const outside = (reason: string): EnvelopeAdmission => ({ _tag: 'Outside', reason })
        if (issuer === undefined) return outside('this kernel does not let the envelopes plugin issue approval grants (add it to approvalIssuers)')
        const thread = invocation.scope.thread
        if (thread === undefined) return outside('the call has no thread, so no envelope applies')
        const runId = invocation.correlationId
        const now = yield* Clock.currentTimeMillis
        const candidates = (yield* store.list({ threadId: thread, activeAt: now })).filter(
          envelope =>
            (envelope.runId === null || envelope.runId === runId) && (envelope.scope.maxCalls === undefined || envelope.uses.length < envelope.scope.maxCalls),
        )
        if (candidates.length === 0) return outside(`no active envelope covers thread ${thread}`)
        const operation = yield* Effect.option(kernel.operation(input.operationId))
        if (Option.isNone(operation)) return outside(`${input.operationId} is not a registered operation`)
        const decoded = yield* Effect.option(decodedInput(operation.value, input.input))
        if (Option.isNone(decoded)) return outside(`the input of ${input.operationId} does not decode`)
        const carried = (operation.value.carries?.(decoded.value) ?? []).map(call => ({ operationId: call.operation, input: call.input }))
        const reasons: Array<string> = []
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first envelope that covers the call admits it, once
        for (const envelope of candidates) {
          // A call that sets up others is inside only when each of those is: a trigger's command as the command itself.
          const calls = [{ operationId: input.operationId, input: decoded.value }, ...carried]
          const reason = calls.map(call => EnvelopeScopes.outside(envelope.scope, call)).find(outsideOf => outsideOf !== undefined)
          if (reason !== undefined) {
            reasons.push(`${envelope.id}: ${reason}`)
            continue
          }
          if (!(yield* use(envelope, { operationId: input.operationId, runId, at: now }))) continue
          const grant = issuer.issue({ operationId: input.operationId, input: decoded.value, by: `envelope:${envelope.id}` })
          const outcome = yield* kernel.invokeEncoded(input.operationId, input.input).pipe(
            withApproval(grant),
            Effect.flatMap(toJson),
            Effect.map(output => ({ _tag: 'Done' as const, output, isError: false })),
            Effect.catch(error =>
              Effect.gen(function* () {
                if (error._tag === 'ApprovalRequired') return { _tag: 'Asked' as const, reason: error.reason }
                if (error._tag === 'SchemaError') return yield* Effect.die(error)

                return { _tag: 'Done' as const, output: yield* Effect.orDie(Effect.flatMap(encodeWireError(error), toJson)), isError: true }
              }),
            ),
          )
          yield* Effect.logInfo(`envelope ${envelope.id} admitted ${input.operationId}`).pipe(
            Effect.annotateLogs({ envelopeId: envelope.id, operationId: input.operationId, runId, thread }),
          )
          return { _tag: 'Admitted', envelopeId: envelope.id, outcome } satisfies EnvelopeAdmission
        }

        return outside(reasons.join('; ') || 'every envelope of the thread is used up')
      }).pipe(
        Effect.mapError(error => new EnvelopesFailure({ message: `envelope check failed: ${error._tag}`, hint: 'The call still asks; approve it by hand.' })),
        Effect.withSpan('envelope admit', { attributes: { operationId: input.operationId } }),
      )

    return [
      contribute(envelopesCreate).impl({ name: 'store', run: create }),
      contribute(envelopesGet).impl({ name: 'store', run: input => load(input.envelopeId) }),
      contribute(envelopesList).impl({
        name: 'store',
        run: input =>
          Effect.flatMap(Clock.currentTimeMillis, now => {
            const filter: EnvelopeFilterFields = {}
            if (input.threadId !== undefined) filter.threadId = input.threadId
            if (input.active === true) filter.activeAt = now
            return store.list(filter)
          }),
      }),
      contribute(envelopesRevoke).impl({ name: 'store', run: revoke }),
      contribute(envelopesInvoke).impl({ name: 'issuer', run: admit }),
      contribute(envelopesCreate).admit({ name: 'humans-approve', guard: () => Humans.only('approve an envelope') }),
      contribute(envelopesRevoke).admit({ name: 'humans-approve', guard: () => Humans.only('revoke an envelope') }),
      ...[
        exposeTools({
          name: 'envelopes',
          entries: envelopeExposures,
        }),
      ].map(whenLoaded),
    ]
  }),
})
