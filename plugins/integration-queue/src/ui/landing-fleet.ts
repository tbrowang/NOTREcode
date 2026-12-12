import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { gripGlyph } from '@notrecode/web-plugin/grip'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { Context, Effect, Schema } from 'effect'
import { LandingHistoryRow, LandingQueueEntry, LandingStatus, landingHistory, landingQueue } from '../contracts.ts'

/**
 * The Fleet landing queue panel: the lead's `land-queue.txt` and its `ledger.tsv` as one screen, so the queue the shell
 * consumer drains is visible where the rest of the work lives. It replicates the landing queue screens a fleet owner
 * already knows (GitHub's merge queue, Buildkite's queue, the integration queue beside it): the rows read top to bottom
 * in the order the consumer works them — running lanes, then the line, then what the ledger settled — and every row keeps
 * one right-hand verdict. Nothing here decides or lands anything: the consumer owns that.
 */

export const LandingFleetMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(LandingQueueEntry), history: Schema.Array(LandingHistoryRow) },
  Failed: { message: Schema.String },
  Toggled: { bookmark: Schema.String },
  Refresh: {},
})

/** The verdict column's pieces, as whole classes: YumCSS class strings can collide, so a state never overrides another. */
const verdictBase = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.25,
  flex: 'none',
  alignSelf: 'flex-start',
  minHeight: '24px',
  fontSize: 'xs',
  fontWeight: 'medium',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
} as const

/** Every verdict keeps one label weight; only the colour says how the line ended, and only the sha is muted mono. */
const styles = {
  verdict: css.class(verdictBase, { color: 'fg' }),
  verdictRefused: css.class(verdictBase, { color: 'danger-ink' }),
  verdictSettled: css.class(verdictBase, { color: 'fg-muted' }),
  titleRow: css.class({ alignItems: 'center' }),
  refresh: css.class({
    flex: 'none',
    marginInlineStart: '4px',
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
  rowAlign: css.class({ justifyContent: 'center', minWidth: 0, boxSizing: 'border-box' }),
  head: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    alignSelf: 'stretch',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 0.5,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
  }),
  /** The row's text cell: `min-width: 0` lets the long mono line shrink and truncate instead of widening the card. */
  name: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0, flex: '1 1 0', overflow: 'hidden' }),
  facts: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    phone: { flexBasis: '100%', paddingInlineStart: '24px' },
  }),
  icon: css.class({ flex: 'none' }),
  iconNeutral: css.class({ color: 'fg-subtle' }),
  iconPushed: css.class({ color: 'success-ink' }),
  iconRefused: css.class({ color: 'danger-ink' }),
  bookmark: css.class({ fontFamily: 'mono', fontSize: 'md', fontWeight: 'medium', color: 'fg', overflowWrap: 'anywhere' }),
  /** A chip: its own text never wraps, the line wraps between chips only. */
  meta: css.class({
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-subtle',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  lane: css.class({
    flex: '0 1 auto',
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  /** The host name: it fits beside the lane number on a desktop, and a phone spends that width on the time instead. */
  host: css.class({ phone: { display: 'none' } }),
  sha: css.class({ fontFamily: 'mono', fontWeight: 'normal', color: 'fg-muted', whiteSpace: 'nowrap' }),
  checkWrap: css.class({
    boxSizing: 'border-box',
    flexBasis: '100%',
    minWidth: 0,
    maxWidth: '100%',
    paddingInlineStart: '24px',
    display: 'flex',
    flexDirection: 'column',
  }),
  check: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    textAlign: 'left',
    cursor: 'pointer',
    // A full-width disclosure line: 340 px of hit area over 28 px, so the reason sits right under the metadata
    // instead of inside a 44 px box's empty padding (council r2 and r3: the blank read as a spacing bug).
    phone: { minHeight: '28px' },
    touch: { minHeight: '28px' },
  }),
  caret: css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '10px',
    height: '10px',
    backgroundColor: 'currentColor',
    maskImage:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E\")",
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    maskSize: 'contain',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
  }),
  caretOpen: css.class({ transform: 'rotate(90deg)' }),
  /** The closed check: one line, cut with an ellipsis. */
  checkClip: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  /** The opened check: the same line, wrapped, so the full failing test reads in place. */
  checkFull: css.class({ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'normal' }),
  reason: css.class({ margin: 0, paddingBlock: 0.5, color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }),
  group: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    minHeight: '28px',
    paddingInline: 2,
    paddingBlock: 0.5,
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
    phone: { paddingInline: 1.5 },
  }),
  groupCount: css.class({ fontVariantNumeric: 'tabular-nums' }),
}

/** One row the panel draws, from the queue file or from the ledger's settled verdicts. */
interface FleetRow {
  readonly status: LandingStatus
  readonly bookmark: string
  readonly id: string | null
  readonly at: string | null
  /** Its place in the queue file (`1` first), or the index of a verdict read from the ledger. */
  readonly seq: number
  readonly lane: number | null
  readonly lander: string | null
  readonly gate: string | null
  readonly firstRed: string | null
  readonly sha: string | null
  readonly detail: string | null
}

/** The fields the failing-check line needs, whatever side of the queue the row came from. */
interface CheckedRow {
  readonly status: LandingStatus
  readonly detail: string | null
  readonly gate: string | null
  readonly firstRed: string | null
}

/** The one word the right-hand column says for a row, and the sha a push adds beside it. */
const verdictOf = (row: FleetRow) => {
  switch (row.status) {
    case 'running':
      return { label: 'Landing', sha: null }
    case 'pushed':
      return { label: 'Pushed', sha: row.sha }
    case 'refused':
      return { label: 'Refused', sha: null }
    case 'host-failed':
      return { label: 'Host failed', sha: null }
    case 'cancelled':
      return { label: 'Cancelled', sha: null }
    default:
      return { label: `Queued #${String(row.seq)}`, sha: null }
  }
}

const glyphOf = (status: LandingStatus): readonly [string, string] => {
  switch (status) {
    case 'running':
      return [panelIcons.bolt, styles.iconNeutral]
    case 'pushed':
      return [panelIcons.check, styles.iconPushed]
    case 'refused':
    case 'host-failed':
      return [panelIcons.xCircle, styles.iconRefused]
    default:
      return [panelIcons.branch, styles.iconNeutral]
  }
}

/** One class per verdict, never two that set the same property: a YumCSS class string is not a cascade layer. */
const verdictClass = (status: LandingStatus): string => {
  switch (status) {
    case 'refused':
      return styles.verdictRefused
    case 'cancelled':
      return styles.verdictSettled
    default:
      return styles.verdict
  }
}

/** The failing check a refused row keeps inline: the gate, then the assertion that failed, or the conflict list a
 * conflict refusal names. Opening the row swaps that line for the whole first red (its file and suite chain included),
 * so a phone never spends its first lines on a path when the assertion is what stopped the landing.
 */
const failingCheck = (row: CheckedRow) => {
  if (row.status !== 'refused' && row.status !== 'host-failed') return { short: '', full: '' }
  const detail = row.detail?.trim() ?? ''
  if (row.firstRed !== null) {
    const gate = row.gate ?? 'test'
    const assertion = row.firstRed.split(' > ').at(-1) ?? row.firstRed
    return { short: `${gate} · ${assertion}`, full: `${gate} · ${row.firstRed}` }
  }
  if (detail.startsWith('CONFLICTS')) {
    const conflicts = `conflicts · ${detail.slice('CONFLICTS'.length).trim()}`
    return { short: conflicts, full: conflicts }
  }
  if (detail === '')
    return { short: 'The lander refused the batch and the ledger carries no reason.', full: 'The lander refused the batch and the ledger carries no reason.' }
  return { short: detail, full: detail }
}

/** The lane chip: the lane number always, the host name on a width that has room for it (hidden on a phone). */
const laneOf = (lane: number | null, lander: string | null) => ({
  lane: lane === null ? null : `lane ${String(lane)}`,
  lander,
  empty: lane === null && lander === null,
})

const rowView = (h: Html.H<typeof LandingFleetMessage.Type>, row: FleetRow, expanded: boolean) => {
  const check = failingCheck(row)
  const verdict = verdictOf(row)
  const lane = laneOf(row.lane, row.lander)
  const [glyph, tone] = glyphOf(row.status)
  return h.li
    .class(panelClasses.row, panelClasses.rowStack, styles.rowAlign)
    .attr('data-fleet-row', row.bookmark)
    .attr('data-fleet-state', row.status)
    .attr('data-fleet-id', row.id ?? '')
    .children(
      h.div
        .class(styles.head)
        .attr('data-fleet-head', '')
        .children(
          h.div.class(styles.name).children(
            h.span.class(styles.icon, tone, glyph).attr('data-fleet-glyph', '').attr('aria-hidden', 'true'),
            h.span.class(styles.bookmark).children(row.bookmark),
            h.span
              .class(styles.facts)
              .attr('data-fleet-facts', '')
              .children(
                h.span
                  .class(styles.meta)
                  .attr('data-fleet-meta', '')
                  .children(row.at ?? ''),
                !lane.empty &&
                  h.span
                    .class(styles.lane)
                    .attr('data-fleet-lane', '')
                    .children('· ', lane.lane, lane.lander !== null && h.span.class(styles.host).children(lane.lane === null ? '' : ' · ', lane.lander)),
              ),
          ),
          h.span
            .class(verdictClass(row.status))
            .attr('data-fleet-verdict', '')
            .children(
              verdict.label,
              verdict.sha !== null && ' ',
              verdict.sha !== null && h.span.class(styles.sha).children(verdict.sha),
              row.status === 'refused' && h.span.class(styles.caret, expanded ? styles.caretOpen : false).attr('aria-hidden', 'true'),
            ),
          check.short !== '' &&
            h.div.class(styles.checkWrap).children(
              h.button
                .attr('type', 'button')
                .attr('data-fleet-check', row.bookmark)
                .attr('aria-expanded', expanded ? 'true' : 'false')
                .attr('data-tip', check.full)
                .class(styles.check)
                .on('click', () => LandingFleetMessage.Toggled({ bookmark: row.bookmark }))
                .children(h.span.class(expanded ? styles.checkFull : styles.checkClip).children(expanded ? check.full : check.short)),
            ),
        ),
    )
}

/** What a row carries whatever side of the queue it came from: the two reads are flattened to one shape before drawing. */
const queueRow = (entry: LandingQueueEntry): FleetRow => ({
  status: entry.status,
  bookmark: entry.bookmark,
  id: entry.id,
  at: entry.since,
  seq: entry.position,
  lane: entry.lane,
  lander: entry.lander,
  gate: entry.gate,
  firstRed: entry.firstRed,
  sha: entry.sha,
  detail: entry.detail,
})

const historyRow = (row: LandingHistoryRow, index: number): FleetRow => ({
  status: row.verdict,
  bookmark: row.bookmark,
  id: null,
  at: row.at,
  seq: index,
  lane: row.lane,
  lander: row.lander,
  gate: row.gate,
  firstRed: row.firstRed,
  sha: row.sha,
  detail: row.detail,
})

/** Newest first, by the ledger's own `YYYY-MM-DD HH:MM:SS`, which sorts as text. */
const byTimeDesc = (left: FleetRow, right: FleetRow): number => (right.at ?? '').localeCompare(left.at ?? '')

const groupRow = (h: Html.H<typeof LandingFleetMessage.Type>, id: string, title: string, count: number) =>
  h.li
    .class(styles.group)
    .attr('data-fleet-group', id)
    .children(h.span.children(title), h.span.class(styles.groupCount).children(String(count)))

const Model = Schema.Struct({
  entries: Schema.NullOr(Schema.Array(LandingQueueEntry)),
  history: Schema.NullOr(Schema.Array(LandingHistoryRow)),
  error: Schema.String,
  expanded: Schema.Array(Schema.String),
})
type Model = typeof Model.Type

/** `landing.queue` plus `landing.history`: what runs and waits, and what the ledger settled. */
const read = (client: Context.Service.Shape<typeof KernelClient>) =>
  Effect.all({ entries: client.invoke(landingQueue, {}), history: client.invoke(landingHistory, { limit: 8 }) }, { concurrency: 'unbounded' }).pipe(
    Effect.match({
      onSuccess: read => LandingFleetMessage.Loaded({ entries: [...read.entries], history: [...read.history.rows] }),
      onFailure: error => LandingFleetMessage.Failed({ message: `The fleet queue could not be read (${describeError(error)}).` }),
    }),
  )

export class LoadLandingFleet extends Command.Service<LoadLandingFleet>()('landing-fleet/Load', {
  args: {},
  success: LandingFleetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.map(KernelClient, client => () => read(client)))
}

const Def = Html.component({ name: 'FleetLandingQueue', model: Model, message: LandingFleetMessage, events: IslandEvents })

export const LandingFleetNoDeps = Def.make({
  init: $ => $.set({ entries: null, history: null, error: '', expanded: [] }).run(LoadLandingFleet.make()),
  update: {
    Loaded: ($, { entries, history }) => $.evolve({ entries: entries, history: history, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Toggled: ($, { bookmark }) =>
      $.evolve({
        expanded: $.model.expanded.includes(bookmark) ? $.model.expanded.filter(open => open !== bookmark) : [...$.model.expanded, bookmark],
      }),
    Refresh: $ => $.evolve({ error: '' }).run(LoadLandingFleet.make()),
  },
  view: (h, model) => {
    const entries = model.entries
    const history = model.history
    const rows: ReadonlyArray<FleetRow> = (entries ?? []).map(queueRow)
    const running = rows.filter(row => row.status === 'running').toSorted((left, right) => (left.lane ?? 0) - (right.lane ?? 0) || left.seq - right.seq)
    const queued = rows.filter(row => row.status === 'queued')
    // A line the file still holds but the ledger already settled (a refusal the consumer has not popped) belongs with the
    // verdicts, never above "Queued #2"; a settled bookmark the file still holds is not listed twice.
    const inQueue = new Set(rows.map(row => row.bookmark))
    const settled = rows.filter(row => row.status !== 'running' && row.status !== 'queued')
    const recent = [...settled, ...(history ?? []).filter(row => !inQueue.has(row.bookmark)).map(historyRow)].toSorted(byTimeDesc).slice(0, 8)
    const live = running.length + queued.length
    return h.section
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        h.header
          .attr('data-panel-header', '')
          .class(panelClasses.header)
          .children(
            h.span.class(panelClasses.grip).attr('data-grip', 'tab').attr('aria-hidden', 'true').children(h.span.class(gripGlyph).attr('data-grip-glyph', '')),
            h.div
              .class(panelClasses.heading)
              .children(
                h.div
                  .class(panelClasses.titleRow, styles.titleRow)
                  .children(
                    h.h1.attr('data-panel-title', '').class(panelClasses.title).children('Fleet landing queue'),
                    entries !== null && h.span.attr('data-panel-count', String(live)).class(panelClasses.count).children(String(live)),
                    h.button
                      .attr('type', 'button')
                      .attr('data-fleet-refresh', '')
                      .class(buttonClasses.secondarySm, styles.refresh)
                      .on('click', LandingFleetMessage.Refresh())
                      .children('Refresh'),
                  ),
              ),
          ),
        model.error === ''
          ? entries === null || history === null
            ? PanelParts.loading(h, { label: 'Reading the fleet queue', marker: 'data-fleet-loading' })
            : entries.length === 0 && history.length === 0
              ? PanelParts.empty(h, {
                  icon: panelIcons.branch,
                  marker: 'data-fleet-empty',
                  title: 'The queue is empty',
                  text: 'Nothing is queued to land yet.',
                })
              : h.ul
                  .class(panelClasses.list)
                  .children(
                    ...(running.length === 0
                      ? []
                      : [groupRow(h, 'running', 'Landing now', running.length), ...running.map(row => rowView(h, row, model.expanded.includes(row.bookmark)))]),
                    ...(queued.length === 0
                      ? []
                      : [
                          groupRow(h, 'queued', 'Queued', queued.length),
                          ...queued.map((row, index) => rowView(h, { ...row, seq: index + 1 }, model.expanded.includes(row.bookmark))),
                        ]),
                    ...(recent.length === 0
                      ? []
                      : [groupRow(h, 'recent', 'Recent', recent.length), ...recent.map(row => rowView(h, row, model.expanded.includes(row.bookmark)))]),
                  )
          : h.div.attr('data-fleet-error', '').children(
              PanelParts.error(h, {
                message: model.error,
                recovery: 'Point this installation at the fleet’s queue files in Settings, then refresh.',
                action: { label: 'Refresh', onPress: LandingFleetMessage.Refresh() },
              }),
            ),
      )
  },
})

export const LandingFleet = LandingFleetNoDeps.pipe(Component.provide([LoadLandingFleet.layer], { local: true }))

export default { component: LandingFleet, events: IslandEvents } satisfies IslandModule
