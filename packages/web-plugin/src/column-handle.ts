import { Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { css } from '@notrecode/design/css'

/**
 * The one width handle of the page (DSH's width handle, generalized): a separator drawn on a column's edge while the
 * pointer is near it. Drag it, nudge it with the arrow keys, or double-click it (or press Home) to go back to the
 * default. Everything that resizes a column draws this one component, so the drag, the keyboard, the `role="separator"`
 * and `aria-valuenow` are written once: the shell's centred page column (`ColumnHandle`'s `'centre'` anchor), the thread
 * panel's conversation column, and a plugin panel's own column such as the Files panel's tree (`'start'`).
 *
 * `anchor: 'centre'` is a centred column: its width is twice the pointer's distance from the centre, so the left arrow
 * widens it. `anchor: 'start'` is a column hanging from its container's start edge (a file tree beside its file): its
 * width is the pointer's distance from that edge, so the right arrow widens it.
 */

/** The element whose edge and width the pointer drags against. */
const ColumnHandleProps = Schema.Struct({
  id: Schema.String,
  width: Schema.Number,
  min: Schema.Number,
  max: Schema.Number,
  /** The element the column sits in: `[data-thread-panel]`, the dock body (`[data-wb-body]`), a panel (`[data-files-panel]`). */
  scope: Schema.String,
  /** Inside `scope`, the box the column is measured against when it is not the scope itself (`null`: the scope). */
  track: Schema.NullOr(Schema.String),
  /** Which of the two the width comes from: a centred column, or one hanging from the box's start edge. */
  anchor: Schema.Literals(['centre', 'start']),
  label: Schema.String,
  tip: Schema.String,
})

const ColumnHandleMessage = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/** The width the reader asked for (the panel clamps it), or `null` for the default. */
const ColumnHandleEvents = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/**
 * The pointer is watched on the window once pressed, so a drag that leaves the strip keeps resizing until it is
 * released. `widest` caps a drag in a panel whose box a test (or a not-yet-laid-out pane) measures as nothing.
 */
const DragColumn = Mount.makeStream(
  'DragColumn',
  { args: { scope: Schema.String, track: Schema.NullOr(Schema.String), widest: Schema.Number, anchor: Schema.Literals(['centre', 'start']) } },
  (handle: HTMLElement, args) =>
    Stream.callback<number>(queue =>
      Effect.gen(function* () {
        const onDown = (down: PointerEvent) => {
          const scope = handle.closest(args.scope)
          if (scope === null) return
          down.preventDefault()
          // A page inside a column of its own (Settings' section beside its list) is measured against that column, not the panel.
          const box = (args.track === null ? scope : (scope.querySelector(args.track) ?? scope)).getBoundingClientRect()
          const centre = box.left + box.width / 2
          const widest = box.width > 0 ? box.width : args.widest
          const onMove = (move: PointerEvent) =>
            Queue.offerUnsafe(queue, Math.round(Math.min(widest, args.anchor === 'centre' ? 2 * Math.abs(move.clientX - centre) : move.clientX - box.left)))
          const onUp = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onUp)
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            handle.addEventListener('pointerdown', onDown)
            // The drag is live: what a scene waits on instead of a timer.
            handle.setAttribute('data-drag', 'ready')
          }),
          () =>
            Effect.sync(() => {
              handle.removeEventListener('pointerdown', onDown)
              handle.removeAttribute('data-drag')
            }),
        )
        return yield* Effect.never
      }),
    ),
)

const styles = {
  // A strip wider than its line, so it is easy to hit; the line shows only while the pointer is on the strip. The strip
  // is the line's hover group: YumCSS cannot yet nest `&::after` under `_hover` (it writes an empty `:is()`).
  handle: css.class({
    position: 'absolute',
    inset: 0,
    cursor: 'col-resize',
    touchAction: 'none',
    borderRadius: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  line: css.class({
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '11px',
    width: '2px',
    borderRadius: 'full',
    backgroundColor: 'transparent',
    pointerEvents: 'none',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    _groupHover: { backgroundColor: 'border-strong' },
  }),
}

const ColumnHandleDef = Html.component({
  name: 'ColumnHandle',
  props: ColumnHandleProps,
  model: Schema.Null,
  message: ColumnHandleMessage,
  events: ColumnHandleEvents,
})

export const ColumnHandle = ColumnHandleDef.make({
  init: $ => $.set(null),
  update: {
    Resized: ($, { width }) => $.emit(ColumnHandleEvents.Resized({ width })),
  },
  view: h =>
    h.div
      .attr('id', h.props.id)
      .class(`${styles.handle} group`)
      .attr('data-part', 'column-handle')
      .attr('role', 'separator')
      .attr('aria-orientation', 'vertical')
      .attr('aria-label', h.props.label)
      .attr('aria-valuemin', String(h.props.min))
      .attr('aria-valuemax', String(h.props.max))
      .attr('aria-valuenow', String(h.props.width))
      .attr('tabindex', '0')
      .attr('data-tip', h.props.tip)
      .onMount(
        DragColumn({ scope: h.props.scope, track: h.props.track, widest: h.props.max, anchor: h.props.anchor }).pipe(
          Mount.map(width => ColumnHandleMessage.Resized({ width })),
        ),
      )
      .children(h.span.class(styles.line).attr('data-part', 'column-line').attr('aria-hidden', 'true'))
      .on('dblclick', ColumnHandleMessage.Resized({ width: null }))
      .on(
        'keydown',
        ({ key, shift }) => {
          // Arrows move the column's edge (left widens a centred column, right widens one hanging from the start), Shift
          // further; Home goes back to the default.
          const step = shift ? 64 : 32
          const grow = h.props.anchor === 'start' ? 1 : -1
          if (key === 'Home') return ColumnHandleMessage.Resized({ width: null })
          if (key === 'ArrowRight') return ColumnHandleMessage.Resized({ width: h.props.width + grow * step })
          if (key === 'ArrowLeft') return ColumnHandleMessage.Resized({ width: h.props.width - grow * step })
          return undefined
        },
        { preventDefault: true },
      ),
})
