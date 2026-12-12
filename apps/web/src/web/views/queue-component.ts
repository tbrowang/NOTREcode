import { Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentQueueList, QueuedMessage } from '@notrecode/agent-loop/queue'
import { Quotes } from '@notrecode/threads/contracts'
import { Effect, Queue as Mailbox, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { unlessNotExposed } from '../errors.ts'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { gripGlyph } from '@notrecode/web-plugin/grip'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { QueueChange } from './queue-change.ts'
import { stackCard, stackIcons, stackReadable, stackText } from '@notrecode/web-plugin/stack-card'

/**
 * The thread's queued messages, the bottom card of DSH's stack above the composer: what a person queued while a turn
 * ran (`agent.queue.list`), top first, each sent as its own turn once the running one completes. A header says how many
 * and folds the list; each row has a drag handle (pointer or touch; Alt+↑/↓ on a focused row), the text, and on the
 * right ↑ ↓, edit, send now, delete and send. Every action is a `QueueChange` the row emits: the thread panel runs it
 * (`page.thread.queue`, the same command a driver calls) and reads the queue again by raising `version`. A move is drawn
 * at once and confirmed by that read. An empty queue draws nothing.
 */

/**
 * `version` changes whenever the queue may have: the panel queued or changed a message, or a turn started or ended.
 * `stopped`: the thread's last turn was stopped, which sends nothing from the queue until a person does.
 */
const QueueProps = Schema.Struct({ threadId: Schema.String, version: Schema.String, busy: Schema.Boolean, stopped: Schema.Boolean })

/** A drag in progress, from the handle's pointer: the row it carries and where it would land. */
const Drag = Schema.Union([
  Schema.TaggedStruct('Over', { id: Schema.String, index: Schema.Int }),
  Schema.TaggedStruct('Drop', { id: Schema.String, index: Schema.Int }),
  Schema.TaggedStruct('Cancel', {}),
])
type Drag = typeof Drag.Type

export const QueueMessage = UiSchema.TaggedEnum({
  Loaded: { messages: Schema.Array(QueuedMessage) },
  Failed: { message: Schema.String },
  Toggled: {},
  Pressed: { id: Schema.String, change: QueueChange },
  Dragged: { drag: Drag },
  /** A row's "N images" or one of its @ImageN names: the gallery opens on that picture. */
  OpenedImages: { id: Schema.String, imageRef: Schema.NullOr(Schema.String) },
})

const QueuedImage = Schema.Struct({ uri: Schema.String, name: Schema.String })

export const QueueEvents = UiSchema.TaggedEnum({
  Change: { id: Schema.String, change: QueueChange },
  /** The pictures a queued message carries, the one to open first. */
  OpenImages: { images: Schema.Array(QueuedImage) },
})

/** A queued message's pictures in the order its words name them, `first` leading. */
const imagesOf = (queued: QueuedMessage, first: string | null) => {
  const images = queued.attachments.flatMap(part =>
    part._tag === 'AttachmentRef' && part.mediaType.startsWith('image/')
      ? [{ uri: part.uri, name: part.name ?? part.imageRef ?? part.uri, imageRef: part.imageRef }]
      : [],
  )
  const at =
    first === null
      ? 0
      : Math.max(
          0,
          images.findIndex(image => image.imageRef === first),
        )
  return [...images.slice(at), ...images.slice(0, at)].map(image => ({ uri: image.uri, name: image.name }))
}

/** `@ImageN` the way the composer draws it: an accent name that opens its picture, the rest of the words as typed. */
const imageRefPattern = /(?<![\p{L}\p{N}_@])@Image[1-9]\d*(?![\p{L}\p{N}_])/gu

/** A queued message's words split at each @ImageN it carries a picture for, so the row draws those as the composer does. */
const segmentsOf = (queued: QueuedMessage) => {
  const carried = new Set(queued.attachments.flatMap(part => (part._tag === 'AttachmentRef' && part.imageRef !== undefined ? [part.imageRef] : [])))
  const segments: Array<{ readonly _tag: 'Words'; readonly text: string } | { readonly _tag: 'Image'; readonly imageRef: string }> = []
  let at = 0
  if (carried.size > 0)
    for (const match of queued.text.matchAll(imageRefPattern)) {
      if (!carried.has(match[0])) continue
      segments.push({ _tag: 'Words', text: queued.text.slice(at, match.index) }, { _tag: 'Image', imageRef: match[0] })
      at = match.index + match[0].length
    }
  segments.push({ _tag: 'Words', text: queued.text.slice(at) })
  return segments
}

const QueueModel = Schema.Struct({
  messages: Schema.Array(QueuedMessage),
  error: Schema.String,
  /** The header's fold: the rows hide, the header stays. */
  folded: Schema.Boolean,
  drag: Schema.NullOr(Schema.Struct({ id: Schema.String, over: Schema.Int })),
})

/** The queue as stored, read again whenever the panel raises `version` (it changed it, or a turn started or ended). */
const watchQueue = ([threadId]: readonly [string, string]) =>
  Stream.fromEffect(
    KernelClient.use(client =>
      client.invoke(agentQueueList, { threadId }).pipe(
        Effect.map(found => QueueMessage.Loaded({ messages: found.messages })),
        Effect.catch(error =>
          Effect.succeed(
            unlessNotExposed<typeof QueueMessage.Type>(error, {
              quiet: QueueMessage.Loaded({ messages: [] }),
              failed: said => QueueMessage.Failed({ message: `Could not read the queue: ${said}` }),
            }),
          ),
        ),
      ),
    ),
  )

/**
 * Where a dragged row would land: how many of the other rows have their middle above the pointer, which is the `index`
 * `agent.queue.move` takes (the list without the moving row).
 */
const landing = (list: HTMLElement, id: string, y: number) =>
  Array.from(list.querySelectorAll('[data-queued]')).filter(row => {
    if (row.getAttribute('data-queued') === id) return false
    const box = row.getBoundingClientRect()
    return y > box.top + box.height / 2
  }).length

/**
 * The handles' drag, with pointer events so a mouse, a pen and a finger drag alike: the pointer is captured on the
 * handle, each move that changes the landing reports `Over`, release reports `Drop`, a cancelled touch `Cancel`.
 */
export const DragQueued = Mount.makeStream('DragQueued', { args: {} }, (list: HTMLElement) =>
  Stream.callback<Drag>(queue =>
    Effect.gen(function* () {
      const onDown = (down: PointerEvent) => {
        if (!(down.target instanceof Element)) return
        const grip = down.target.closest('[data-queue-grip]')
        const row = grip?.closest('[data-queued]')
        const id = row?.getAttribute('data-queued') ?? ''
        if (!(grip instanceof HTMLElement) || id === '') return
        down.preventDefault()
        grip.setPointerCapture(down.pointerId)
        let index = landing(list, id, down.clientY)
        Mailbox.offerUnsafe(queue, { _tag: 'Over', id, index })
        const onMove = (move: PointerEvent) => {
          const next = landing(list, id, move.clientY)
          if (next === index) return
          index = next
          Mailbox.offerUnsafe(queue, { _tag: 'Over', id, index })
        }
        const end = (drag: Drag) => () => {
          grip.removeEventListener('pointermove', onMove)
          grip.removeEventListener('pointerup', onUp)
          grip.removeEventListener('pointercancel', onCancel)
          Mailbox.offerUnsafe(queue, drag._tag === 'Drop' ? { _tag: 'Drop', id, index } : drag)
        }
        const onUp = end({ _tag: 'Drop', id, index })
        const onCancel = end({ _tag: 'Cancel' })
        grip.addEventListener('pointermove', onMove)
        grip.addEventListener('pointerup', onUp)
        grip.addEventListener('pointercancel', onCancel)
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => list.addEventListener('pointerdown', onDown)),
        () => Effect.sync(() => list.removeEventListener('pointerdown', onDown)),
      )
      return yield* Effect.never
    }),
  ),
)

/** The list with `id` at `index`, as the store will answer it: the row is drawn there before the read confirms it. */
const moved = (messages: ReadonlyArray<QueuedMessage>, id: string, index: number) => {
  const moving = messages.find(message => message.id === id)
  if (moving === undefined) return messages
  const rest = messages.filter(message => message.id !== id)
  return [...rest.slice(0, index), moving, ...rest.slice(index)]
}

const action = css.class({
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
})

const styles = {
  header: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { color: 'fg' },
  }),
  count: css.class({ color: 'fg', fontWeight: 'medium' }),
  hint: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  fold: css.class({ marginLeft: 'auto' }),
  /** After Stop: one line that says why nothing went out, and the one step that sends it. */
  paused: css.class({ display: 'flex', alignItems: 'center', gap: 1, paddingInline: 1.5, paddingBottom: 0.5, color: 'fg-muted', fontSize: 'sm' }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, paddingBottom: 0.5, listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '36px',
    paddingInline: 1,
    borderRadius: 'md',
    // The drop line: a transparent edge on each side that turns accent where the dragged row would land.
    borderBlockWidth: '2px',
    borderInlineWidth: 0,
    borderStyle: 'solid',
    borderColor: 'transparent',
    color: 'fg',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    '&[data-dragging="true"]': { opacity: 0.5 },
    '&[data-drop="before"]': { borderTopColor: 'accent' },
    '&[data-drop="after"]': { borderBottomColor: 'accent' },
    phone: { minHeight: '44px', gap: 0.5, paddingInline: 0.5 },
  }),
  grip: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '28px',
    color: 'fg-subtle',
    cursor: 'grab',
    touchAction: 'none',
    _active: { cursor: 'grabbing' },
    phone: { width: '32px', height: '44px' },
  }),
  text: css.class({ minWidth: 0, flex: 1 }),
  actions: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.25,
    opacity: 0.6,
    transitionProperty: 'opacity',
    transitionDuration: 'fast',
    _groupHover: { opacity: 1 },
    _focusWithin: { opacity: 1 },
    touch: { opacity: 1 },
  }),
  carries: css.class({ flex: 'none', fontSize: 'xs', color: 'fg-muted', whiteSpace: 'nowrap' }),
  carriesOpen: css.class({ cursor: 'zoom-in', _hover: { color: 'fg', textDecoration: 'underline' } }),
  imageRef: css.class({ color: 'accent', cursor: 'zoom-in', whiteSpace: 'nowrap' }),
  /** A row that did not go out: its state in words, the reason on hover and focus. */
  state: css.class({
    flex: 'none',
    fontSize: 'xs',
    color: 'fg-muted',
    '&[data-state="failed"]': { color: 'danger' },
    '&[data-state="uncertain"]': { color: 'warning' },
  }),
  /** ↑ and ↓ give way on a phone: the handle drags by touch there, and the row keeps its text. */
  arrow: css.class({ phone: { display: 'none' } }),
}

const counted = (count: number, one: string) => (count === 0 ? [] : [`${count} ${one}${count === 1 ? '' : 's'}`])

/**
 * What a queued message carries besides its words, which goes out with it: its pictures, files and annotations (the
 * annotations plugin moves the composer's drafts into the row it queues). `''` for words alone.
 */
const carried = (attachments: QueuedMessage['attachments']): string => {
  const files = attachments.flatMap(part => (part._tag === 'AttachmentRef' ? [part] : []))
  const images = files.filter(file => file.mediaType.startsWith('image/')).length
  return [...counted(images, 'image'), ...counted(files.length - images, 'file'), ...counted(Quotes.of(attachments).length, 'annotation')].join(' · ')
}

/** What a row that is not simply waiting says about itself: sending, not sent (with why) or maybe already sent. */
const stateWords = { sending: 'Sending…', failed: 'Not sent', uncertain: 'Maybe sent' } as const

/** One icon button: the glyph is decoration, the name is the label and the tooltip. */
const iconButton = (
  h: Html.H<typeof QueueMessage.Type>,
  options: {
    readonly part: string
    readonly label: string
    readonly tip: string
    readonly icon: string
    readonly message: typeof QueueMessage.Type
    readonly disabled?: boolean
    readonly className?: string
  },
) =>
  h.button
    .attr('type', 'button')
    .class(classes(action, options.className ?? ''))
    .attr('data-queue-action', options.part)
    .attr('aria-label', options.label)
    .attr('data-tip', options.tip)
    .attr('disabled', options.disabled === true ? '' : undefined)
    .on('click', options.message)
    .children(h.span.class(options.icon).attr('aria-hidden', 'true'))

const dropSide = (model: typeof QueueModel.Type, id: string, index: number): string | null => {
  const drag = model.drag
  if (drag === null || drag.id === id) return null
  const from = model.messages.findIndex(message => message.id === drag.id)
  // The landing counts the rows without the dragged one: row `index` is under the line when the drag comes from above.
  const at = from < index ? index - 1 : index
  if (at !== drag.over) return null
  return from < index ? 'after' : 'before'
}

const QueueDef = Html.component({ name: 'Queue', props: QueueProps, model: QueueModel, message: QueueMessage, events: QueueEvents })

/** The queue part on Effect UI: its read goes through the page's connection, provided by the panel at mount. */
export const Queue = QueueDef.make({
  init: $ => $.set({ messages: [], error: '', folded: false, drag: null }),
  subscriptions: $ => [Subscription.make('queue', [$.props.threadId, $.props.version] as const, watchQueue)],
  update: {
    Loaded: ($, { messages }) => $.evolve({ messages, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Toggled: $ => $.evolve({ folded: !$.model.folded }),
    Pressed: ($, { id, change }) => {
      if (change._tag === 'Move') {
        const index = Math.min(change.index, Math.max(0, $.model.messages.length - 1))
        const from = $.model.messages.findIndex(message => message.id === id)
        if (from === -1 || from === index) return $
        return $.evolve({ messages: moved($.model.messages, id, index), error: '' }).emit(QueueEvents.Change({ id, change: { _tag: 'Move', index } }))
      }
      return $.evolve({ error: '' }).emit(QueueEvents.Change({ id, change }))
    },
    OpenedImages: ($, { id, imageRef }) => {
      const queued = $.model.messages.find(message => message.id === id)
      const images = queued === undefined ? [] : imagesOf(queued, imageRef)
      return images.length === 0 ? $ : $.emit(QueueEvents.OpenImages({ images }))
    },
    Dragged: ($, { drag }) => {
      if (drag._tag === 'Over') return $.evolve({ drag: { id: drag.id, over: drag.index } })
      if (drag._tag === 'Cancel') return $.evolve({ drag: null })
      const from = $.model.messages.findIndex(message => message.id === drag.id)
      if (from === -1 || from === drag.index) return $.evolve({ drag: null })
      return $.evolve({ drag: null, messages: moved($.model.messages, drag.id, drag.index), error: '' }).emit(
        QueueEvents.Change({ id: drag.id, change: { _tag: 'Move', index: drag.index } }),
      )
    },
  },
  view: (h, model) => {
    if (model.messages.length === 0 && model.error === '') return h.div.attr('data-part', 'queue')
    const count = model.messages.length
    const last = count - 1
    const top = model.messages[0]
    // Claude Code puts the queued text back in the input after Esc; here it stays queued, so the card says so (QA 2026-12-12).
    const paused =
      h.props.stopped && !h.props.busy && top !== undefined
        ? h.p
            .class(styles.paused)
            .attr('data-part', 'queue-paused')
            .children(
              h.span.children('Queue paused after Stop'),
              h.button
                .attr('type', 'button')
                .attr('data-queue-action', 'send-paused')
                .class(classes(buttonClasses.ghostSm, phoneTargets))
                .on('click', QueueMessage.Pressed({ id: top.id, change: { _tag: 'RunNext' } }))
                .children('Send now'),
            )
        : null
    /** A queued message's words, each @ImageN it carries drawn as the composer draws it. */
    const wordsOf = (queued: QueuedMessage) =>
      segmentsOf(queued).map(segment =>
        segment._tag === 'Words'
          ? segment.text
          : h.span
              .class(styles.imageRef)
              .attr('data-image-reference', segment.imageRef)
              .on('click', QueueMessage.OpenedImages({ id: queued.id, imageRef: segment.imageRef }))
              .children(segment.imageRef),
      )
    const rows = model.messages.map((queued, index) => {
      const carries = carried(queued.attachments)
      return h.li
        .key(queued.id)
        .class(classes(styles.row, 'group'))
        .attr('data-queued', queued.id)
        .attr('data-dragging', model.drag?.id === queued.id ? 'true' : 'false')
        .attr('data-drop', dropSide(model, queued.id, index) ?? '')
        .attr('tabindex', '0')
        .attr('data-queue-state', queued.state)
        .attr(
          'aria-label',
          `Queued ${index + 1} of ${count}${queued.state === 'queued' ? '' : ` (${stateWords[queued.state]})`}: ${queued.text}${carries === '' ? '' : `, with ${carries}`}`,
        )
        .attr('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
        .on(
          'keydown',
          ({ key, alt, editable }) => {
            if (!alt || editable) return undefined
            if (key === 'ArrowUp' && index > 0) return QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Move', index: index - 1 } })
            if (key === 'ArrowDown' && index < last) return QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Move', index: index + 1 } })
            return undefined
          },
          { preventDefault: true },
        )
        .children(
          h.span
            .class(styles.grip)
            .attr('data-queue-grip', '')
            .attr('data-tip', 'Drag to reorder')
            .attr('aria-hidden', 'true')
            .children(h.span.class(gripGlyph)),
          h.span
            .class(classes(styles.text, stackText))
            .attrs(stackReadable(queued.text))
            .children(...wordsOf(queued)),
          carries !== '' &&
            (imagesOf(queued, null).length === 0
              ? h.span.class(styles.carries).attr('data-queue-carries', '').attr('aria-hidden', 'true').children(carries)
              : h.button
                  .attr('type', 'button')
                  .class(classes(styles.carries, styles.carriesOpen))
                  .attr('data-queue-carries', '')
                  .attr('aria-label', `Open the pictures of: ${queued.text}`)
                  .on('click', QueueMessage.OpenedImages({ id: queued.id, imageRef: null }))
                  .children(carries)),
          queued.state !== 'queued' &&
            h.span
              .class(styles.state)
              .attr('data-state', queued.state)
              .attr('data-tip', queued.error ?? undefined)
              .children(stateWords[queued.state]),
          h.span.class(classes(styles.actions, phoneTargets)).children(
            queued.state === 'failed' &&
              iconButton(h, {
                part: 'retry',
                label: `Retry: ${queued.text}`,
                tip: 'Retry',
                icon: iconMasks.refresh,
                message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Retry' } }),
              }),
            queued.state === 'uncertain' &&
              iconButton(h, {
                part: 'send-again',
                label: `Send again: ${queued.text}`,
                tip: 'Send again (asks first: it may already be in the thread)',
                icon: iconMasks.refresh,
                message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'SendAgain' } }),
              }),
            iconButton(h, {
              part: 'up',
              label: `Move up: ${queued.text}`,
              tip: 'Move up',
              icon: stackIcons.chevronUp,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Move', index: index - 1 < 0 ? 0 : index - 1 } }),
              disabled: index === 0,
              className: styles.arrow,
            }),
            iconButton(h, {
              part: 'down',
              label: `Move down: ${queued.text}`,
              tip: 'Move down',
              icon: iconMasks.chevronDown,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Move', index: index + 1 } }),
              disabled: index === last,
              className: styles.arrow,
            }),
            iconButton(h, {
              part: 'edit',
              label: `Edit in the composer: ${queued.text}`,
              tip: 'Edit in the composer',
              icon: iconMasks.pencil,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Edit' } }),
            }),
            iconButton(h, {
              part: 'send-now',
              label: `Steer the running turn with: ${queued.text}`,
              tip: 'Send now: steer the running turn',
              icon: stackIcons.forward,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'SendNow' } }),
              disabled: !h.props.busy,
            }),
            iconButton(h, {
              part: 'remove',
              label: `Delete: ${queued.text}`,
              tip: 'Delete',
              icon: stackIcons.trash,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'Remove' } }),
            }),
            iconButton(h, {
              part: 'run-next',
              label: `Run next: ${queued.text}`,
              tip: h.props.busy ? 'Run next' : 'Send',
              icon: stackIcons.paperPlane,
              message: QueueMessage.Pressed({ id: queued.id, change: { _tag: 'RunNext' } }),
              disabled: h.props.busy && index === 0,
            }),
          ),
        )
    })
    return h.div
      .class(stackCard)
      .attr('data-part', 'queue')
      .attr('data-version', h.props.version)
      .attr('aria-label', 'Queued messages')
      .children(
        h.button
          .attr('type', 'button')
          .class(classes(styles.header, phoneTargets))
          .attr('data-part', 'queue-header')
          .attr('aria-expanded', model.folded ? 'false' : 'true')
          .on('click', QueueMessage.Toggled())
          .children(
            h.span.class(iconMasks.queue).attr('aria-hidden', 'true'),
            h.span.class(styles.count).children(`${count} queued`),
            h.span.class(styles.hint).children('top runs first'),
            h.span.class(classes(styles.fold, model.folded ? iconMasks.chevronDown : stackIcons.chevronUp)).attr('aria-hidden', 'true'),
            h.span.class(srOnly).children(model.folded ? 'Show the queue' : 'Fold the queue'),
          ),
        paused,
        !model.folded &&
          h.ul
            .class(styles.list)
            .attr('data-part', 'queue-list')
            .onMount(DragQueued({}).pipe(Mount.map(drag => QueueMessage.Dragged({ drag }))))
            .children(...rows),
        model.error !== '' && h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})
