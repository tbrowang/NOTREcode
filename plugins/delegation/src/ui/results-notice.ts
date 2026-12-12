import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { classes, inlineError, truncate } from '@notrecode/web-plugin/design'
import { stackIcons } from '@notrecode/web-plugin/stack-card'
import { Clock, Effect, Option, Schema } from 'effect'
import { DelegationResults } from '../contracts.ts'

/**
 * The moment the subagents reported back (DSH's "Subagent run completed 22:04", owner round 11, r11-img4; `@dshfiles/chat`
 * `turn-trigger.ts`, MIT): the message `delegation.report` posts to the coordinator, drawn from its `delegation.results`
 * part (`timeline.part:delegation.results`) in place of its text. Each child's state, outcome and time already sit in
 * the delegating turn's subagent list (`turn-subagents.ts`), so the notice is one quiet line: when they reported, as a
 * link to that list (`page.timeline.turn.reveal`); a report with no turn says how many reported and how many failed. A child resumed because it handed its task back is not in that list as a result: it keeps
 * its own line and Open thread.
 *
 * Everything it draws travels with the slot (`IslandParams`: the part's `data` and the message's `at`): it reads nothing.
 */

const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(DelegationResults))

/** "22:04" today, "Dec 1, 22:04" another day: DSH's notice clock. */
const clockOf = (at: number, now: number): string => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return time
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

export const ResultsNoticeMessage = UiSchema.TaggedEnum({
  Loaded: { results: DelegationResults, at: Schema.Number, now: Schema.Number },
  Failed: { message: Schema.String },
  /** Open thread: a resumed child's thread in a tab. */
  PressedOpen: { threadId: Schema.String },
  /** The line pressed: the delegating turn's subagent list scrolled into view. */
  PressedList: { runId: Schema.String },
})

/** The part this notice stands for, from the slot's params: decoded once, at mount. */
export class ReadResults extends Command.Service<ReadResults>()('results-notice/Read', { args: {}, success: ResultsNoticeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.map(Clock.currentTimeMillis, now =>
          Option.match(decodeResults(params['data'] ?? ''), {
            onNone: () =>
              ResultsNoticeMessage.Failed({ message: 'This report of the subagents could not be read: open the Subagents panel for their results.' }),
            onSome: results => ResultsNoticeMessage.Loaded({ results, at: Number(params['at'] ?? '0'), now }),
          }),
        )
    }),
  )
}

const bot = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '14px',
  height: '14px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 8V4H8'/%3E%3Crect width='16' height='12' x='4' y='8' rx='2'/%3E%3Cpath d='M2 14h2'/%3E%3Cpath d='M20 14h2'/%3E%3Cpath d='M15 13v2'/%3E%3Cpath d='M9 13v2'/%3E%3C/svg%3E")`,
})

const styles = {
  notices: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  line: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', color: 'fg-muted', fontSize: 'sm', phone: { minHeight: '44px' } }),
  // A quiet text link, no box: the line reads as the notice it was, and a press jumps to the list.
  link: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '28px',
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    _active: { backgroundColor: 'bg-active' },
    // A finger's target on a phone or any touch screen: the whole line, 44 px tall, drawn as one (a quiet fill with no
    // hover to reveal it), so it reads as something to press and not as a caption.
    touch: { minHeight: '44px', paddingInline: 1.5, backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px', width: '100%', paddingInline: 1.5, backgroundColor: 'bg-hover' },
  }),
  linkIcon: css.class({ width: '12px', height: '12px' }),
  time: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  title: css.class({ minWidth: 0, color: 'fg-subtle' }),
  failed: css.class({ color: 'danger-ink' }),
  open: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    marginLeft: 'auto',
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    fontWeight: 'normal',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
}

const ResultsNoticeModel = Schema.Struct({
  results: DelegationResults,
  at: Schema.Number,
  now: Schema.Number,
  error: Schema.String,
})

const Def = Html.component({ name: 'SubagentResults', model: ResultsNoticeModel, message: ResultsNoticeMessage, events: IslandEvents })

export const ResultsNoticeNoDeps = Def.make({
  init: $ => $.set({ results: { children: [], resumed: [] }, at: 0, now: 0, error: '' }).run(ReadResults.make()),
  update: {
    Loaded: ($, { results, at, now }) => $.evolve({ results, at, now, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    PressedOpen: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
    PressedList: ($, { runId }) => $.emit(IslandEvents.RunCommand({ command: 'timeline.turn.reveal', input: { runId } })),
  },
  view: (h, model) => {
    const clock = model.at === 0 ? '' : clockOf(model.at, model.now)
    const reported = model.results.children.length
    const failed = model.results.children.filter(child => child.state !== 'completed').length
    const turnRunId = model.results.turnRunId
    return h.ul
      .class(styles.notices)
      .attr('data-subagent-results', String(reported))
      .children(
        reported !== 0 &&
          (turnRunId === undefined
            ? h.li
                .key('reported')
                .class(styles.line)
                .attr('data-part', 'subagent-reported')
                .children(
                  h.span.class(bot).attr('aria-hidden', 'true'),
                  `${TextKit.plural({ count: reported, one: 'subagent' })} reported back`,
                  failed !== 0 && h.span.class(styles.failed).children(`· ${failed} failed`),
                  clock !== '' && h.span.class(styles.time).children(clock),
                )
            : // The turn's list already counts them: the notice is the moment they reported, and a way back to it.
              h.li.key('reported').children(
                h.button
                  .attr('type', 'button')
                  .class(styles.link)
                  .attr('data-part', 'subagent-reported')
                  .attr('data-turn-link', turnRunId)
                  .on('click', ResultsNoticeMessage.PressedList({ runId: turnRunId }))
                  .children(
                    h.span.class(bot).attr('aria-hidden', 'true'),
                    'Subagents reported back',
                    clock !== '' && h.span.class(styles.time).children(clock),
                    h.span.class(classes(stackIcons.external, styles.linkIcon)).attr('aria-hidden', 'true'),
                  ),
              )),
        ...model.results.resumed.map(child =>
          h.li
            .key(`resumed:${child.threadId}`)
            .class(styles.line)
            .attr('data-part', 'subagent-resumed')
            .children(
              h.span.class(bot).attr('aria-hidden', 'true'),
              'Subagent handed its task back, resumed',
              h.span.class(classes(styles.title, truncate)).children(child.title),
              h.button
                .attr('type', 'button')
                .class(styles.open)
                .attr('data-part', 'subagent-resumed-open')
                .on('click', ResultsNoticeMessage.PressedOpen({ threadId: child.threadId }))
                .children('Open thread'),
            ),
        ),
        model.error !== '' && h.li.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Each notice reads its own slot's params (`local`): a shared layer would read the first notice's for all. */
export const ResultsNotice = ResultsNoticeNoDeps.pipe(Component.provide([ReadResults.layer], { local: true }))

export default { component: ResultsNotice, events: IslandEvents } satisfies IslandModule
