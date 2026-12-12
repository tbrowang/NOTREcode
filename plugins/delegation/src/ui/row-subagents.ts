import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { messagesWatch } from '@notrecode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets, truncate } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { providerIcon } from '@notrecode/web-plugin/provider-icon'
import { stackRow } from '@notrecode/web-plugin/stack-card'
import { Effect, Schema, Stream } from 'effect'
import { delegationRunning, TurnChild } from '../contracts.ts'

/**
 * A working thread's subagents under its row in the thread list (`thread.row.children`), as dshfiles lists them under an
 * active thread (owner 2026-12-11): one line each, a glyph by state, the name, the model's mark and name; the running ones
 * first, the first three shown, "N more…" for the rest and "Show less · N finished" to fold them again. A delegated child
 * opens its own thread; a CLI subagent (Claude Code's own `Agent` call) opens the parent thread, where its call is a row.
 *
 * It reads `delegation.running` for its row only while the thread works (`working` param), again whenever the thread
 * gains a message and every 2 s while a child runs; an idle row draws nothing and reads nothing.
 */

/** How many children a row shows before "N more…". */
const shownAtFirst = 3

export const RowSubagentsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, working: Schema.Boolean, rows: Schema.Array(TurnChild) },
  Failed: { message: Schema.String },
  Refresh: {},
  /** "N more…" or "Show less": every child, or the first few again. */
  Toggled: {},
  Pressed: { id: Schema.String },
})

export class LoadRowSubagents extends Command.Service<LoadRowSubagents>()('row-subagents/Load', { args: {}, success: RowSubagentsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''
      const working = params['working'] === 'true'
      return () =>
        threadId === '' || !working
          ? Effect.succeed(RowSubagentsMessage.Loaded({ threadId, working, rows: [] }))
          : client.invoke(delegationRunning, { threads: [threadId] }).pipe(
              Effect.match({
                onSuccess: answer => RowSubagentsMessage.Loaded({ threadId, working, rows: answer[0]?.children ?? [] }),
                onFailure: error => RowSubagentsMessage.Failed({ message: `Its subagents could not be read: ${describeError(error)}` }),
              }),
            )
    }),
  )
}

/** The thread's own messages: a delegation, a CLI `Agent` call and a child's report each end in one, so the rows read again. */
const watchThread = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
    Stream.map(() => RowSubagentsMessage.Refresh()),
    Stream.catchCause(() => Stream.empty),
  )

const polls = Stream.tick('2 seconds').pipe(Stream.map(() => RowSubagentsMessage.Refresh()))

/** Running first, then by when each started: the rows a person checks on sit at the top. */
const ordered = (rows: ReadonlyArray<TurnChild>) =>
  rows.toSorted((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.startedAt - b.startedAt)

const styles = {
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, paddingLeft: 4, listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: '14px minmax(0, 1fr)',
    columnGap: 1,
    alignItems: 'center',
    width: '100%',
    paddingBlock: 0.5,
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
  }),
  glyph: css.class({ gridRow: 'span 2', alignSelf: 'start', marginTop: 0.5, width: '12px', height: '12px' }),
  done: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  model: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, color: 'fg-muted', fontSize: 'xs' }),
  more: css.class({
    alignSelf: 'flex-start',
    marginLeft: 1,
    paddingBlock: 0.25,
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
}

const glyphOf = <M>(h: Html.H<M>, row: TurnChild) => {
  if (row.state === 'running') return h.span.class(classes(stackRow.spinner, styles.glyph)).attr('aria-hidden', 'true')
  return h.span
    .class(classes(styles.glyph, row.state === 'failed' ? styles.failed : styles.done))
    .attr('aria-hidden', 'true')
    .children(row.state === 'failed' ? '×' : '✓')
}

const Model = Schema.Struct({
  threadId: Schema.String,
  /** A turn of the thread works now: only then the rows read and refresh. */
  working: Schema.Boolean,
  rows: Schema.Array(TurnChild),
  all: Schema.Boolean,
  error: Schema.String,
})

const Def = Html.component({ name: 'RowSubagents', model: Model, message: RowSubagentsMessage, events: IslandEvents })

export const RowSubagentsNoDeps = Def.make({
  init: $ => $.set({ threadId: '', working: false, rows: [], all: false, error: '' }).run(LoadRowSubagents.make()),
  update: {
    Loaded: ($, { threadId, working, rows }) => $.evolve({ threadId, working, rows: [...rows], error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Refresh: $ => $.run(LoadRowSubagents.make()),
    Toggled: $ => $.evolve({ all: !$.model.all }),
    Pressed: ($, { id }) => {
      const row = $.model.rows.find(each => each.id === id)
      if (row === undefined) return $.evolve({})
      // A CLI subagent is a row of its parent thread, never a thread of its own.
      const threadId = row.threadId ?? $.model.threadId
      return $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } }))
    },
  },
  subscriptions: ({ model }) => [
    model.working && model.threadId !== '' ? Subscription.make('thread', model.threadId, watchThread) : false,
    model.working && model.rows.some(row => row.state === 'running') ? Subscription.make('poll', polls) : false,
  ],
  view: (h, model) => {
    if (model.rows.length === 0 && model.error === '') return h.div.attr('data-row-subagents', '0').attr('hidden', '')
    const rows = ordered(model.rows)
    const shown = model.all ? rows : rows.slice(0, shownAtFirst)
    const hidden = rows.length - shown.length
    const finished = rows.filter(row => row.state !== 'running').length
    return h.div.attr('data-row-subagents', String(rows.length)).children(
      h.ul
        .class(styles.list)
        .attr('aria-label', TextKit.plural({ count: rows.length, one: 'subagent' }))
        .children(
          ...shown.map(row =>
            h.li.key(row.id).children(
              h.button
                .attr('type', 'button')
                .class(classes(styles.row, phoneTargets))
                .attr('data-row-subagent', row.id)
                .attr('data-state', row.state)
                .attr(
                  'aria-label',
                  `${row.name}, ${row.state}${row.model === null ? '' : `, ${row.model}`}: open ${row.threadId === null ? 'its thread' : 'it'}`,
                )
                .on('click', RowSubagentsMessage.Pressed({ id: row.id }))
                .children(
                  glyphOf(h, row),
                  h.span.class(truncate).children(row.name),
                  row.model !== null &&
                    h.span
                      .class(styles.model)
                      .children(providerIcon(h, { agent: '', provider: '', model: row.model }), h.span.class(truncate).children(row.model)),
                ),
            ),
          ),
        ),
      hidden > 0
        ? h.button
            .attr('type', 'button')
            .class(classes(styles.more, phoneTargets))
            .attr('data-row-subagents-toggle', 'more')
            .on('click', RowSubagentsMessage.Toggled())
            .children(`${String(hidden)} more…`)
        : model.all && rows.length > shownAtFirst
          ? h.button
              .attr('type', 'button')
              .class(classes(styles.more, phoneTargets))
              .attr('data-row-subagents-toggle', 'less')
              .on('click', RowSubagentsMessage.Toggled())
              .children(`Show less · ${String(finished)} finished`)
          : null,
      model.error !== '' && h.p.class(inlineError).attr('role', 'alert').children(model.error),
    )
  },
})

/** The rows on Effect UI: their reads take this instance's thread (`local`). */
export const RowSubagents = RowSubagentsNoDeps.pipe(Component.provide([LoadRowSubagents.layer], { local: true }))

export default { component: RowSubagents, events: IslandEvents } satisfies IslandModule
