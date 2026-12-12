import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Option, Schema } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { FollowTagMemory, type FollowTagSpot } from './follow-tag-memory.ts'

/**
 * Follow mode's frame (owner round 40, after Figma's observation mode, tldraw's following indicator and Zed's followed
 * pane): while the page follows someone, a 2 px outline in their avatar's colour runs round the page, and its bottom
 * edge carries a tab with their name and Stop. Nothing to read in a corner: the whole page says it is not yours right now.
 * Until a person moves it, the tab stands on the bottom edge, not the top: the top edge is the tab strip at every width,
 * and a tab hung from it covered a tab's title and close button (owner round 44, with eight tabs open); the bottom
 * edge's middle is the status bar's empty span between its two groups.
 * It takes no press but the tag's, and Stop is a follow control, so pressing it is not an own input (`follow.ts`).
 *
 * The tag moves and tucks away (owner ask): dragging it anywhere inside the window leaves it there, and this browser
 * keeps the spot (`follow-tag-memory.ts`); the arrow keys move it once its name has the focus, since dragging needs a
 * pointer. Folded, it becomes a chip in the status bar that brings it back on a press.
 */

/** A participant's palette entry (`participants` AvatarColor) as the page's tones: the cursors' and the avatars' tints. */
// The frame is an inset outline in the person's tone: tokens only, so the atomic sheet spells it.
const edge = { outlineWidth: '2px', outlineStyle: 'solid', outlineOffset: '-2px' } as const
const tones = {
  cobalt: { edge: css.class({ ...edge, outlineColor: 'accent' }), fill: css.class({ backgroundColor: 'accent', color: 'bg' }) },
  green: { edge: css.class({ ...edge, outlineColor: 'success' }), fill: css.class({ backgroundColor: 'success', color: 'bg' }) },
  ink: { edge: css.class({ ...edge, outlineColor: 'fg' }), fill: css.class({ backgroundColor: 'fg', color: 'bg' }) },
} as const
type Tone = keyof typeof tones
const toneOf = (color: string | null): Tone => (color === 'green' || color === 'ink' ? color : 'cobalt')

const styles = {
  frame: css.class({ position: 'fixed', inset: 0, zIndex: 60, pointerEvents: 'none' }),
  /** Picked up, the tag's canvas is the whole window: the frame takes the drop anywhere inside the page. */
  catching: css.class({ pointerEvents: 'auto' }),
  tag: css.class({
    position: 'absolute',
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingLeft: 1.25,
    paddingRight: 0.25,
    fontSize: 'sm',
    fontWeight: 'medium',
    pointerEvents: 'auto',
    cursor: 'grab',
    '&[data-dragging="true"]': { cursor: 'grabbing' },
    // A finger's targets on the phone, as the bar's own chips are.
    touch: { '& button': { minWidth: '44px', minHeight: '44px' } },
  }),
  // Figma's name tab, stood on the page's bottom edge until a person moves it: square at the bottom, 6 px at the top, as
  // tall as the status bar it stands on so its top edge clears the page above (visual council, round 44).
  docked: css.class({
    bottom: 0,
    left: '50%',
    transform: 'translateX(-50%)',
    maxWidth: 'calc(100vw - 32px)',
    paddingBlock: 0,
    borderTopLeftRadius: 'md',
    borderTopRightRadius: 'md',
  }),
  /** Moved, the tag is a card where it was put down: rounded all round. */
  free: css.class({ paddingBlock: 0.25, borderRadius: 'md' }),
  // The tag's nearest edge to the window is the one that stays put: dropped near the right or the bottom, it grows back
  // towards the page instead of off it.
  anchorRight: css.class({ transform: 'translateX(-100%)' }),
  anchorBottom: css.class({ transform: 'translateY(-100%)' }),
  anchorCorner: css.class({ transform: 'translate(-100%, -100%)' }),
  name: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  // The tag's own ink on its colour: the ghost icon buttons keep their shape, not their muted grey.
  tagControl: css.class({ color: 'inherit', _hover: { color: 'inherit', backgroundColor: 'transparent', opacity: 0.8 } }),
  /** The status bar's compact chip: her tone on the bar's quiet line, a press brings the tag back. */
  chip: css.class({ maxWidth: '14rem', fontSize: 'xs' }),
  chipTone: {
    cobalt: css.class({ color: 'accent' }),
    green: css.class({ color: 'success' }),
    ink: css.class({ color: 'fg' }),
  } as const,
}

/** The corner the tag hangs from, so a spot near an edge grows away from it. */
const anchorOf = (spot: FollowTagSpot) => {
  const right = spot.x > 0.5
  const bottom = spot.y > 0.5
  if (right && bottom) return styles.anchorCorner
  if (right) return styles.anchorRight
  return bottom ? styles.anchorBottom : false
}

/** The drag data type the tag carries: the drop on the frame is the tag being put down. */
export const followTagDrag = 'application/x-notrecode-follow-tag'

/** A spot's fraction as the percentage the tag is drawn at: `0.25` reads `25%`. */
const percent = (fraction: number) => `${Number((fraction * 100).toFixed(2))}%`

/** The room the tag has on its side of the window: it ends before the edge rather than running past it. */
const room = (spot: FollowTagSpot) => percent(spot.x > 0.5 ? spot.x : 1 - spot.x)

/** An arrow key's step, as a fraction of the window: a tag drawn on a phone still moves by a visible amount. */
const nudge = 0.02

const FollowFrameModel = Schema.Struct({ spot: Schema.Struct({ x: Schema.Number, y: Schema.Number }), placed: Schema.Boolean, dragging: Schema.Boolean })

const FollowFrameMessage = UiSchema.TaggedEnum({
  Pressed: {},
  PressedFold: {},
  Picked: {},
  Dropped: { dropped: Schema.Boolean },
  Moved: { x: Schema.Number, y: Schema.Number },
  Nudged: { dx: Schema.Number, dy: Schema.Number },
})
export const FollowFrameEvents = UiSchema.TaggedEnum({ Stop: {}, Fold: {} })

const FollowFrameDef = Html.component({
  name: 'FollowFrame',
  props: Schema.Struct({ name: Schema.String, color: Schema.NullOr(Schema.String), folded: Schema.Boolean }),
  model: FollowFrameModel,
  message: FollowFrameMessage,
  events: FollowFrameEvents,
})

/** The tag itself: the name's handle, the fold control and Stop, where this person put it for this browser. */
const tagView = (h: Html.H<typeof FollowFrameMessage.Type>, model: typeof FollowFrameModel.Type, tone: Tone, spot: FollowTagSpot, name: string) =>
  h.div
    .attr('id', 'follow-frame-tag')
    .attr('data-dock', model.placed ? 'free' : 'panel')
    .attr('data-dragging', model.dragging ? 'true' : 'false')
    .attr('style', model.placed ? `left:${percent(spot.x)};top:${percent(spot.y)};max-width:calc(${room(spot)} - 8px)` : undefined)
    .class(classes(styles.tag, tones[tone].fill, model.placed ? classes(styles.free, anchorOf(spot)) : styles.docked))
    .children(
      h.span
        .attr('id', 'follow-frame-name')
        .attr('tabindex', '0')
        .attr('aria-label', `Following ${name}: drag the tag, or press the arrow keys to move it`)
        .attr('data-tip', 'Drag to move, or use the arrow keys')
        .class(styles.name)
        .draggable({ [followTagDrag]: 'tag' }, { effectAllowed: 'move' })
        .on('dragstart', FollowFrameMessage.Picked())
        .on('dragend', ({ dropped }) => FollowFrameMessage.Dropped({ dropped }))
        .on(
          'keydown',
          ({ key }) => {
            const dx = key === 'ArrowLeft' ? -nudge : key === 'ArrowRight' ? nudge : 0
            const dy = key === 'ArrowUp' ? -nudge : key === 'ArrowDown' ? nudge : 0
            return dx === 0 && dy === 0 ? undefined : FollowFrameMessage.Nudged({ dx, dy })
          },
          { preventDefault: true },
        )
        .children(`Following ${name}`),
      h.button
        .attr('type', 'button')
        .attr('id', 'follow-frame-fold')
        .attr('data-follow-control', '')
        .attr('aria-label', 'Minimize the following tag')
        .attr('data-tip', 'Minimize · the status bar keeps it')
        .class(classes(buttonClasses.iconSm, styles.tagControl))
        .on('click', FollowFrameMessage.PressedFold())
        .children(h.span.class(iconMasks.chevronDown).attr('aria-hidden', 'true')),
      h.button
        .attr('type', 'button')
        .attr('id', 'follow-frame-stop')
        .attr('data-follow-control', '')
        .attr('aria-label', `Stop following ${name}`)
        .attr('data-tip', 'Stop following (Esc)')
        .class(classes(buttonClasses.iconSm, styles.tagControl))
        .on('click', FollowFrameMessage.Pressed())
        .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
    )

export const FollowFrame = FollowFrameDef.make({
  init: $ => {
    const kept = FollowTagMemory.read()
    return $.set({ spot: Option.getOrElse(kept, () => FollowTagMemory.docked), placed: Option.isSome(kept), dragging: false })
  },
  update: {
    Pressed: $ => $.emit(FollowFrameEvents.Stop()),
    PressedFold: $ => $.emit(FollowFrameEvents.Fold()),
    Picked: $ => $.evolve({ dragging: true }),
    Dropped: $ => $.evolve({ dragging: false }),
    Moved: ($, { x, y }) => {
      const spot = FollowTagMemory.clamp({ x, y })
      FollowTagMemory.write(spot)
      return $.evolve({ spot, placed: true, dragging: false })
    },
    Nudged: ($, { dx, dy }) => {
      const spot = FollowTagMemory.clamp({ x: $.model.spot.x + dx, y: $.model.spot.y + dy })
      FollowTagMemory.write(spot)
      return $.evolve({ spot, placed: true })
    },
  },
  view: (h, model) => {
    const tone = toneOf(h.props.color)
    const spot = model.spot
    return (
      h.div
        .attr('id', 'follow-frame')
        .attr('role', 'status')
        .attr('aria-live', 'polite')
        .attr('data-color', tone)
        .class(classes(styles.frame, tones[tone].edge, model.dragging && styles.catching))
        // Dropped, the tag is where the pointer let it go, as a fraction of the window: the frame is the whole window.
        .dropTarget({ accepts: [followTagDrag], dropEffect: 'move' })
        .on('drop', ({ x, y, width, height }) => FollowFrameMessage.Moved({ x: width === 0 ? spot.x : x / width, y: height === 0 ? spot.y : y / height }))
        .children(h.props.folded ? null : tagView(h, model, tone, spot, h.props.name))
    )
  },
})

const FollowTagChipMessage = UiSchema.TaggedEnum({ Pressed: {} })
export const FollowTagChipEvents = UiSchema.TaggedEnum({ Restore: {} })

const FollowTagChipDef = Html.component({
  name: 'FollowTagChip',
  props: Schema.Struct({ name: Schema.String, color: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: FollowTagChipMessage,
  events: FollowTagChipEvents,
})

/**
 * The folded tag, in the status bar (as the WebMCP strip folds into a chip): her name where the page's own state lives,
 * never over the page's content. A press brings the tag back, and it is a follow control, so it is not an own input that
 * ends the follow — the × beside it, once restored, is what stops it.
 */
export const FollowTagChip = FollowTagChipDef.make({
  init: $ => $.set(null),
  update: { Pressed: $ => $.emit(FollowTagChipEvents.Restore()) },
  view: h =>
    h.button
      .attr('type', 'button')
      .attr('id', 'follow-status-chip')
      .attr('data-follow-control', '')
      .attr('aria-label', `Following ${h.props.name}: show the tag again`)
      .attr('data-tip', 'Minimized · press to show the tag')
      .attr('data-tip-side', 'top')
      .class(classes(buttonClasses.ghostSm, styles.chip, styles.chipTone[toneOf(h.props.color)]))
      .on('click', FollowTagChipMessage.Pressed())
      .children(`Following ${h.props.name}`),
})
