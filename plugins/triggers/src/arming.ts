import { Verdict } from '@notrecode/kernel/contribution'
import { callerIsPerson, CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Array, Effect, Option, Schema } from 'effect'
import { type ArmedCall, ArmedCalls } from './armed.ts'
import type { Trigger } from './contracts.ts'
import { TriggerIdentity } from './pipeline.ts'
import type { Json } from './template.ts'

interface Arming {
  readonly calls: ReadonlyArray<ArmedCall>
  /** The trigger this call replaces or changes. */
  readonly stored: Effect.Effect<Option.Option<Trigger>>
  readonly id: string | undefined
  /** The thread the action would run in when it fires. */
  readonly thread: string | null
}

const verdictOf = (operation: string, input: Json) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.judge(operation, input))

/** Nothing can say whether the call would ask: a person is the approver, anybody else asks. */
const unchecked = (call: ArmedCall) => Effect.map(callerIsPerson, person => (person ? Verdict.allow : Verdict.ask(`${call.operation} cannot be checked here`)))

/** What the guards of the armed call say to whoever arms it. */
const judged = (call: ArmedCall) =>
  verdictOf(call.operation, call.input).pipe(
    // Its templates are filled in when it fires, so what it will do cannot be read yet: judged as a command.
    Effect.catchTag('InvalidInput', () => verdictOf(ArmedCalls.shellRun, ArmedCalls.asCommand(call))),
    Effect.map(({ verdict }) => verdict),
    Effect.catch(error => {
      // An operation that is not loaded runs nothing when the trigger fires; a source's command runs without the shell tool.
      const runsAnyway = !call.atFire || error._tag !== 'ResolutionError' || error.operationId === ArmedCalls.shellRun
      return runsAnyway ? unchecked(call) : Effect.succeed(Verdict.allow)
    }),
    // A guard that cannot answer here, such as one that needs a project folder where there is none.
    Effect.catchDefect(() => unchecked(call)),
  )

const decodeCommand = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }))

/** What the arming call says for one ask. The note holds the whole command, so a guard's words that quote it again, whole or cut, keep only the rest. */
const saysOf = (call: ArmedCall, reason: string) => {
  const quoted = `${call.asksAs} runs`
  const command = Option.match(decodeCommand(call.input), { onNone: () => '', onSome: input => input.command.replaceAll(/\s+/gu, ' ').trim() })
  if (command === '' || !reason.startsWith(`${quoted}: `)) return `${call.note} · ${reason}`
  const said = reason.slice(quoted.length + 2)
  const differs = command.split('').findIndex((char, index) => said[index] !== char)
  if (differs === -1) return `${call.note} · ${quoted}${said.slice(command.length)}`

  return said[differs] === '…' ? `${call.note} · ${quoted}${said.slice(differs + 1)}` : `${call.note} · ${reason}`
}

/** Whether the trigger itself may make the call when it fires: nobody is asked then, so an ask there stops it. */
const stoppedAtFire = (call: ArmedCall, invocation: Invocation) =>
  verdictOf(call.operation, call.input).pipe(
    Effect.provideService(CurrentInvocation, invocation),
    Effect.map(({ verdict }) => verdict._tag === 'Ask' || verdict._tag === 'Deny'),
    Effect.orElseSucceed(() => false),
    Effect.catchDefect(() => Effect.succeed(false)),
  )

/**
 * Arming a call asks what making it asks, of the same caller: the guards of the call decide, never a second list of
 * rules. It is asked once, here; the trigger then runs without asking. A call the stored trigger already makes was
 * asked for when it was armed.
 */
const judge = Effect.fn('armed calls judge')(function* ({ calls, stored, id, thread }: Arming) {
  if (calls.length === 0) return Verdict.allow
  const known = new Set(Option.match(yield* stored, { onNone: () => [], onSome: trigger => ArmedCalls.ofTrigger(trigger).map(call => call.key) }))
  const verdicts = yield* Effect.forEach(
    calls.filter(call => !known.has(call.key)),
    call => Effect.map(judged(call), verdict => ({ call, verdict })),
  )
  for (const { call, verdict } of verdicts) if (verdict._tag === 'Deny') return Verdict.deny(`${call.note} · ${verdict.reason}`)
  const asks = verdicts.flatMap(({ call, verdict }) => (verdict._tag === 'Ask' ? [{ call, reason: verdict.reason }] : []))
  if (asks.length === 0) return Verdict.allow

  const { participant } = yield* CurrentInvocation
  const fires = TriggerIdentity.invocation({ id: id ?? 'new', creator: participant, createdBy: participant.id }, { id: 'arming', thread })
  const stopped = yield* Effect.findFirst(
    asks.filter(ask => ask.call.atFire),
    ask => stoppedAtFire(ask.call, fires),
  )
  if (Option.isSome(stopped))
    return Verdict.deny(
      `${stopped.value.call.note}. Nobody is asked when it fires, so ${stopped.value.call.operation} would be stopped there each time. Watch a command with a poll or script source, or wake the thread and let its agent make the call.`,
    )

  return {
    _tag: 'Ask' as const,
    reason: Array.dedupe(asks.map(ask => saysOf(ask.call, ask.reason))).join(' · '),
    covers: Array.dedupe(asks.map(ask => ask.call.asksAs)).join('+'),
  }
})

/** The guard of the calls that arm a trigger. */
export class ArmingGuard {
  static readonly judge = judge
}
