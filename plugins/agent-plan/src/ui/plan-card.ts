import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Option, Schema } from 'effect'
import { type PlanStatus, PlanView, todosGet } from '../contracts.ts'

/**
 * DSH's plan card, in the transcript under the plan's own tool row (`timeline.card:todos.write`): the steps of the
 * thread's plan as flat rows — a status glyph, the step's title, and how long it took on the right — with the step in
 * flight in the foreground and the done ones muted. dshfiles drew it as a `ToolCard` with a `StepTrail` inside
 * (`@dshfiles/agent-plan` 0.1.0 `src/plan-card.tsx` + `src/plan-steps.tsx`, MIT); notrecode's tool row above the card is
 * already the card's header ("Plan · 3 steps · Step 2 of 3"), so the body carries no frame, no radius and no title: a box
 * inside a box was the part of DSH's version that read as a widget sitting in a conversation.
 *
 * Three improvements over the reference, each on purpose:
 *
 * 1. the row's current step is the only highlighted one (DSH highlights nothing; its trail relies on the glyph alone),
 *    and a finished plan highlights nothing;
 * 2. a plan longer than six steps folds to a six-row window around the step in flight with one "Show all N steps" button
 *    (44 px on a phone), where DSH draws every row of a plan that may hold 50;
 * 3. the glyph is a masked outline (`StepGlyph`'s three states, 14 px), not a text character, so the three states keep
 *    their box and their meaning in both schemes.
 *
 * The card draws the plan **this call wrote**, decoded from the call's own result (`timeline.card` passes the call like the
 * row body: `input`, `output`, `isError`), so a thread that rewrote its plan shows each write's plan where it happened
 * instead of the latest one repeated under every row. A call with no result yet (one still running) or a result the
 * contract does not read falls back to `todos.get` for the thread, read once at mount and again when a person expands the
 * fold. It never polls. A thread without a plan draws nothing; a failed read keeps its seat as a quiet retry that says why.
 */

/** The rendering model, pure and testable (`test/plan-card-rows.test.ts`): the plan a read answered → the rows it draws. */
export interface PlanRow {
  /** 0-based seat in the plan: the row's key and its "Step N". */
  readonly index: number
  readonly label: string
  readonly status: PlanStatus
  /** The step in flight: the only row in the foreground, the only one with `aria-current`. */
  readonly current: boolean
  /** How long it took, or has been running at read time; null for a step that never started (an empty seat, never "0ms"). */
  readonly durationMs: number | null
}

/** The rows a long plan folds to, and how many it kept back behind the expand. */
export interface PlanFold {
  readonly rows: ReadonlyArray<PlanRow>
  readonly hidden: number
}

/** The card's pure model: the plan (from `todos.get`, or from a call's own result) → the rows the island draws. */
export class PlanCardModel {
  static readonly rows = (input: { readonly plan: PlanView }): ReadonlyArray<PlanRow> =>
    input.plan.steps.map((step, index) => ({
      index,
      label: step.content,
      status: step.status,
      // A pending step can be the plan's "current" (the next one to do): it is highlighted only once it is in progress,
      // so a plan written before the work starts highlights nothing rather than promising a step.
      current: step.status === 'in_progress',
      durationMs: step.elapsedMs,
    }))

  /**
   * A long plan folds to `limit` rows around the step in flight: the reader sees where the work is, not a wall of
   * finished steps. `all` is the person's expand, and hides nothing else. A plan with no step in flight shows its first
   * rows.
   */
  static readonly window = (input: { readonly rows: ReadonlyArray<PlanRow>; readonly limit: number; readonly all: boolean }): PlanFold => {
    const { rows, limit, all } = input
    if (all || rows.length <= limit) return { rows, hidden: 0 }
    const active = rows.findIndex(row => row.current)
    const anchor = active < 0 ? 0 : active
    const start = Math.min(Math.max(0, anchor - Math.floor(limit / 2)), rows.length - limit)
    const shown = rows.slice(start, start + limit)
    return { rows: shown, hidden: rows.length - shown.length }
  }

  /** The plan a call's own result recorded, decoded with the operation's contract; no result, or unreadable text, is none. */
  static readonly snapshot = (input: { readonly output: string; readonly isError: boolean }): PlanView | undefined =>
    input.isError || input.output === '' ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(PlanView))(input.output))
}

export const PlanCardMessage = UiSchema.TaggedEnum({
  Loaded: { plan: PlanView, snapshot: Schema.Boolean },
  /** A read this page may not make, or a server that does not serve the plugin: the card becomes its retry. */
  Failed: { message: Schema.String },
  Retried: {},
  /** The person's expand of a folded plan: it reads the plan again, because the turn moves it. */
  Toggled: {},
})

/** `todos.get` for the thread this slot item was mounted on: once at mount, again on an expand. */
export class LoadCard extends Command.Service<LoadCard>()('plan-card/Load', {
  args: {},
  success: PlanCardMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params['threadId'] ?? ''
      // The call this card sits under already holds the plan it wrote: no read, and no later state under an older row.
      const snapshot = PlanCardModel.snapshot({ output: params['output'] ?? '', isError: params['isError'] === 'true' })
      return () =>
        snapshot === undefined
          ? threadId === ''
            ? // The new-thread page has no thread yet, so it has no plan: nothing to draw, never a failed read.
              Effect.succeed(
                PlanCardMessage.Loaded({
                  plan: { threadId: '', writes: 0, updatedAt: null, label: 'No plan', total: 0, completed: 0, current: null, done: false, steps: [] },
                  snapshot: false,
                }),
              )
            : client.invoke(todosGet, { threadId }).pipe(
                Effect.match({
                  onSuccess: plan => PlanCardMessage.Loaded({ plan, snapshot: false }),
                  onFailure: error => PlanCardMessage.Failed({ message: `The plan could not be read (${describeError(error)}). Click to retry.` }),
                }),
              )
          : Effect.succeed(PlanCardMessage.Loaded({ plan: snapshot, snapshot: true }))
    }),
  )
}

/** How many steps the card shows at rest: DSH's trail keeps a card to its own height, a plan here may hold 50 steps. */
const foldAt = 6

const statusWords = { completed: 'done', in_progress: 'in progress', pending: 'pending' } as const

/**
 * The three states of dshfiles' `StepGlyph` (`components/motion/step-glyph.tsx`), as 14 px masks: a check in a disc, a
 * ring with a dot, a hollow ring. The deeper states (locked, failed, attention) belong to a run's steps, not a plan's.
 */
const glyphBase = {
  flex: 'none',
  width: '14px',
  height: '14px',
  alignSelf: 'center',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

const styles = {
  card: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingBlock: 0.5, minWidth: 0 }),
  // No frame: the tool row above is the card's header, and DSH's box-in-a-box is the part this port drops.
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  // A seat, not a control: a step is read, never clicked. 24 px at rest (the trail's `sm` row), 32 on a phone.
  row: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    minHeight: '24px',
    fontSize: 'sm',
    lineHeight: 'snug',
    color: 'fg-muted',
    phone: { minHeight: '32px', alignItems: 'center' },
  }),
  current: css.class({ color: 'fg', fontWeight: 'medium' }),
  label: css.class({ flex: '1 1 0px', minWidth: 0, overflowWrap: 'anywhere' }),
  duration: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', fontVariantNumeric: 'tabular-nums', color: 'fg-subtle' }),
  done: css.class({ color: 'success-ink' }),
  pending: css.class({ color: 'fg-subtle' }),
  glyph: {
    completed: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M9 12l2 2 4-4'/%3E%3C/svg%3E")`,
    }),
    in_progress: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Ccircle cx='12' cy='12' r='3' fill='black' stroke='none'/%3E%3C/svg%3E")`,
    }),
    pending: css.class(glyphBase, {
      maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3C/svg%3E")`,
    }),
  },
  // The one control in the card: 28 px on a pointer, 44 on a phone, never a filled button (nothing here writes).
  control: css.class({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px' },
  }),
}

const PlanCardState = Schema.Struct({
  /** What the call's own result answered, else what the last read answered; `null` before the first one and on a failure. */
  plan: Schema.NullOr(PlanView),
  open: Schema.Boolean,
  error: Schema.String,
  /** The plan came from this call's result, so it is fixed: an expand only opens rows and never reads again. */
  snapshot: Schema.Boolean,
})

const PlanCardDef = Html.component({ name: 'PlanCard', model: PlanCardState, message: PlanCardMessage, events: IslandEvents })

export const PlanCardNoDeps = PlanCardDef.make({
  init: $ => $.set({ plan: null, open: false, error: '', snapshot: false }).run(LoadCard.make()),
  update: {
    Loaded: ($, { plan, snapshot }) => $.evolve({ plan, error: '', snapshot }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Retried: $ => $.run(LoadCard.make()),
    // A live plan is read again on an expand (the turn moves it); a call's own plan is fixed, so folding only opens rows.
    Toggled: $ => ($.model.open ? $.evolve({ open: false }) : $.model.snapshot ? $.evolve({ open: true }) : $.evolve({ open: true }).run(LoadCard.make())),
  },
  view: (h, model) => {
    // Nothing to draw: the thread has no plan yet, or was never written one. A failed read stays below as its retry.
    if (model.plan === null && model.error === '') return h.span.attr('data-agent-plan', 'loading').attr('hidden', '')
    if (model.plan !== null && model.plan.total === 0) return h.span.attr('data-agent-plan', 'empty').attr('hidden', '')
    if (model.plan === null)
      return h.div
        .attr('data-agent-plan', 'failed')
        .class(styles.card)
        .children(
          Button(h, { onPress: PlanCardMessage.Retried() })
            .attr('data-agent-plan-action', 'retry')
            .attr('data-tip', model.error)
            .class(styles.control)
            .children('Plan unavailable — retry'),
        )
    const plan = model.plan
    const folded = PlanCardModel.window({ rows: PlanCardModel.rows({ plan }), limit: foldAt, all: model.open })
    const glyphClass = (row: PlanRow): string =>
      [
        styles.glyph[row.status],
        row.status === 'completed' ? styles.done : '',
        row.status === 'pending' ? styles.pending : '',
        row.current ? styles.current : '',
      ]
        .filter(part => part !== '')
        .join(' ')
    return h.div
      .attr('data-agent-plan', 'card')
      .attr('data-plan-done', plan.done ? '' : undefined)
      .class(styles.card)
      .children(
        h.ol
          .class(styles.list)
          .attr('aria-label', 'Plan steps')
          .children(
            ...folded.rows.map(row =>
              h.li
                .key(String(row.index))
                .attr('data-status', row.status)
                .attr('data-current', row.current ? '' : undefined)
                .attr('aria-current', row.current ? 'step' : undefined)
                // Its own name, so a screen reader hears "Step 2: Fix it, in progress" and not three bare glyphs.
                .attr('aria-label', `Step ${String(row.index + 1)}: ${row.label}, ${statusWords[row.status]}`)
                .class(styles.row)
                .children(
                  h.span().class(glyphClass(row)).attr('aria-hidden', 'true'),
                  h.span
                    .class(row.current ? `${styles.label} ${styles.current}` : styles.label)
                    .attr('data-step', String(row.index))
                    .children(row.label),
                  // A step that never started has no time to show: the empty seat says nothing rather than "0ms".
                  row.durationMs === null
                    ? []
                    : h.span
                        .class(styles.duration)
                        .attr('data-duration', '')
                        .children(TextKit.duration({ millis: row.durationMs })),
                ),
            ),
          ),
        // A folded plan says how many rows it kept back; opening reads the plan again, folding back reads nothing.
        plan.total <= foldAt
          ? []
          : Button(h, { onPress: PlanCardMessage.Toggled() })
              .attr('data-agent-plan-action', 'fold')
              .attr('aria-expanded', model.open ? 'true' : 'false')
              .class(styles.control)
              .children(model.open ? 'Show fewer steps' : `Show all ${String(plan.total)} steps`),
        // A read that failed after a plan was drawn keeps the rows and says why they may be out of date.
        model.error === ''
          ? []
          : Button(h, { onPress: PlanCardMessage.Retried() })
              .attr('data-agent-plan-action', 'retry')
              .attr('data-tip', model.error)
              .class(styles.control)
              .children('Plan may be out of date — retry'),
      )
  },
})

/** The card on Effect UI: its read takes this instance's thread (`local`), never a sibling island's. */
export const PlanCard = PlanCardNoDeps.pipe(Component.provide([LoadCard.layer], { local: true }))

/** What the card tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PlanCardEvents = IslandEvents

export default { component: PlanCard, events: PlanCardEvents } satisfies IslandModule
