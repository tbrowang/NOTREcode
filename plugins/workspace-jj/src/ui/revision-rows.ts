import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import type { VcsGraphLink, VcsRevision } from '../vcs-contracts.ts'

/**
 * One revision row's drawing, shared by the VCS graph panel (`vcs-history.ts`) and the revision chip's graph
 * (`revision-chip.ts`): its lane graph, its workspace and bookmark badges and its first description line. Each takes the
 * caller's `h`, so both components draw the same lanes from the same `vcs.log` answer. Rendering adapted from the
 * owner's dshfiles `@dshfiles/jj-integration` 0.1.0, `revision-graph-cell.tsx` at aa84c7ed3293 (MIT provenance in
 * `vcs-graph.ts`); the renderer uses notrecode's contracts and does not carry over React or Dshx.
 */

const strokes = [
  css.class({ stroke: 'accent' }),
  css.class({ stroke: 'graph-1' }),
  css.class({ stroke: 'graph-2' }),
  css.class({ stroke: 'graph-3' }),
  css.class({ stroke: 'graph-4' }),
  css.class({ stroke: 'graph-5' }),
  css.class({ stroke: 'graph-6' }),
]
const fills = [
  css.class({ fill: 'accent' }),
  css.class({ fill: 'graph-1' }),
  css.class({ fill: 'graph-2' }),
  css.class({ fill: 'graph-3' }),
  css.class({ fill: 'graph-4' }),
  css.class({ fill: 'graph-5' }),
  css.class({ fill: 'graph-6' }),
]
const strokeOf = (color: number) => strokes[color % strokes.length] ?? ''
const fillOf = (color: number) => fills[color % fills.length] ?? ''

/**
 * The graph cell is DSH's: 16 px between lanes and 12 px either side of the outer ones (`graphWidthFor` in dshfiles'
 * revision-graph-cell.tsx), so `16 × lanes + 8` px. The narrow scale is exactly 75% for every row so lines meet
 * even when a branch joins and the next row needs fewer lanes. Past eight lanes the graph is squeezed.
 */
const laneWidths = [
  css.class({ width: '24px', paneNarrow: { width: '18px' } }),
  css.class({ width: '40px', paneNarrow: { width: '30px' } }),
  css.class({ width: '56px', paneNarrow: { width: '42px' } }),
  css.class({ width: '72px', paneNarrow: { width: '54px' } }),
  css.class({ width: '88px', paneNarrow: { width: '66px' } }),
  css.class({ width: '104px', paneNarrow: { width: '78px' } }),
  css.class({ width: '120px', paneNarrow: { width: '90px' } }),
  css.class({ width: '136px', paneNarrow: { width: '102px' } }),
]

const mask = {
  display: 'inline-block',
  flex: 'none',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskSize: 'contain',
  maskPosition: 'center',
} as const

const styles = {
  graph: css.class({ position: 'relative', flex: 'none', alignSelf: 'stretch' }),
  layer: css.class({ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }),
  grab: css.class({ cursor: 'grab' }),
  // Ref chips precede the title, but never take more than half of its line.
  badges: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, flex: '0 1 auto', minWidth: 0, maxWidth: '50%', overflow: 'hidden' }),
  badge: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.25,
    flex: '0 1 auto',
    minWidth: '28px',
    maxWidth: '160px',
    height: '16px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'fg-subtle',
    borderRadius: 'xs',
    fontFamily: 'mono',
    fontSize: '3xs',
    fontWeight: 'medium',
    lineHeight: 'none',
    color: 'fg',
    whiteSpace: 'nowrap',
    '&[data-remote]': { borderStyle: 'dashed', borderColor: 'border-strong', color: 'fg-muted' },
    '&[data-workspace]': { borderColor: 'border', fontFamily: 'sans', color: 'fg-muted' },
    '&[data-workspace][data-current]': { borderColor: 'fg-muted', color: 'fg' },
    paneNarrow: { maxWidth: '96px' },
  }),
  label: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }),
  text: css.class({ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  muted: css.class({ color: 'fg-subtle' }),
  stub: css.class({ strokeDasharray: '1 3', strokeOpacity: 0.6 }),
  monitor: css.class(mask, {
    width: '10px',
    height: '10px',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect width='20' height='14' x='2' y='3' rx='2'/%3E%3Cpath d='M8 21h8M12 17v4'/%3E%3C/svg%3E")`,
  }),
  cloud: css.class(mask, {
    width: '10px',
    height: '10px',
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9Z'/%3E%3C/svg%3E")`,
  }),
  conflict: css.class({ stroke: 'danger', fill: 'bg' }),
  hollow: css.class({ fill: 'bg' }),
  cutout: css.class({ stroke: 'bg' }),
}

/**
 * A lane in the row's own coordinates, DSH's at its comfortable density: 16 units between lanes, the first at 12, 28
 * units tall with the node at 14; a lane leaving the node turns at 21, one entering it at 7, with 6-unit corners.
 */
const laneX = (lane: number) => 12 + lane * 16
const widthOf = (lanes: number) => lanes * 16 + 8
const rowHeight = 28
const middle = rowHeight / 2
const lowTurn = middle + middle / 2
const lanePath = (from: number, to: number, top: number, turn: number, bottom: number): string => {
  const fromX = laneX(from)
  const toX = laneX(to)
  if (fromX === toX) return `M ${fromX} ${top} V ${bottom}`
  const direction = toX > fromX ? 1 : -1
  const radius = Math.min(6, Math.abs(toX - fromX) / 2, turn - top, bottom - turn)
  return `M ${fromX} ${top} V ${turn - radius} Q ${fromX} ${turn} ${fromX + direction * radius} ${turn} H ${toX - direction * radius} Q ${toX} ${turn} ${toX} ${turn + radius} V ${bottom}`
}

/**
 * The row's lanes, stretched to its box (`preserveAspectRatio="none"`, strokes kept at 1.5 px), and its node drawn in a
 * second layer in percentages, so a circle stays round whatever height the row takes (28 px, 44 px on touch). `h` has
 * HTML tags only, while the renderer creates these three in the SVG namespace (`@effect/ui`'s `svgTags`), so the
 * builders are made here from the same `Html.Element` `h` uses.
 */
const graphCell = <M>(h: Html.H<M>, revision: VcsRevision) => {
  const svg = new Html.Element<M, never, Html.EventsOf<'svg'>, SVGSVGElement, 'svg'>('svg')
  const path = new Html.Element<M, never, Html.EventsOf<'path'>, SVGPathElement, 'path'>('path')
  const circle = new Html.Element<M, never, Html.EventsOf<'circle'>, SVGCircleElement, 'circle'>('circle')
  const graph = revision.graph
  const lanes = Math.max(1, graph.laneCount)
  const nodeX = `${(laneX(graph.lane) / widthOf(lanes)) * 100}%`
  const link = (key: string, link: VcsGraphLink, d: string, faded = false) =>
    path
      .key(key)
      .attr('d', d)
      .attr('vector-effect', 'non-scaling-stroke')
      .attr('stroke-opacity', faded ? '0.5' : undefined)
      .class(link.terminal ? `${strokeOf(link.color)} ${styles.stub}` : strokeOf(link.color))
  const nodeColor = graph.color
  // DSH's node sizes at 16 px lanes (radius 0.36 × the lane gap): workspace heads filled, others hollow, a conflict a red ✗.
  const node = () => {
    if (revision.conflict)
      return [
        circle.key('ring').attr('cx', nodeX).attr('cy', '50%').attr('r', '6.25').attr('stroke-width', '2').class(styles.conflict),
        svg
          .key('cross')
          .attr('x', nodeX)
          .attr('y', '50%')
          .attr('overflow', 'visible')
          .children(
            path.attr('d', 'M -2.9 -2.9 L 2.9 2.9 M 2.9 -2.9 L -2.9 2.9').attr('stroke-width', '1.75').attr('stroke-linecap', 'round').class(styles.conflict),
          ),
      ]
    if (revision.workingCopy)
      return [
        circle.key('halo').attr('cx', nodeX).attr('cy', '50%').attr('r', '6.75').attr('stroke-width', '1.5').attr('fill', 'none').class(strokeOf(nodeColor)),
        circle.key('dot').attr('cx', nodeX).attr('cy', '50%').attr('r', '4.5').class(fillOf(nodeColor)),
      ]
    if (revision.workspaces.length > 0)
      return [
        circle
          .key('dot')
          .attr('cx', nodeX)
          .attr('cy', '50%')
          .attr('r', '5.75')
          .attr('stroke-width', '1.5')
          .class(`${fillOf(nodeColor)} ${styles.cutout}`),
      ]
    return [
      circle
        .key('ring')
        .attr('cx', nodeX)
        .attr('cy', '50%')
        .attr('r', '5.25')
        .attr('stroke-width', '2')
        .attr('stroke-opacity', revision.immutable ? '0.6' : '1')
        .class(`${styles.hollow} ${strokeOf(nodeColor)}`),
    ]
  }
  return h.span
    .attr('data-graph-lanes', String(graph.laneCount))
    .attr('data-graph-lane', String(graph.lane))
    .class(`${styles.graph} ${laneWidths[Math.min(lanes, laneWidths.length) - 1] ?? ''}`)
    .children(
      svg
        .attr('aria-hidden', 'true')
        .attr('viewBox', `0 0 ${widthOf(lanes)} ${rowHeight}`)
        .attr('preserveAspectRatio', 'none')
        .attr('fill', 'none')
        .attr('stroke-width', '1.5')
        .attr('stroke-linecap', 'round')
        .class(styles.layer)
        .children(
          ...graph.passing.map((pass, index) => link(`pass-${index}`, pass, lanePath(pass.from, pass.to, 0, lowTurn, rowHeight))),
          ...graph.incoming.map((incoming, index) => link(`in-${index}`, incoming, lanePath(incoming.from, graph.lane, 0, middle / 2, middle))),
          ...graph.outgoing.map((out, index) =>
            link(
              `out-${index}`,
              out,
              out.terminal ? `M ${laneX(graph.lane)} ${middle} V ${middle + middle * 0.75}` : lanePath(graph.lane, out.to, middle, lowTurn, rowHeight),
              revision.immutable,
            ),
          ),
        ),
      svg
        .attr('aria-hidden', 'true')
        .class(styles.layer)
        .children(...node()),
    )
}

/** The drag types the VCS graph's rows carry and take: a local bookmark, a tag, a revision. */
export const dragTypes = {
  bookmark: 'application/x-notrecode-vcs-bookmark',
  tag: 'application/x-notrecode-vcs-tag',
  revision: 'application/x-notrecode-vcs-revision',
} as const

/** A bookmark name once, with the remotes that hold it on this same revision (`main`, `main@git`, `main@origin`). */
interface BookmarkGroup {
  readonly name: string
  readonly local: boolean
  readonly remotes: ReadonlyArray<string>
}

const groupBookmarks = (refs: VcsRevision['bookmarks']): ReadonlyArray<BookmarkGroup> => {
  const names = [...new Set(refs.map(ref => ref.name))]
  return names.map(name => {
    const same = refs.filter(ref => ref.name === name)
    return { name, local: same.some(ref => ref.remote === null), remotes: same.flatMap(ref => (ref.remote === null ? [] : [ref.remote])) }
  })
}

/** jj's colocated `@git` copy mirrors the local bookmark: it is no remote anyone pushes to, so it gets no marker. */
const pushRemotes = (group: BookmarkGroup) => group.remotes.filter(remote => remote !== 'git')

/**
 * One bookmark badge for a name, however many copies sit on this revision (owner round 11): `main` boxed with a cloud
 * when a remote holds it here too, or `main@origin` dashed when only a remote does. The tooltip lists every copy.
 */
const bookmarkBadge = <M>(h: Html.H<M>, group: BookmarkGroup, draggable: boolean, noun: RefNoun) => {
  const Noun = noun === 'branch' ? 'Branch' : 'Bookmark'
  const remotes = pushRemotes(group)
  const copies = [...(group.local ? [group.name] : []), ...group.remotes.map(remote => `${group.name}@${remote}`)].join(', ')
  if (!group.local) {
    const remote = remotes[0] ?? group.remotes[0] ?? ''
    return h.span
      .key(`r-${group.name}`)
      .attr('data-bookmark', `${group.name}@${remote}`)
      .attr('data-remote', remote)
      .attr('data-tip', `Remote ${noun} ${copies}`)
      .attr('data-tip-side', 'bottom')
      .class(styles.badge)
      .children(h.span.class(styles.label).children(`${group.name}@${remote}`))
  }
  const synced = remotes.length === 0 ? '' : ` · in sync with ${remotes.join(', ')}`
  const badge = h.span
    .key(`b-${group.name}`)
    .attr('data-bookmark', group.name)
    .attr('data-remotes', remotes.length === 0 ? undefined : remotes.join(' '))
    .attr('data-tip', draggable ? `${Noun} ${group.name}${synced} · drag onto a revision to move it there` : `${Noun} ${copies}`)
    .attr('data-tip-side', 'bottom')
    .children(
      h.span.class(styles.label).children(group.name),
      remotes.length !== 0 && h.span.attr('aria-label', `on ${remotes.join(', ')}`).class(styles.cloud),
    )
  return draggable
    ? badge.class(styles.badge, styles.grab).draggable({ [dragTypes.bookmark]: group.name }, { effectAllowed: 'move' })
    : badge.class(styles.badge)
}

/** What a ref is called: jj's bookmark, git's branch. */
type RefNoun = 'bookmark' | 'branch'

interface BadgeOptions {
  readonly draggable?: boolean
  /** Default `bookmark`. */
  readonly noun?: RefNoun
}

/**
 * Workspace badges, then one badge per bookmark name, then tags. With `draggable`, a local bookmark and a tag drag as
 * themselves onto another row (the panel asks, then moves them there).
 */
const badges = <M>(h: Html.H<M>, revision: VcsRevision, options: BadgeOptions = {}) =>
  h.span.class(styles.badges).children(
    ...revision.workspaces.map(workspace =>
      h.span
        .key(`ws-${workspace.name}`)
        .attr('data-workspace', workspace.name)
        .attr('data-current', revision.workingCopy ? '' : undefined)
        .attr('data-tip', revision.workingCopy ? `Working copy of workspace ${workspace.name}` : `Workspace ${workspace.name}`)
        .attr('data-tip-side', 'bottom')
        .class(styles.badge)
        .children(h.span.attr('aria-hidden', 'true').class(styles.monitor), h.span.class(styles.label).children(workspace.label)),
    ),
    ...groupBookmarks(revision.bookmarks).map(group => bookmarkBadge(h, group, options.draggable === true, options.noun ?? 'bookmark')),
    ...revision.tags.map(tag =>
      options.draggable === true
        ? h.span
            .key(`t-${tag}`)
            .attr('data-tag', tag)
            .attr('data-tip', `Drag ${tag} onto a revision to move it there`)
            .class(styles.badge, styles.grab)
            .draggable({ [dragTypes.tag]: tag }, { effectAllowed: 'move' })
            .children(tag)
        : h.span.key(`t-${tag}`).attr('data-tag', tag).class(styles.badge).children(tag),
    ),
  )

/** What the row says: the first line, or a muted "No description"; an empty revision adds a muted "No changes". */
const summary = <M>(h: Html.H<M>, revision: VcsRevision) =>
  h.span
    .attr('data-description', '')
    .class(styles.text)
    .children(
      revision.description === '' ? h.span.class(styles.muted).children(revision.empty ? 'wip' : 'No description') : revision.description,
      revision.empty ? h.span.class(styles.muted).children(' · No changes') : [],
    )

/** One revision row's three parts, each taking the caller's `h`. */
export class RevisionRow {
  static readonly graph = graphCell
  static readonly badges = badges
  static readonly summary = summary
}
