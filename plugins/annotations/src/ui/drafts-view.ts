import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Annotation, AnnotationEvent, annotationsRemove, annotationsReveal, annotationsUpdate, annotationsWatch } from '../contracts.ts'
import { annotationIcons } from './icons.ts'

/**
 * The thread's draft annotations as a list (DSH's annotations popover, r10-img4): numbered, the passage (pressing it
 * shows it in the thread), the comment, Edit and Delete. Two islands draw it: the composer's chip (`ui/chip.ts`, the list
 * opens above the chip) and the Annotations panel beside the thread (`ui/panel.ts`). Both follow `annotations.watch`, so
 * a draft written anywhere (the timeline's Annotate, a command, another tab) shows at once.
 */

export const DraftsMessage = UiSchema.TaggedEnum({
  /** The watch of the island's thread answered: the thread it is for rides along, so a write names it. */
  Watched: { threadId: Schema.String, event: AnnotationEvent },
  WatchFailed: { message: Schema.String },
  Toggled: {},
  Closed: {},
  Revealed: { id: Schema.String },
  Edited: { id: Schema.String },
  Typed: { value: Schema.String },
  Saved: {},
  Cancelled: {},
  Removed: { id: Schema.String },
  ClearedAll: {},
  Answered: {},
  Failed: { message: Schema.String },
})
export type DraftsMessage = typeof DraftsMessage.Type

const Action = Schema.Literals(['update', 'remove', 'clear', 'reveal'])

/** One write of the list through the page's connection: its answer comes back through the watch, so success says nothing. */
export class CallDrafts extends Command.Service<CallDrafts>()('annotations/CallDrafts', {
  args: { threadId: Schema.String, action: Action, id: Schema.String, comment: Schema.String },
  success: DraftsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const call = (input: {
        readonly threadId: string
        readonly action: typeof Action.Type
        readonly id: string
        readonly comment: string
      }): Effect.Effect<void, string> => {
        const threadId = input.threadId
        switch (input.action) {
          case 'update':
            return client.invoke(annotationsUpdate, { threadId, id: input.id, comment: input.comment }).pipe(Effect.asVoid, Effect.mapError(describeError))
          case 'remove':
            return client.invoke(annotationsRemove, { threadId, id: input.id, confirm: true }).pipe(Effect.asVoid, Effect.mapError(describeError))
          case 'clear':
            return client.invoke(annotationsRemove, { threadId, confirm: true }).pipe(Effect.asVoid, Effect.mapError(describeError))
          case 'reveal':
            return client.invoke(annotationsReveal, { threadId, id: input.id }).pipe(Effect.asVoid, Effect.mapError(describeError))
        }
      }
      return input =>
        call(input).pipe(
          Effect.match({
            onSuccess: () => DraftsMessage.Answered(),
            onFailure: error => DraftsMessage.Failed({ message: `${error}. Try again.` }),
          }),
        )
    }),
  )
}

/** The drafts of the island's thread, then every change: nothing to watch on a thread not created yet. */
const watched = Stream.unwrap(
  Effect.gen(function* () {
    const client = yield* KernelClient
    const threadId = (yield* IslandParams)['threadId'] ?? ''
    if (threadId === '') return Stream.make(DraftsMessage.Watched({ threadId, event: { _tag: 'Drafts', annotations: [] } }))
    return client.stream(annotationsWatch, { threadId }).pipe(Stream.map(event => DraftsMessage.Watched({ threadId, event })))
  }),
).pipe(Stream.catchCause(cause => Stream.make(DraftsMessage.WatchFailed({ message: `The annotations could not be read (${String(cause)}).` }))))

/** A press or a key outside the open list closes it, as a menu does. */
export const Dismiss = Mount.makeStream('AnnotationsDismiss', { args: {} }, (element: Element) =>
  Stream.callback<typeof DraftsMessage.Type>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onPointer = (event: PointerEvent) => {
          if (event.target instanceof Node && !element.contains(event.target)) Queue.offerUnsafe(queue, DraftsMessage.Closed())
        }
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, DraftsMessage.Closed())
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

const DraftsModel = Schema.Struct({
  threadId: Schema.String,
  /** `null` until the first answer of the watch: unknown, never "no annotations". */
  annotations: Schema.NullOr(Schema.Array(Annotation)),
  open: Schema.Boolean,
  /** The draft whose comment is being edited, and the comment as typed. */
  editing: Schema.NullOr(Schema.Struct({ id: Schema.String, comment: Schema.String })),
  error: Schema.String,
})
type DraftsModel = typeof DraftsModel.Type

const styles = {
  wrap: css.class({ position: 'relative', display: 'inline-flex', flex: 'none', alignItems: 'center', paddingTop: 1.5 }),
  // DSH's attachment chip: a hairline pill with its icon and words, the × at its end. One height everywhere: a phone
  // must not turn it into a card (owner's Opus seat, r2).
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    height: '28px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    color: 'fg',
  }),
  open: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '100%',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  clear: css.class({
    position: 'relative',
    display: 'grid',
    placeItems: 'center',
    width: '24px',
    height: '100%',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'lg',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    // The 44 px tap area lives on an invisible box centred on the glyph, so the chip's look never grows for a finger.
    '&::after': { content: '""', position: 'absolute', left: '50%', top: '50%', width: '44px', height: '44px', transform: 'translate(-50%, -50%)' },
  }),
  // Above the chip, over the timeline: the composer sits at the pane's foot.
  popover: css.class({
    position: 'absolute',
    zIndex: '20',
    left: 0,
    bottom: 'calc(100% + 8px)',
    boxSizing: 'border-box',
    // The chip sits one card inset from the pane's edge: the list keeps the same inset on the right.
    width: 'min(560px, calc(100vw - 56px))',
    maxHeight: 'min(60vh, 520px)',
    overflowY: 'auto',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    animation: 'enter 160ms cubic-bezier(0.23, 1, 0.32, 1)',
  }),
  rows: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    columnGap: 1.25,
    rowGap: 0.75,
    alignItems: 'start',
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
  }),
  number: css.class({ paddingTop: 0.5, fontFamily: 'mono', fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }),
  label: css.class({ margin: 0, fontSize: 'xs', color: 'fg-subtle' }),
  // The passage is a link back into the thread: underlined in the accent, as its mark is.
  quote: css.class({
    display: 'block',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    lineHeight: 'tight',
    textAlign: 'left',
    textDecorationLine: 'underline',
    textDecorationColor: 'accent',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
    overflowWrap: 'anywhere',
    cursor: 'pointer',
    _hover: { textDecorationThickness: '2px' },
  }),
  comment: css.class({ margin: 0, fontSize: 'sm', color: 'fg', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  noComment: css.class({ margin: 0, fontSize: 'sm', color: 'fg-subtle' }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 0.25 }),
  editor: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '64px',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    resize: 'vertical',
    _focus: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
  }),
  editorActions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1 }),
  error: css.class({ margin: 0, marginTop: 1, fontSize: 'sm', color: 'danger-ink' }),
}

/** Focuses the field it is mounted on: the comment being edited takes the keys at once. */
export const FocusField = Mount.make('AnnotationsFocusField', { args: {} }, (element: Element) =>
  Effect.sync(() => {
    if (element instanceof HTMLTextAreaElement) {
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
    }
    return Component.noop
  }),
)

const listView = (h: Html.H<DraftsMessage>, model: DraftsModel, annotations: ReadonlyArray<Annotation>) =>
  h.ol
    .class(styles.rows)
    .attr('data-annotations', 'list')
    .attr('aria-label', 'Annotations')
    .children(
      ...annotations.map(annotation => {
        const editing = model.editing !== null && model.editing.id === annotation.id ? model.editing : null
        return h.li
          .key(annotation.id)
          .class(styles.row)
          .attr('data-annotation', String(annotation.index))
          .children(
            h.span.class(styles.number).children(`${String(annotation.index)}.`),
            h.div.class(styles.body).children(
              h.p.class(styles.label).children('Selected text'),
              h.button
                .attr('type', 'button')
                .class(styles.quote)
                .attr('data-annotation-quote', String(annotation.index))
                .attr('aria-label', `Show annotation ${String(annotation.index)} in the thread: ${annotation.text}`)
                .on('click', DraftsMessage.Revealed({ id: annotation.id }))
                .children(annotation.text),
              h.p.class(styles.label).children('Your comment'),
              editing === null
                ? annotation.comment === ''
                  ? h.p.class(styles.noComment).children('No comment')
                  : h.p.class(styles.comment).attr('data-annotation-comment', '').children(annotation.comment)
                : h.div.class(styles.body).children(
                    h.textarea
                      .class(styles.editor)
                      .attr('aria-label', `Comment on annotation ${String(annotation.index)}`)
                      .attr('data-annotation-editor', '')
                      .attr('placeholder', 'Add a comment, Enter to save')
                      .value(editing.comment)
                      .onMount(FocusField({}))
                      .on('input', ({ value }) => DraftsMessage.Typed({ value }))
                      .on(
                        'keydown',
                        ({ key, shift, composing }) => {
                          if (composing) return undefined
                          if (key === 'Enter' && !shift) return DraftsMessage.Saved()
                          if (key === 'Escape') return DraftsMessage.Cancelled()
                          return undefined
                        },
                        { preventDefault: true },
                      ),
                    h.div
                      .class(styles.editorActions)
                      .children(
                        h.button.attr('type', 'button').class(buttonClasses.ghostSm).on('click', DraftsMessage.Cancelled()).children('Cancel'),
                        h.button.attr('type', 'button').class(buttonClasses.primarySm).on('click', DraftsMessage.Saved()).children('Save'),
                      ),
                  ),
            ),
            h.div.class(styles.actions).children(
              h.button
                .attr('type', 'button')
                .class(buttonClasses.iconSm)
                .attr('aria-label', `Edit annotation ${String(annotation.index)}`)
                .attr('data-tip', 'Edit')
                .on('click', DraftsMessage.Edited({ id: annotation.id }))
                .children(h.span.class(annotationIcons.pencil).attr('aria-hidden', 'true')),
              h.button
                .attr('type', 'button')
                .class(buttonClasses.iconSm)
                .attr('aria-label', `Delete annotation ${String(annotation.index)}`)
                .attr('data-tip', 'Delete')
                .on('click', DraftsMessage.Removed({ id: annotation.id }))
                .children(h.span.class(annotationIcons.trash).attr('aria-hidden', 'true')),
            ),
          )
      }),
    )

const count = (annotations: ReadonlyArray<Annotation>) => (annotations.length === 1 ? '1 annotation' : `${String(annotations.length)} annotations`)

const chipView = (h: Html.H<DraftsMessage>, model: DraftsModel) => {
  const annotations = model.annotations ?? []
  // No drafts, no chip: the attachment row keeps no empty box.
  if (annotations.length === 0) return h.span.attr('data-annotations', 'none').attr('hidden', '')
  const wrap = h.div.class(styles.wrap).attr('data-annotations', 'chip')
  // Only an open list listens to the page: a closed chip costs no listener.
  return (model.open ? wrap.onMount(Dismiss({})) : wrap).children(
    h.span.class(styles.chip).children(
      h.button
        .attr('type', 'button')
        .class(styles.open)
        .attr('data-annotations', 'open')
        .attr('aria-expanded', model.open ? 'true' : 'false')
        .attr('aria-haspopup', 'true')
        .on('click', DraftsMessage.Toggled())
        .children(h.span.class(annotationIcons.annotate).attr('aria-hidden', 'true'), count(annotations)),
      h.button
        .attr('type', 'button')
        .class(styles.clear)
        .attr('data-annotations', 'clear')
        .attr('aria-label', `Delete the ${count(annotations)}`)
        .attr('data-tip', 'Delete all')
        .on('click', DraftsMessage.ClearedAll())
        .children('×'),
    ),
    model.open &&
      h.div
        .class(styles.popover)
        .attr('data-annotations', 'popover')
        .attr('role', 'dialog')
        .attr('aria-label', 'Annotations')
        .children(listView(h, model, annotations), model.error !== '' && h.p.attr('role', 'alert').class(styles.error).children(model.error)),
  )
}

const panelView = (h: Html.H<DraftsMessage>, model: DraftsModel) => {
  const annotations = model.annotations
  const body = () => {
    if (annotations === null)
      return model.error === '' ? PanelParts.loading(h, { label: 'Reading the annotations' }) : PanelParts.error(h, { message: model.error })
    if (annotations.length === 0)
      return PanelParts.empty(h, {
        icon: annotationIcons.annotateEmpty,
        title: 'No annotations',
        text: 'Select text in the thread and press Annotate: the passage and your comment ride with your next message.',
      })
    return listView(h, model, annotations)
  }
  return h.section
    .class(panelClasses.pageLane)
    .attr('data-panel-page', '')
    .attr('data-annotations', 'panel')
    .children(
      PanelParts.header(h, {
        title: 'Annotations',
        count: annotations?.length,
        subtitle: 'They ride with your next message to this thread.',
        actions:
          annotations === null || annotations.length === 0
            ? []
            : [
                h.button
                  .attr('type', 'button')
                  .class(buttonClasses.dangerGhost)
                  .attr('data-annotations', 'clear')
                  .on('click', DraftsMessage.ClearedAll())
                  .children('Delete all'),
              ],
      }),
      body(),
      annotations !== null && model.error !== '' && PanelParts.error(h, { message: model.error }),
    )
}

/** The list's own state machine, the same for the chip and the panel: only their frames differ. */
export const makeDraftsView = (options: { readonly name: string; readonly frame: 'chip' | 'panel' }) =>
  Html.component({ name: options.name, model: DraftsModel, message: DraftsMessage, events: IslandEvents }).make({
    init: $ => $.set({ threadId: '', annotations: null, open: false, editing: null, error: '' }),
    subscriptions: () => [Subscription.make('drafts', watched)],
    update: {
      Watched: ($, { threadId, event }) => {
        if (event._tag === 'Reveal') return $.evolve({ threadId })
        const annotations = event.annotations
        const editing = $.model.editing !== null && annotations.some(annotation => annotation.id === $.model.editing?.id) ? $.model.editing : null
        const next = $.evolve({ threadId, annotations, editing, open: $.model.open && annotations.length > 0 })
        // The chip is the composer's attachment: the drafts alone are a message, so Send works on an empty draft.
        return options.frame === 'chip' ? next.emit(IslandEvents.SendableChanged({ count: annotations.length })) : next
      },
      WatchFailed: ($, { message }) => $.evolve({ error: message }),
      Toggled: $ => $.evolve({ open: !$.model.open, editing: null }),
      Closed: $ => $.evolve({ open: false, editing: null }),
      Revealed: ($, { id }) => $.run(CallDrafts.make({ threadId: $.model.threadId, action: 'reveal', id, comment: '' })),
      Edited: ($, { id }) => {
        const annotation = ($.model.annotations ?? []).find(each => each.id === id)
        return annotation === undefined ? $.evolve({}) : $.evolve({ editing: { id, comment: annotation.comment } })
      },
      Typed: ($, { value }) => ($.model.editing === null ? $.evolve({}) : $.evolve({ editing: { ...$.model.editing, comment: value } })),
      Saved: $ => {
        const editing = $.model.editing
        return editing === null
          ? $.evolve({})
          : $.evolve({ editing: null }).run(CallDrafts.make({ threadId: $.model.threadId, action: 'update', id: editing.id, comment: editing.comment.trim() }))
      },
      Cancelled: $ => $.evolve({ editing: null }),
      Removed: ($, { id }) => $.run(CallDrafts.make({ threadId: $.model.threadId, action: 'remove', id, comment: '' })),
      ClearedAll: $ => $.evolve({ open: false, editing: null }).run(CallDrafts.make({ threadId: $.model.threadId, action: 'clear', id: '', comment: '' })),
      Answered: $ => $.evolve({ error: '' }),
      Failed: ($, { message }) => $.evolve({ error: message }),
    },
    view: (h, model) => (options.frame === 'chip' ? chipView(h, model) : panelView(h, model)),
  })
