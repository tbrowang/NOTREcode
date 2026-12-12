import { CurrentInvocation, type Invocation, Kernel, type Participant, withInvocation } from '@notrecode/kernel'
import { runsGet, runsList, runsSignal, runsStart } from '@notrecode/runs'
import { Clock, Effect, Option, Schema, type Scope } from 'effect'
import {
  type Fire,
  type SourceEvent,
  type StepAction,
  type Trigger,
  type TriggerAction,
  triggersAdmit,
  triggersCheck,
  wakeThreadOf,
  type Writable,
} from './contracts.ts'
import type { Store } from './store.ts'
import { type Json, Template } from './template.ts'

/** How many trigger hops one outside event may cause (a trigger whose action feeds another trigger's source). */
export const defaultMaxDepth = 3

type FireMode = 'live' | 'test' | 'dryRun'

/** The automation participant a trigger acts as: its own identity, on behalf of whoever created it. */
const triggerParticipant = (trigger: Trigger): Participant => ({
  id: `trigger:${trigger.id}`,
  kind: 'automation',
  onBehalfOf: trigger.creator ?? { id: trigger.createdBy, kind: trigger.createdBy.startsWith('agent:') ? 'agent' : 'human' },
})

const TurnInput = Schema.Struct({ agent: Schema.optionalKey(Schema.String), model: Schema.optionalKey(Schema.String) })
const decodeTurnInput = Schema.decodeUnknownOption(TurnInput)
const AgentRunOutput = Schema.Struct({ runId: Schema.String, started: Schema.Boolean, state: Schema.String, messageId: Schema.optionalKey(Schema.String) })
const decodeAgentRun = Schema.decodeUnknownEffect(AgentRunOutput)
const decodeQueue = Schema.decodeUnknownEffect(
  Schema.Struct({ queued: Schema.NullOr(Schema.Struct({ id: Schema.String })), sent: Schema.NullOr(Schema.Struct({ runId: Schema.String })) }),
)
const toJson = Schema.decodeUnknownEffect(Schema.Json)
const PublishedEvent = Schema.Struct({ seq: Schema.Number, at: Schema.Number, source: Schema.String })
const decodePublished = Schema.decodeUnknownOption(PublishedEvent)

const ErrorDetail = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
const decodeErrorDetail = Schema.decodeUnknownOption(ErrorDetail)

/** A tagged error's tag and its human fields (message, reason, hint), so the history says what to do next. */
const describe = (error: unknown): string =>
  Option.match(decodeErrorDetail(error), {
    onNone: () => (error instanceof Error ? error.message : String(error)),
    onSome: detail => {
      const text = [detail.message, detail.reason, detail.hint].filter(part => part !== undefined).join(' ')
      return `${detail._tag}${text === '' ? '' : `: ${text}`}`
    },
  })

/** A step of a `Steps` action whose earlier attempt already finished it, so this attempt does not run it again. */
type SkippedStep = { readonly step: number; readonly attempt: number }

/** What a `Steps` action produced, and the steps it skipped because an earlier attempt of the firing ran them. */
type StepOutcome = { readonly result: Json; readonly skipped: ReadonlyArray<SkippedStep> }

/** The step journal of one firing: what its earlier attempt finished, and where this attempt records its own steps. */
interface StepJournal {
  /** The attempt this fire makes: 1 for a first fire, n+1 for the retry of a firing that failed n attempts. */
  readonly attempt: number
  /** Steps a previous attempt finished, by index. Only a success is reused; a failure runs again. */
  readonly done: ReadonlyMap<number, { readonly output: Json; readonly attempt: number }>
  readonly record: (step: { readonly index: number; readonly outcome: 'succeeded' | 'failed'; readonly output: Json }) => Effect.Effect<void>
}

/** Why a fire did not run some of its steps: they finished in an earlier attempt of the same firing. */
const skippedReason = (why: string, skipped: ReadonlyArray<SkippedStep>): string =>
  skipped.length === 0 ? why : `${why}; ${skipped.map(entry => `step ${entry.step} skipped (done in attempt ${entry.attempt})`).join('; ')}`

export interface Pipeline {
  readonly handle: (input: {
    readonly trigger: Trigger
    readonly event: SourceEvent
    readonly mode: FireMode
  }) => Effect.Effect<Option.Option<Fire>, never, Kernel>
}

/**
 * The one path every event takes, whatever its source: filter → loop check → dedup key → rate limit → action, each
 * decision recorded with its reason. A filtered event is not history (a busy thread would flood it); everything else is.
 */
export const makePipeline = (options: {
  readonly store: Store
  readonly publish: (fire: Fire) => Effect.Effect<void>
  readonly disabled: (trigger: Trigger) => Effect.Effect<void>
  readonly scope: Scope.Scope
  readonly maxDepth: number
}): Pipeline => {
  const store = options.store

  const none: typeof TurnInput.Type = {}
  /** The agent and model that last ran on the thread, so a wake resumes the same agent unless the action names one. */
  const lastAgent = (threadId: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const [run] = yield* kernel.invoke(runsList, { kind: 'agent.turn', threadId, limit: 1 })
      if (run === undefined) return none
      const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
      return Option.getOrElse(decodeTurnInput(detail.input), () => none)
    }).pipe(Effect.orElseSucceed(() => none))

  /** One action of a fire that is not `Steps`: the effect that runs for it. */
  const actStep = (trigger: Trigger, action: StepAction, context: Json, produced: (subject: string) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      switch (action._tag) {
        case 'Wake': {
          const text = Template.renderText(action.message ?? 'Woken by trigger "{{trigger.name}}": {{event.summary}}', context)
          if (action.queue) {
            const clientId = Template.renderText('trigger:{{fire.id}}', context)
            const delivery = yield* kernel.invokeEncoded('agent.queue.add', { threadId: action.threadId, text, clientId }).pipe(Effect.flatMap(decodeQueue))
            if (delivery.sent !== null) yield* produced(`run:${delivery.sent.runId}`)
            return { queued: delivery.queued?.id ?? null, runId: delivery.sent?.runId ?? null } satisfies Json
          }
          const parts = [
            { _tag: 'Text', text },
            {
              _tag: 'Extension',
              kind: 'trigger.fire',
              data: { triggerId: trigger.id, trigger: trigger.name, fire: Template.render('{{fire}}', context), event: Template.render('{{event}}', context) },
            },
          ] satisfies Json
          const remembered = yield* lastAgent(action.threadId)
          const agent = action.agent ?? remembered.agent
          const model = action.model ?? remembered.model
          // agent.run posts the wake only once the turn starts or joins one, so a refused wake leaves no message behind.
          const started = yield* kernel
            .invokeEncoded('agent.run', Template.present({ threadId: action.threadId, agent, model, message: { parts } }))
            .pipe(Effect.flatMap(decodeAgentRun))
          if (started.messageId !== undefined) yield* produced(`message:${started.messageId}`)
          yield* produced(`run:${started.runId}`)
          return { messageId: started.messageId ?? null, runId: started.runId, started: started.started, agent: agent ?? null } satisfies Json
        }
        case 'StartRun': {
          // The run is driven in the background; the fire records its id at once (runs.start is idempotent on it).
          const runId = crypto.randomUUID()
          const input = Template.render(action.input, context)
          const invocation = yield* CurrentInvocation
          yield* produced(`run:${runId}`)
          const thread: Writable<Pick<typeof runsStart.input.Type, 'threadId'>> = {}
          if (action.threadId !== undefined) thread.threadId = Template.renderText(action.threadId, context)
          yield* Effect.forkIn(
            kernel.invoke(runsStart, { kind: action.kind, input, runId, ...thread }).pipe(
              withInvocation(invocation),
              Effect.catchCause(cause =>
                Effect.logWarning(`trigger ${trigger.id} started run ${runId}, which failed to drive; inspect it with runs.get`, cause),
              ),
            ),
            options.scope,
          )
          return { runId, kind: action.kind } satisfies Json
        }
        case 'Invoke': {
          const output = yield* kernel.invokeEncoded(action.operation, Template.render(action.input, context))
          const published = decodePublished(output)
          if (Option.isSome(published)) yield* produced(`event:${published.value.at}:${published.value.seq}`)
          return Template.bounded(yield* toJson(output))
        }
        case 'Signal': {
          const data = action.data === undefined ? undefined : Template.render(action.data, context)
          const runId = action.runId === undefined ? undefined : Template.renderText(action.runId, context)
          const target: Writable<Pick<typeof runsSignal.input.Type, 'runId' | 'data'>> = {}
          if (runId !== undefined) target.runId = runId
          if (data !== undefined) target.data = data
          const result = yield* kernel.invoke(runsSignal, { event: Template.renderText(action.event, context), ...target })
          return { delivered: result.delivered.map(entry => ({ runId: entry.runId, recorded: entry.recorded, state: entry.state })) } satisfies Json
        }
      }
    })

  /**
   * What one action of a fire fails with: a step's own failures (`actStep` declares them, so none is erased to
   * `unknown`), or the sentence the `Steps` branch stops on — that sentence is the fire's reason verbatim.
   */
  type StepFailure = Effect.Error<ReturnType<typeof actStep>> | string

  /**
   * One action of a fire. `Steps` runs its steps in order within that fire: each step sees the earlier outputs as
   * `{{steps.<n>.<field>}}` (0-based), and a failing step names itself and what already ran. Each step's outcome is
   * journaled per firing, so the retry of a failed firing skips the steps that succeeded and resumes at the first
   * unfinished one, reusing their recorded outputs.
   */
  const act = (
    trigger: Trigger,
    action: TriggerAction,
    context: Json,
    produced: (subject: string) => Effect.Effect<void>,
    journal: StepJournal,
  ): Effect.Effect<StepOutcome, StepFailure, Kernel> =>
    action._tag !== 'Steps'
      ? Effect.map(actStep(trigger, action, context, produced), result => ({ result, skipped: [] }))
      : Effect.gen(function* () {
          const outputs: Array<Json> = []
          const skipped: Array<SkippedStep> = []
          // Steps run in order: each one sees the earlier outputs, so they cannot be batched.
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
          for (const [index, step] of action.steps.entries()) {
            const finished = journal.done.get(index)
            if (finished !== undefined) {
              // A step an earlier attempt succeeded is not run again: its recorded output feeds the steps after it.
              outputs.push(finished.output)
              skipped.push({ step: index + 1, attempt: finished.attempt })
              continue
            }
            const output = yield* actStep(trigger, step, { ...Template.objectOf(context), steps: outputs }, produced).pipe(
              Effect.tap(result => journal.record({ index, outcome: 'succeeded', output: result })),
              Effect.tapError(() => journal.record({ index, outcome: 'failed', output: null })),
              Effect.catch(error =>
                Effect.fail(
                  `step ${index + 1} (${step._tag}) failed: ${describe(error)}; ${index === 0 ? 'nothing ran before it' : `step ${index} already ran`}`,
                ),
              ),
            )
            outputs.push(output)
          }
          return {
            result: (skipped.length === 0 ? { steps: outputs } : { steps: outputs, skipped }) satisfies Json,
            skipped,
          }
        })

  const handle: Pipeline['handle'] = input =>
    Effect.gen(function* () {
      const { trigger, event, mode } = input
      if (event.checkpoint === true) return Option.none()
      const at = yield* Clock.currentTimeMillis
      const candidate = crypto.randomUUID()
      const eventJson: Json = { key: event.key, subject: event.subject, summary: event.summary, data: event.data }
      const contextOf = (fireId: string): Json => ({ event: eventJson, trigger: { id: trigger.id, name: trigger.name }, fire: { id: fireId, at } })
      const where = Template.matchesAll(trigger.where, eventJson)
      if (!where.ok && mode === 'live') return Option.none()
      const dedupKey = trigger.dedupKey === null ? event.key : Template.renderText(trigger.dedupKey, contextOf(candidate)) || null
      // A dedup key names one firing: when the fire holding it failed, this delivery is a retry of that firing, so it
      // keeps its id and journals into the same step records. A keyless fire is a firing of its own.
      const resumed = dedupKey === null ? Option.none() : yield* store.resumeFiring({ triggerId: trigger.id, dedupKey })
      const fireId = Option.match(resumed, { onNone: () => candidate, onSome: entry => entry.fireId })
      const attempt = Option.match(resumed, { onNone: () => 1, onSome: entry => entry.attempt })
      const context = contextOf(fireId)
      // A settle before the claim (loop, rate limit, dry run, skip, deduped) is a fire of its own: it must not write
      // over the failed firing a retry resumes, or the next delivery starts that firing from step 1 again. Only the
      // firing the claim takes over carries the resumed id.
      const base = {
        id: candidate,
        triggerId: trigger.id,
        triggerName: trigger.name,
        at,
        event: { ...event, data: Template.bounded(event.data) },
        result: null,
      }
      const settle = (fire: Fire) => Effect.as(Effect.andThen(store.settle(fire), options.publish(fire)), Option.some(fire))
      const kernel = yield* Kernel

      // Loop protection: an event about something this trigger produced never fires it again, and a chain of triggers
      // feeding each other stops after `maxDepth` hops.
      const origin = event.subject === null ? Option.none() : yield* store.produced(event.subject)
      const depth = Option.match(origin, { onNone: () => 0, onSome: entry => entry.depth + 1 })
      if (Option.isSome(origin) && origin.value.trigger_id === trigger.id)
        return yield* settle({
          ...base,
          outcome: 'loop',
          reason: `${event.subject} came from this trigger's own fire; a trigger never fires on its own output`,
          dedupKey,
          depth,
        })
      if (depth > options.maxDepth)
        return yield* settle({
          ...base,
          outcome: 'loop',
          reason: `${depth} trigger hops (max ${options.maxDepth}); ${event.subject} came from trigger ${Option.getOrThrow(origin).trigger_id}`,
          dedupKey,
          depth,
        })

      // A template that reads a field the event does not carry would render empty and fail later, somewhere else (the
      // operation it fed, a missing thread id): refuse the fire here and name the paths the source sends. A dry run
      // renders nothing, so it reports what would happen instead of failing on the template.
      const unreadable = mode === 'dryRun' ? [] : Template.missingEventPaths([trigger.action, trigger.dedupKey], eventJson)
      if (unreadable.length > 0) {
        const described = yield* Effect.option(kernel.invoke(triggersCheck, { type: trigger.source.type, config: trigger.source.config }))
        const paths = Template.eventPathHint(Option.match(described, { onNone: () => null, onSome: check => check.eventData }))
        return yield* settle({
          ...base,
          outcome: 'failed',
          reason: `{{${unreadable[0]}}} is not in the ${trigger.source.type} event, which carries ${paths}`,
          dedupKey,
          depth,
        })
      }

      const recent = yield* store.firedSince(trigger.id, at - trigger.rateLimit.perSeconds * 1000)
      if (recent >= trigger.rateLimit.max)
        return yield* settle({
          ...base,
          outcome: 'rateLimited',
          reason: `rate limit ${trigger.rateLimit.max} per ${trigger.rateLimit.perSeconds}s reached (${recent} recent fires)`,
          dedupKey,
          depth,
        })

      const why = `${trigger.source.type}: ${event.summary}${where.ok ? '' : ` (test fire; where would skip it: ${where.failed})`}`
      if (mode === 'dryRun') return yield* settle({ ...base, outcome: 'dryRun', reason: `would fire on ${why}`, dedupKey: null, depth })

      const wakeThread = wakeThreadOf(trigger.action)
      const invocation: Invocation = {
        participant: triggerParticipant(trigger),
        scope: wakeThread === null ? {} : { thread: wakeThread },
        correlationId: `trigger:${trigger.id}:${fireId}`,
      }
      // Guards (budgets) refuse a fire before it spends anything; the refusal is history, not a failure.
      const wake: Writable<Pick<typeof triggersAdmit.input.Type, 'threadId'>> = {}
      if (wakeThread !== null) wake.threadId = wakeThread
      const admitted = yield* kernel
        .invoke(triggersAdmit, { triggerId: trigger.id, action: trigger.action._tag, ...wake })
        .pipe(withInvocation(invocation), Effect.result)
      if (admitted._tag === 'Failure' && (admitted.failure._tag === 'OperationDenied' || admitted.failure._tag === 'ApprovalRequired'))
        return yield* settle({ ...base, outcome: 'skipped', reason: `${why}; skipped: ${admitted.failure.reason}`, dedupKey: null, depth })

      const claimed = Option.isSome(resumed)
        ? yield* store.reclaim({ fireId, reason: why })
        : yield* store.begin({ ...base, id: fireId, outcome: 'firing', reason: why, dedupKey, depth })
      if (!claimed) return yield* settle({ ...base, outcome: 'deduped', reason: `dedup key ${dedupKey} already fired`, dedupKey: null, depth })

      const previous = Option.isSome(resumed) ? yield* store.steps(fireId) : []
      const journal: StepJournal = {
        attempt,
        done: new Map(previous.flatMap(step => (step.outcome === 'succeeded' ? [[step.index, { output: step.output, attempt: step.attempt }] as const] : []))),
        // A step whose outcome could not be journaled is only run again by a retry: the fire goes on.
        record: step =>
          Effect.catch(store.recordStep({ fireId, index: step.index, outcome: step.outcome, attempt, output: step.output }), cause =>
            Effect.logWarning(`trigger ${trigger.id} could not journal step ${step.index + 1} of fire ${fireId}; a retry of it runs that step again`, cause),
          ),
      }
      const produced = (subject: string) => Effect.orDie(Effect.asVoid(store.recordProduced({ subject, triggerId: trigger.id, fireId, depth })))
      const outcome = yield* act(trigger, trigger.action, context, produced, journal).pipe(withInvocation(invocation), Effect.result)
      const fire: Fire =
        outcome._tag === 'Success'
          ? { ...base, id: fireId, outcome: 'fired', reason: skippedReason(why, outcome.success.skipped), dedupKey, depth, result: outcome.success.result }
          : {
              ...base,
              id: fireId,
              outcome: 'failed',
              reason: `${why}; the ${trigger.action._tag} action failed: ${describe(outcome.failure)}`,
              dedupKey,
              depth,
            }
      const settled = yield* settle(fire)
      if (fire.outcome === 'fired' && trigger.once && mode === 'live') yield* options.disabled(trigger)
      return settled
    }).pipe(
      Effect.withSpan('trigger fire', { attributes: { triggerId: input.trigger.id, source: input.trigger.source.type } }),
      Effect.catchCause(cause =>
        Effect.as(
          Effect.logWarning(`trigger ${input.trigger.id} could not record a fire; check the database, then triggers.fire it again`, cause),
          Option.none(),
        ),
      ),
    )

  return { handle }
}
