import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets, truncate } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { shellChannel } from '@notrecode/web-plugin/shell-channel'
import { Clock, Effect, Schema, Stream } from 'effect'
import { DshSession, sessionsDshWatch } from '../contracts.ts'

/**
 * The thread list's DSH group (`sidebar.sections`): DSH's own sessions under the list, newest first, as the list draws
 * its sections (DSH's head with a count, foldable; its two-line row with a state glyph, title, age, then the folder). A
 * press opens the session as a read-only thread (`thread.open`), which this plugin answers from DSH's files. The rows
 * follow `sessions.dshWatch`, which reads again only when DSH writes a session.
 */

export const DshSessionsMessage = UiSchema.TaggedEnum({
  Listed: { sessions: Schema.Array(DshSession), now: Schema.Number },
  Failed: { message: Schema.String },
  Toggled: {},
  Pressed: { thread: Schema.String, title: Schema.String },
  ReceivedActive: { thread: Schema.String },
})

const Model = Schema.Struct({
  sessions: Schema.NullOr(Schema.Array(DshSession)),
  now: Schema.Number,
  collapsed: Schema.Boolean,
  active: Schema.String,
  error: Schema.String,
})

const listed = Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(sessionsDshWatch, {})))).pipe(
  Stream.mapEffect(answer => Effect.map(Clock.currentTimeMillis, now => DshSessionsMessage.Listed({ sessions: answer.sessions, now }))),
  Stream.catch(error => Stream.make(DshSessionsMessage.Failed({ message: describeError(error) }))),
)

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0 }),
  // The thread list's section head (`groupHeader`): quiet, small, a chevron and a count.
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '24px',
    paddingInline: 1.25,
    paddingBlock: 0.25,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    fontWeight: 'medium',
    textAlign: 'left',
    cursor: 'pointer',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  chevron: css.class({ flex: 'none', transitionProperty: 'transform', transitionDuration: 'fast', transitionTimingFunction: 'out' }),
  chevronOpen: css.class({ transform: 'rotate(90deg)' }),
  label: css.class({ flex: 1, minWidth: 0 }),
  count: css.class({
    flex: 'none',
    minWidth: '18px',
    paddingInline: 0.75,
    borderRadius: 'full',
    backgroundColor: 'bg-hover',
    color: 'fg-muted',
    textAlign: 'center',
    fontVariantNumeric: 'tabular-nums',
  }),
  rows: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1.25,
    paddingBlock: 0.75,
    paddingRight: 0.5,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { backgroundColor: 'bg-hover', outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    // The open thread is outlined, not filled (the thread list's own rule).
    '&[aria-current="true"]': { outlineWidth: '1px', outlineStyle: 'solid', outlineColor: 'border-strong', outlineOffset: '-1px' },
    phone: { minHeight: '44px' },
  }),
  lines: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', flex: 1, minWidth: 0 }),
  line: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  title: css.class({ flex: 1, minWidth: 0 }),
  age: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  meta: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, color: 'fg-subtle', fontSize: 'xs' }),
  glyph: css.class({
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    width: '14px',
    height: '14px',
    color: 'fg-subtle',
    lineHeight: 'none',
    fontSize: 0,
    '&::before': { content: 'attr(data-mark)', fontSize: 'sm' },
    // Working is the header chip's dot: solid accent, so it reads at a glance and still pulses where motion is welcome.
    '&[data-state="working"]': { color: 'accent', animation: 'pulse 1.4s ease-in-out infinite', '&::before': { fontSize: 'xs' } },
  }),
  empty: css.class({ marginBlock: 0.5, marginInline: 1.25, color: 'fg-subtle', fontSize: 'sm' }),
}

/** The folder's last name, as the list's second line names a project. */
const folderName = (cwd: string | null): string => (cwd === null ? '' : (cwd.split('/').findLast(part => part !== '') ?? cwd))

const DshSessionsDef = Html.component({ name: 'DshSessions', model: Model, message: DshSessionsMessage, events: IslandEvents })

const row = DshSessionsDef.fragment((h, model: typeof Model.Type, session: DshSession) =>
  h.li.key(session.thread).children(
    h.button
      .attr('type', 'button')
      .attr('data-dsh-session', session.thread)
      .attr('aria-current', session.thread === model.active ? 'true' : undefined)
      .class(styles.row)
      .on('click', () => DshSessionsMessage.Pressed({ thread: session.thread, title: session.title }))
      .children(
        h.span
          .class(styles.glyph)
          .attr('data-state', session.working ? 'working' : 'idle')
          .attr('data-mark', session.working ? '●' : '○')
          .attr('data-tip', session.working ? 'DSH is working on it' : 'Idle')
          .children(session.working ? 'DSH is working on it' : 'Idle'),
        h.span.class(styles.lines).children(
          h.span
            .class(styles.line)
            .children(
              h.span.class(classes(styles.title, truncate)).children(session.title),
              h.span.class(styles.age).children(TextKit.age({ now: model.now, at: session.updatedAt, style: 'row' })),
            ),
          h.span
            .class(styles.meta)
            .attr('data-tip', session.cwd ?? undefined)
            .children(h.span.class(truncate).children(folderName(session.cwd))),
        ),
      ),
  ),
)

export const dshSessionsComponent = DshSessionsDef.make({
  init: $ => $.set({ sessions: null, now: 0, collapsed: false, active: shellChannel.current().activeThreadId, error: '' }),
  update: {
    Listed: ($, { sessions, now }) => $.evolve({ sessions, now, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Toggled: $ => $.evolve({ collapsed: !$.model.collapsed }),
    Pressed: ($, { thread, title }) => $.emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: thread, title } })),
    ReceivedActive: ($, { thread }) => $.evolve({ active: thread }),
  },
  subscriptions: () => [
    Subscription.make('dsh-sessions', listed),
    Subscription.make('shell', shellChannel.changes.pipe(Stream.map(snapshot => DshSessionsMessage.ReceivedActive({ thread: snapshot.activeThreadId })))),
  ],
  view: (h, model) => {
    const sessions = model.sessions ?? []
    return h.section
      .class(classes(styles.section, phoneTargets))
      .attr('data-dsh-sessions', model.sessions === null ? 'loading' : 'loaded')
      .attr('aria-labelledby', 'dsh-sessions-head')
      .children(
        h.button
          .attr('type', 'button')
          .attr('id', 'dsh-sessions-head')
          .attr('aria-expanded', String(!model.collapsed))
          .attr('aria-controls', 'dsh-sessions-rows')
          .class(styles.head)
          .on('click', () => DshSessionsMessage.Toggled())
          .children(
            h.span.class(classes(iconMasks.chevron, styles.chevron, model.collapsed ? false : styles.chevronOpen)).attr('aria-hidden', 'true'),
            h.span.class(classes(styles.label, truncate)).children('DSH sessions'),
            model.sessions !== null && h.span.class(styles.count).children(String(sessions.length)),
          ),
        model.error !== '' && h.p.attr('role', 'alert').class(inlineError).children(model.error),
        !model.collapsed &&
          (model.sessions !== null && sessions.length === 0
            ? h.p.class(styles.empty).children('No DSH sessions on this machine')
            : h.ul
                .attr('id', 'dsh-sessions-rows')
                .class(styles.rows)
                .children(...sessions.map(session => row(h, model, session)))),
      )
  },
})

export default { component: dshSessionsComponent, events: IslandEvents } satisfies IslandModule
