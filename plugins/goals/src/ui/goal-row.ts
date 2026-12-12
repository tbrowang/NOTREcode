import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets, srOnly } from '@notrecode/web-plugin/design'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { describeError } from '@notrecode/web-plugin/errors'
import { stackCard, stackIcons, stackReadable, stackText } from '@notrecode/web-plugin/stack-card'
import { Effect, Layer, Schema, Stream } from 'effect'
import { type Goal, GoalPhase, goalsBlock, goalsPause, goalsResume, goalsUpdate, goalsWatch } from '../contracts.ts'

/**
 * DSH's Ongoing Goal row in the stack above the composer (owner rounds 6 and 10, r10-img6): the goals plugin's slot item
 * of `thread.composer.dock`, between the subagents (120) and the reminders (300). The goal mark, what the goal is doing
 * (Ongoing Goal, paused, blocked, done), the objective on one line — whole on hover, or unfolded in place by a tap or a
 * keyboard's focus — its rounds, and on the right edit, stop and pause / resume.
 *
 * Every value is an operation's answer: the row follows `goals.watch` for the slot's thread (no polling), the pencil
 * edits the objective in place (`goals.update`, which only a person may do), the trash stops the goal once a person said
 * yes in the page dialog (`goals.block`: a person reverses it with resume), and pause / resume are `goals.pause` /
 * `goals.resume`. A thread with no goal draws nothing.
 */

const GoalRowFields = Schema.Struct({
  id: Schema.String,
  objective: Schema.String,
  phase: GoalPhase,
  rounds: Schema.Int,
  maxRounds: Schema.Int,
  reason: Schema.NullOr(Schema.Struct({ code: Schema.String, message: Schema.String })),
})
type GoalRowFields = typeof GoalRowFields.Type

const rowOf = (goal: Goal): GoalRowFields => ({
  id: goal.id,
  objective: goal.objective,
  phase: goal.phase,
  rounds: goal.rounds,
  maxRounds: goal.maxRounds,
  reason: goal.reason === null ? null : { code: goal.reason.code, message: goal.reason.message },
})

export const GoalRowMessage = UiSchema.TaggedEnum({
  /** The slot's thread, read from the island's params once it mounts. */
  Started: { threadId: Schema.String },
  Watched: { goal: Schema.NullOr(GoalRowFields) },
  Toggled: {},
  /** The pencil: the objective becomes a field; Enter saves, Escape leaves it as it was. */
  StartedEdit: {},
  Typed: { value: Schema.String },
  Saved: {},
  CancelledEdit: {},
  /** The trash: stop the goal, once the page dialog says yes. */
  PressedStop: {},
  /** The page dialog's no: nothing changed. */
  KeptGoal: {},
  Answered: { goal: GoalRowFields },
  Failed: { message: Schema.String },
})
type GoalRowMessage = typeof GoalRowMessage.Type

const answered = (goal: Goal) => GoalRowMessage.Answered({ goal: rowOf(goal) })

/** The thread this slot item sits under: the shell passes it as the island's `threadId` param. */
export class StartGoalRow extends Command.Service<StartGoalRow>()('goal-row/Start', { args: {}, success: GoalRowMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const threadId = (yield* IslandParams).threadId ?? ''
      return () => Effect.succeed(GoalRowMessage.Started({ threadId }))
    }),
  )
}

/** Pauses an active goal or resumes a paused one, and answers with the goal it became. */
export class ToggleGoal extends Command.Service<ToggleGoal>()('goal-row/Toggle', {
  args: { id: Schema.String, pause: Schema.Boolean },
  success: GoalRowMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, pause }) =>
        (pause ? client.invoke(goalsPause, { id, reason: 'paused from the thread' }) : client.invoke(goalsResume, { id })).pipe(
          Effect.map(answered),
          Effect.catch(error => Effect.succeed(GoalRowMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Saves an edited objective (`goals.update`: only a person may edit), and answers with the goal it became. */
export class EditGoal extends Command.Service<EditGoal>()('goal-row/Edit', {
  args: { id: Schema.String, objective: Schema.String },
  success: GoalRowMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, objective }) =>
        client.invoke(goalsUpdate, { id, objective }).pipe(
          Effect.map(answered),
          Effect.catch(error => Effect.succeed(GoalRowMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/**
 * Stops the goal once a person said yes in the page dialog: a person's `goals.block` stops its rounds at once and keeps
 * it, so resume brings it back. A no changes nothing.
 */
export class StopGoal extends Command.Service<StopGoal>()('goal-row/Stop', {
  args: { id: Schema.String, objective: Schema.String },
  success: GoalRowMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const dialogs = yield* PageDialog
      return ({ id, objective }) =>
        askPerson<GoalRowMessage | 'yes'>(dialogs, {
          plugin: 'goals',
          title: 'Stop this goal?',
          body: `${objective}: no more rounds run. Resume it from the Goals panel to continue.`,
          confirmLabel: 'Stop goal',
          tone: 'danger',
          yes: 'yes',
          no: GoalRowMessage.KeptGoal(),
          busy: message => GoalRowMessage.Failed({ message }),
        }).pipe(
          Effect.flatMap(answer =>
            answer === 'yes'
              ? client.invoke(goalsBlock, { id, reason: 'Stopped by the person from the thread.' }).pipe(
                  Effect.map(outcome => answered(outcome.goal)),
                  Effect.catch(error => Effect.succeed(GoalRowMessage.Failed({ message: describeError(error) }))),
                )
              : Effect.succeed(answer),
          ),
        )
    }),
  )
}

/** A paused goal resumes; an active one pauses; a goal out of rounds, blocked by the agent or complete has no button. */
const actionOf = (goal: GoalRowFields | null): 'pause' | 'resume' | null => {
  if (goal === null) return null
  if (goal.phase === 'active') return 'pause'
  if (goal.phase === 'paused') return 'resume'
  return null
}

/** The thread's goal as it changes; a kernel without the goals plugin shows nothing. */
const watchGoal = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(goalsWatch, { threadId })))).pipe(
    Stream.map(event => GoalRowMessage.Watched({ goal: event.goal === null ? null : rowOf(event.goal) })),
    Stream.catchCause(() => Stream.empty),
  )

const styles = {
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '36px',
    marginInline: 1,
    paddingLeft: 1.5,
    paddingRight: 0.5,
    color: 'fg-muted',
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
    boxShadow: 'raised',
    phone: { marginInline: 0, minHeight: '44px', paddingLeft: 1, gap: 0.75 },
    '&[data-phase="paused"]': { borderColor: 'warning' },
    '&[data-phase="blocked"]': { borderColor: 'danger' },
  }),
  mark: css.class({ color: 'fg-subtle', '[data-phase="active"] &': { color: 'accent' } }),
  word: css.class({ flex: 'none', color: 'fg', fontWeight: 'semibold', '[data-phase="blocked"] &': { color: 'danger-ink' } }),
  objective: css.class({ flex: 1, color: 'fg-muted' }),
  error: css.class({ flex: 'none', maxWidth: '40%', color: 'danger-ink', fontSize: 'xs' }),
  // `auto`: the rounds and actions keep the right edge when the objective unfolds onto a line of its own.
  rounds: css.class({ flex: 'none', marginLeft: 'auto', color: 'fg-subtle', fontSize: 'xs' }),
  field: css.class({
    minWidth: 0,
    flex: 1,
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
  }),
  actions: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 0.25 }),
  action: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _disabled: { opacity: 0.4, cursor: 'default' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
}

const words = { active: 'Ongoing Goal', paused: 'Goal paused', blocked: 'Goal blocked', complete: 'Goal done' } satisfies Record<GoalPhase, string>

const Model = Schema.Struct({
  threadId: Schema.String,
  goal: Schema.NullOr(GoalRowFields),
  busy: Schema.Boolean,
  error: Schema.String,
  /** The objective being edited, or null while the row reads. */
  draft: Schema.NullOr(Schema.String),
})

const Def = Html.component({ name: 'GoalRow', model: Model, message: GoalRowMessage, events: IslandEvents })

export const GoalRowNoDeps = Def.make({
  init: $ => $.set({ threadId: '', goal: null, busy: false, error: '', draft: null }).run(StartGoalRow.make()),
  subscriptions: ({ model }) => [model.threadId === '' ? false : Subscription.make('goal', model.threadId, watchGoal)],
  update: {
    Started: ($, { threadId }) => $.evolve({ threadId }),
    Watched: ($, { goal }) => $.evolve({ goal, busy: false }),
    Toggled: $ => {
      const goal = $.model.goal
      const action = actionOf(goal)
      if (goal === null || action === null || $.model.busy) return $
      return $.evolve({ busy: true, error: '' }).run(ToggleGoal.make({ id: goal.id, pause: action === 'pause' }))
    },
    StartedEdit: $ => ($.model.goal === null || $.model.busy ? $ : $.evolve({ draft: $.model.goal.objective, error: '' })),
    Typed: ($, { value }) => ($.model.draft === null ? $ : $.evolve({ draft: value })),
    Saved: $ => {
      const goal = $.model.goal
      const objective = $.model.draft?.trim() ?? ''
      if (goal === null || $.model.busy) return $
      if (objective === '' || objective === goal.objective) return $.evolve({ draft: null })
      return $.evolve({ busy: true, error: '' }).run(EditGoal.make({ id: goal.id, objective }))
    },
    CancelledEdit: $ => $.evolve({ draft: null }),
    PressedStop: $ => {
      const goal = $.model.goal
      if (goal === null || $.model.busy) return $
      return $.evolve({ busy: true, error: '' }).run(StopGoal.make({ id: goal.id, objective: goal.objective }))
    },
    KeptGoal: $ => $.evolve({ busy: false }),
    Answered: ($, { goal }) => $.evolve({ goal, busy: false, draft: null }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const goal = model.goal
    if (goal === null) return h.span.attr('data-goal-row', '').attr('hidden', '')
    const action = actionOf(goal)
    const reason = goal.reason === null ? '' : ` — ${goal.reason.code}: ${goal.reason.message}`
    const open = goal.phase !== 'complete'
    const button = (options: { readonly part: string; readonly label: string; readonly icon: string; readonly message: GoalRowMessage }) =>
      h.button
        .attr('type', 'button')
        .class(styles.action)
        .attr('data-goal-action', options.part)
        .attr('aria-label', options.label)
        .attr('data-tip', options.label)
        .attr('disabled', model.busy ? '' : undefined)
        .on('click', options.message)
        .children(h.span.class(options.icon).attr('aria-hidden', 'true'))
    return h.div
      .class(classes(stackCard, styles.row))
      .attr('data-goal-row', goal.id)
      .attr('data-phase', goal.phase)
      .children(
        h.span.class(classes(stackIcons.goal, styles.mark)).attr('aria-hidden', 'true'),
        h.span.class(styles.word).children(words[goal.phase]),
        model.draft === null
          ? h.span
              .class(classes(stackText, styles.objective))
              .attr('data-goal-part', 'objective')
              .attrs(stackReadable(`${goal.objective}${reason}`))
              .children(goal.objective)
          : h.input
              .class(styles.field)
              .attr('data-goal-part', 'field')
              .attr('aria-label', 'Goal objective')
              .attr('autofocus', '')
              .value(model.draft)
              .on('input', ({ value }) => GoalRowMessage.Typed({ value }))
              .on(
                'keydown',
                ({ key, composing }) => {
                  if (composing) return undefined
                  if (key === 'Enter') return GoalRowMessage.Saved()
                  if (key === 'Escape') return GoalRowMessage.CancelledEdit()
                  return undefined
                },
                { preventDefault: true },
              ),
        model.error !== '' &&
          h.span
            .class(classes(stackText, styles.error))
            .attr('role', 'alert')
            .attr('data-goal-part', 'error')
            .attrs(stackReadable(model.error))
            .children(model.error),
        h.span.class(styles.rounds).attr('data-goal-part', 'rounds').children(`${goal.rounds}/${goal.maxRounds}`),
        h.span.class(classes(styles.actions, phoneTargets)).children(
          !!open &&
            (model.draft === null
              ? button({ part: 'edit', label: 'Edit the objective', icon: stackIcons.pencil, message: GoalRowMessage.StartedEdit() })
              : button({ part: 'save', label: 'Save the objective', icon: stackIcons.check, message: GoalRowMessage.Saved() })),
          !(!open || goal.phase === 'blocked') &&
            button({ part: 'stop', label: 'Stop the goal', icon: stackIcons.trash, message: GoalRowMessage.PressedStop() }),
          action !== null &&
            h.button
              .attr('type', 'button')
              .class(styles.action)
              .attr('data-goal-action', action)
              .attr('data-tip', `${action === 'pause' ? 'Pause' : 'Resume'} the goal`)
              .attr('disabled', model.busy ? '' : undefined)
              .on('click', GoalRowMessage.Toggled())
              .children(
                h.span.class(action === 'pause' ? stackIcons.pause : stackIcons.play).attr('aria-hidden', 'true'),
                h.span.class(srOnly).children(action === 'pause' ? 'Pause goal' : 'Resume goal'),
              ),
        ),
      )
  },
})

/** The row on Effect UI: its reads take this instance's thread (`local`), and Stop asks through the page's dialog. */
export const GoalRow = GoalRowNoDeps.pipe(
  Component.provide([StartGoalRow.layer, ToggleGoal.layer, EditGoal.layer, StopGoal.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: GoalRow, events: IslandEvents } satisfies IslandModule
