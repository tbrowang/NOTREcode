import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { messagesWatch } from '@notrecode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, truncate } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Schema, Stream } from 'effect'
import { ThreadTiming, ThreadUsage, usageThread, usageThreadTiming } from '../contracts.ts'

/**
 * dshfiles' composer statistics (`@dshfiles/chat` `StatsPills`, MIT), on the meter line under the composer card
 * (`thread.composer.meter`): "298 turns · 5327 steps" opens Thread statistics (LLM time, tool time, time to first token,
 * tokens per second) and "3005M tok · Cache hit 97% · ≈$1,177" opens Token usage (the four buckets and the cost). Each
 * figure is an operation's answer (`usage.thread`, and `usage.threadTiming` read when its popover opens); a figure no
 * operation measured is left out, never drawn as a zero.
 */

export type MeterPopover = 'stats' | 'tokens'

export const ThreadMeterMessage = UiSchema.TaggedEnum({
  /**
   * The thread (the region's input) and its totals: `null` for a read this page
   * may not make, or a server without the usage plugin, and the line draws nothing.
   */
  Loaded: { thread: Schema.String, usage: Schema.NullOr(ThreadUsage) },
  TimingLoaded: { timing: ThreadTiming },
  TimingFailed: {},
  Opened: { popover: Schema.Literals(['stats', 'tokens']) },
  Closed: { popover: Schema.Literals(['stats', 'tokens']) },
  /** A new answer in the thread: the totals moved. */
  Refreshed: {},
})
export type ThreadMeterMessage = typeof ThreadMeterMessage.Type

/** `usage.thread`: at mount and after each answer. */
export class LoadUsage extends Command.Service<LoadUsage>()('thread-meter/LoadUsage', { args: {}, success: ThreadMeterMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const thread = params.threadId ?? ''
      return () =>
        thread === ''
          ? Effect.succeed(ThreadMeterMessage.Loaded({ thread, usage: null }))
          : client.invoke(usageThread, { threadId: thread }).pipe(
              Effect.match({
                onSuccess: usage => ThreadMeterMessage.Loaded({ thread, usage }),
                onFailure: () => ThreadMeterMessage.Loaded({ thread, usage: null }),
              }),
            )
    }),
  )
}

/** `usage.threadTiming`: it walks every turn's journal, so only when Thread statistics opens. */
export class LoadTiming extends Command.Service<LoadTiming>()('thread-meter/LoadTiming', { args: {}, success: ThreadMeterMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      return () =>
        client
          .invoke(usageThreadTiming, { threadId })
          .pipe(Effect.match({ onSuccess: timing => ThreadMeterMessage.TimingLoaded({ timing }), onFailure: () => ThreadMeterMessage.TimingFailed() }))
    }),
  )
}

const grouping = new Intl.NumberFormat('en-US')

/** "1.2K", "3005M": dshfiles' compact token counts. */
const compact = (count: number): string => {
  if (count < 1_000) return String(count)
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}K`
  return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 1 : 0)}M`
}

/** "≈$0.42", "≈$1,177": an estimate, so it says so; the popover keeps the cents. */
const dollars = (micros: number, cents: boolean): string => {
  const value = micros / 1_000_000
  if (value === 0) return '$0'
  if (value < 0.01) return '<$0.01'
  const shown = cents || value < 100 ? value.toFixed(2) : String(Math.round(value))
  const [whole = '0', fraction] = shown.split('.')
  return `≈$${grouping.format(Number(whole))}${fraction === undefined ? '' : `.${fraction}`}`
}

const exact = (count: number) => `${grouping.format(count)} tok`

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`

/** One part of a pill's reading; `phone: false` is a part a 390 px line leaves to the popover (dshfiles' compact mode). */
interface Segment {
  readonly text: string
  readonly phone: boolean
}

/** What each pill reads, plain: its label, its accessible name and the tooltip shown while an ellipsis cuts it. */
export const MeterReadings = {
  stats: (usage: ThreadUsage): ReadonlyArray<Segment> =>
    usage.turns === null
      ? [{ text: plural(usage.steps, 'step'), phone: true }]
      : [
          { text: plural(usage.turns, 'turn'), phone: true },
          { text: plural(usage.steps, 'step'), phone: false },
        ],
  tokens: (usage: ThreadUsage): ReadonlyArray<Segment> => [
    { text: `${compact(usage.tokens)} tok`, phone: true },
    // A zero cache hit says nothing worth a place on the line (dshfiles b:gyk7); the popover still lists it.
    ...(usage.cacheHit === null || usage.cacheHit === 0 ? [] : [{ text: `Cache hit ${usage.cacheHit.toFixed(2)}%`, phone: false }]),
    ...(usage.costMicros === 0 ? [] : [{ text: dollars(usage.costMicros, false), phone: true }]),
  ],
  text: (segments: ReadonlyArray<Segment>) => segments.map(segment => segment.text).join(' · '),
  /** Thread statistics' rows, each only when something measured it (dshfiles drops a row at zero). */
  timing: (timing: ThreadTiming): ReadonlyArray<readonly [string, string]> => [
    ...(timing.llmMs === null || timing.llmMs === 0 ? [] : [['LLM time', TextKit.duration({ millis: timing.llmMs })] as const]),
    ...(timing.toolMs === null || timing.toolMs === 0 ? [] : [['Tool time', TextKit.duration({ millis: timing.toolMs })] as const]),
    ...(timing.ttftMs === null ? [] : [['Avg time to first token (TTFT)', TextKit.duration({ millis: timing.ttftMs })] as const]),
    ...(timing.tokensPerSecond === null ? [] : [['Tokens per second (TPS)', `${Math.round(timing.tokensPerSecond)} tok/s`] as const]),
  ],
  /** Token usage's rows: cache hit, then the buckets; a cache that was never written drops its row. */
  usage: (usage: ThreadUsage): ReadonlyArray<readonly [string, string]> => [
    ...(usage.cacheHit === null ? [] : [['Cache hit', `${usage.cacheHit.toFixed(2)}%`] as const]),
    ['Uncached input', exact(usage.uncachedInputTokens)],
    ['Cached input', exact(usage.cachedInputTokens)],
    ...(usage.cacheWriteTokens === 0 ? [] : [['Cache write', exact(usage.cacheWriteTokens)] as const]),
    ['Output', exact(usage.outputTokens)],
    ...(usage.costMicros === 0 ? [] : [['Cost', dollars(usage.costMicros, true)] as const]),
  ],
}

const styles = {
  line: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5, minWidth: 0, marginLeft: 'auto' }),
  anchor: css.class({ display: 'inline-flex', minWidth: 0 }),
  // dshfiles' quiet pill: 20 px, a hover fill only; a phone's finger gets 44 px from the hit area around it.
  pill: css.class({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    boxSizing: 'border-box',
    maxWidth: '100%',
    minWidth: 0,
    height: '20px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    fontFamily: 'sans',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg-muted' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-hover', color: 'fg-muted' },
    touch: { '&::after': { content: '""', position: 'absolute', insetInline: 0, insetBlock: '-12px' } },
  }),
  icon: css.class({ width: '14px', height: '14px' }),
  segment: css.class({ display: 'inline' }),
  // A part the phone's line leaves to the popover; a reading never starts with its separator there (the first part stays).
  wideSegment: css.class({ phone: { display: 'none' } }),
  floating: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  // dshfiles' stat dialog: sized to its widest row, 16 px in, a title over a rule, two columns of quiet figures.
  popover: css.class({
    boxSizing: 'border-box',
    width: 'max-content',
    minWidth: 'min(300px, calc(100vw - 24px))',
    maxWidth: 'min(440px, calc(100vw - 24px))',
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg-muted',
    fontSize: 'xs',
    lineHeight: 'normal',
    outline: 'none',
  }),
  title: css.class({
    display: 'flex',
    justifyContent: 'space-between',
    gap: 2,
    margin: 0,
    paddingBottom: 1,
    marginBottom: 1.25,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    color: 'fg',
    fontWeight: 'medium',
    fontVariantNumeric: 'tabular-nums',
  }),
  titleLabel: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75 }),
  rows: css.class({ display: 'grid', gridTemplateColumns: 'minmax(76px, auto) minmax(0, 1fr)', columnGap: 2, rowGap: 0.75, margin: 0 }),
  term: css.class({ margin: 0, color: 'fg-subtle' }),
  value: css.class({ margin: 0, color: 'fg-muted', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }),
  note: css.class({ margin: 0, color: 'fg-subtle' }),
}

const ThreadMeterModel = Schema.Struct({
  thread: Schema.String,
  usage: Schema.NullOr(ThreadUsage),
  /** `null` until Thread statistics opened once; `failed` keeps the reason it could not be read apart from "reading". */
  timing: Schema.NullOr(ThreadTiming),
  timingFailed: Schema.Boolean,
  open: Schema.NullOr(Schema.Literals(['stats', 'tokens'])),
})
type ThreadMeterModel = typeof ThreadMeterModel.Type

const Def = Html.component({ name: 'ThreadMeter', model: ThreadMeterModel, message: ThreadMeterMessage, events: IslandEvents })
type H = Html.H<ThreadMeterMessage>

const ids = (thread: string, popover: MeterPopover) => ({ trigger: `meter-${popover}-${thread}`, layer: `meter-${popover}-layer-${thread}` })

const pill = (
  h: H,
  model: ThreadMeterModel,
  options: {
    readonly popover: MeterPopover
    readonly segments: ReadonlyArray<Segment>
    readonly icon: string
    readonly title: string
    readonly titleValue: string | null
    readonly body: ReadonlyArray<View.Content<ThreadMeterMessage>>
  },
) => {
  const id = ids(model.thread, options.popover)
  const text = MeterReadings.text(options.segments)
  const placed = {
    open: model.open === options.popover,
    id: id.layer,
    triggerId: id.trigger,
    // Anchored to its own chip, opening upward from the chip's edge (a menu bar's dropdown, Linear's footer counts), and
    // shifted back inside the page near an edge.
    side: 'top',
    align: 'start',
    sideOffset: 6,
    collisionPadding: 12,
    // As the context ring's sheet: never wider than a phone's page for the frame before the popup has its width.
    positionMethod: 'fixed',
  } as const
  return Popover(h, {
    key: `meter-${options.popover}`,
    props: placed,
    onEmit: {
      RequestedOpen: () => ThreadMeterMessage.Opened({ popover: options.popover }),
      RequestedClose: () => ThreadMeterMessage.Closed({ popover: options.popover }),
      Settled: () => undefined,
    },
    view: parts => {
      const portal = parts.portal(h.dialog.class(styles.floating))
      return h.span.class(styles.anchor).children(
        parts.trigger({
          element: h.button
            .attr('type', 'button')
            .attr('id', id.trigger)
            .attr('data-meter', options.popover)
            .attr('aria-haspopup', 'dialog')
            .attr('aria-label', text)
            .attr('data-tip', text)
            .attr('data-tip-when', 'cut')
            .class(styles.pill)
            .children(
              h.span.class(classes(iconMasks[options.icon === 'gauge' ? 'gauge' : 'database'], styles.icon)).attr('aria-hidden', 'true'),
              h.span
                .class(truncate)
                .children(
                  ...options.segments.map((segment, index) =>
                    h.span.class(segment.phone ? styles.segment : styles.wideSegment).children(index === 0 ? segment.text : ` · ${segment.text}`),
                  ),
                ),
            ),
        }),
        ...(portal === undefined
          ? []
          : [
              portal.children(
                parts.positioner(h.div.class(styles.floating)).children(
                  parts
                    .popup(h.div)
                    .attr('data-meter-popover', options.popover)
                    .attr('aria-label', options.title)
                    .class(styles.popover)
                    .children(
                      h.p
                        .class(styles.title)
                        .children(
                          h.span
                            .class(styles.titleLabel)
                            .children(
                              h.span.class(classes(iconMasks[options.icon === 'gauge' ? 'gauge' : 'database'], styles.icon)).attr('aria-hidden', 'true'),
                              options.title,
                            ),
                          options.titleValue !== null && h.span.children(options.titleValue),
                        ),
                      ...options.body,
                    ),
                ),
              ),
            ]),
      )
    },
  })
}

const rows = (h: H, entries: ReadonlyArray<readonly [string, string]>, part: string) =>
  h.dl
    .class(styles.rows)
    .attr('data-meter-rows', part)
    .children(...entries.flatMap(([term, value]) => [h.dt.class(styles.term).children(term), h.dd.class(styles.value).children(value)]))

const statsBody = (h: H, model: ThreadMeterModel) => {
  if (model.timingFailed) return [h.p.class(styles.note).attr('role', 'alert').children('The timing could not be read. Open it again to retry.')]
  if (model.timing === null) return [h.p.class(styles.note).attr('aria-busy', 'true').children('Reading the timing…')]
  const entries = MeterReadings.timing(model.timing)
  return entries.length === 0 ? [h.p.class(styles.note).children('No call reported its timing yet.')] : [rows(h, entries, 'stats')]
}

export const ThreadMeterNoDeps = Def.make({
  init: $ => $.set({ thread: '', usage: null, timing: null, timingFailed: false, open: null }).run(LoadUsage.make()),
  subscriptions: ({ model }) => [
    model.thread === ''
      ? false
      : Subscription.make('answers', model.thread, (thread: string) =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread, tail: 1 })))).pipe(
            // A fast first answer can land between the empty usage read and the watch. It is then in the snapshot, never a delta.
            Stream.filter(event =>
              event._tag === 'Delta'
                ? event.message.author.kind !== 'human'
                : model.usage?.steps === 0 && event.messages.some(message => message.author.kind !== 'human'),
            ),
            Stream.map(() => ThreadMeterMessage.Refreshed()),
            Stream.catchCause(() => Stream.empty),
          ),
        ),
  ],
  update: {
    Loaded: ($, { thread, usage }) => $.evolve(usage === null ? { thread, usage, open: null } : { thread, usage }),
    TimingLoaded: ($, { timing }) => $.evolve({ timing, timingFailed: false }),
    TimingFailed: $ => $.evolve({ timingFailed: true }),
    // Statistics read again on each open: the turns just taken count.
    Opened: ($, { popover }) => (popover === 'stats' ? $.evolve({ open: popover, timingFailed: false }).run(LoadTiming.make()) : $.evolve({ open: popover })),
    Closed: ($, { popover }) => ($.model.open === popover ? $.evolve({ open: null }) : $),
    Refreshed: $ => ($.model.open === 'stats' ? $.run(LoadUsage.make()).run(LoadTiming.make()) : $.run(LoadUsage.make())),
  },
  view: (h, model) => {
    const usage = model.usage
    // Nothing ran yet, or the read is not allowed here: the line keeps its room and draws no pill.
    if (usage === null || usage.steps === 0) return h.span.class(styles.line).attr('data-part', 'thread-meter')
    const tokens = usage.uncachedInputTokens + usage.cachedInputTokens + usage.cacheWriteTokens + usage.outputTokens
    return h.span
      .class(styles.line)
      .attr('data-part', 'thread-meter')
      .children(
        pill(h, model, {
          popover: 'stats',
          segments: MeterReadings.stats(usage),
          icon: 'gauge',
          title: 'Thread statistics',
          titleValue: null,
          body: statsBody(h, model),
        }),
        tokens !== 0 &&
          pill(h, model, {
            popover: 'tokens',
            segments: MeterReadings.tokens(usage),
            icon: 'database',
            title: 'Token usage',
            titleValue: exact(tokens),
            body: [rows(h, MeterReadings.usage(usage), 'tokens')],
          }),
      )
  },
})

export const ThreadMeter = ThreadMeterNoDeps.pipe(Component.provide([LoadUsage.layer, LoadTiming.layer], { local: true }))

export default { component: ThreadMeter, events: IslandEvents } satisfies IslandModule
