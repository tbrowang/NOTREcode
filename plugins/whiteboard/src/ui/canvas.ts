import { Excalidraw, loadFromBlob, serializeAsJSON } from '@excalidraw/excalidraw'
import editorStyles from '@excalidraw/excalidraw/index.css?inline'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { Duration, Effect, Option, Queue, Schema, Stream } from 'effect'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Scene, whiteboardRead, whiteboardUpdate } from '../contracts.ts'

/**
 * The Excalidraw editor bound to one board: its own chunk with React, loaded the first time a board opens, so the page
 * and the boards list never carry it. Ported from `@dshfiles/whiteboard` `src/editor/entry.tsx` and the autosave of
 * `src/board-sync-machine.ts` (MIT): a drawing edit saves 800 ms after the last change, at the revision this canvas
 * read; selection, scroll and zoom are not edits, and leaving the board saves what is still pending.
 */

export type CanvasEvent =
  | { readonly _tag: 'Loaded'; readonly title: string; readonly revision: number }
  | { readonly _tag: 'Saving' }
  | { readonly _tag: 'Saved'; readonly revision: number }
  | { readonly _tag: 'Conflict'; readonly revision: number }
  | { readonly _tag: 'Failed'; readonly message: string }

const saveDelay = Duration.millis(800)

/** Excalidraw's own serializer is the boundary: its JSON decodes into the stored shape once, here. */
const decodeSerialized = Schema.decodeUnknownOption(Schema.fromJsonString(Scene))

/** What counts as an edit: element versions, the images used and the background, never selection or scroll. */
const signatureOf = (scene: Scene) =>
  [
    scene.elements.map(element => `${String(element['id'])}:${String(element['version'])}:${String(element['isDeleted'])}`).join(','),
    Object.keys(scene.files).toSorted().join(','),
    scene.appState.viewBackgroundColor ?? '',
  ].join('|')

/** What `loadFromBlob` resolves to: Excalidraw's restored scene, handed back to the editor untouched. */
interface RestoredScene {
  readonly elements: ReadonlyArray<Serialized[0][number]>
  readonly appState: Serialized[1]
  readonly files: Serialized[2]
}

/** The editor's own element, state and file types, as its serializer takes them. */
type Serialized = Parameters<typeof serializeAsJSON>

/** The one editor call this canvas makes. */
interface EditorApi {
  readonly setViewport: (options: {
    readonly target: Serialized[0]
    readonly fit: 'contain'
    readonly offsets: { readonly ui: true }
    readonly animation: false
  }) => void
}

/**
 * The page's bare form controls (`packages/design/src/preset.ts`) draw their own box, tick and dot, and Excalidraw lays
 * an invisible native input over the switch or choice it draws itself: without this reset the export dialog showed both.
 * It precedes the editor's sheet and weighs what its lightest input rule does, so every rule of Excalidraw's still wins.
 * The dialogs are drawn on `body`, outside the canvas, under a container that carries the `excalidraw` class too.
 */
const pageControlsReset = ['', '::before']
  .map(part => `.excalidraw :is(input:not([class]), textarea:not([class]), input[type="checkbox"], input[type="radio"])${part} { all: revert }`)
  .join('\n')

const themeOf = (): 'light' | 'dark' => (globalThis.document?.documentElement.getAttribute('data-scheme') === 'dark' ? 'dark' : 'light')

export const bindCanvas = Effect.fnUntraced(function* (input: {
  readonly client: KernelClient['Service']
  readonly boardId: string
  readonly element: Element
  readonly emit: (event: CanvasEvent) => void
}) {
  const board = yield* input.client.invoke(whiteboardRead, { boardId: input.boardId })
  let revision = board.board.revision
  let signature = signatureOf(board.scene)
  /** The newest edit not saved yet; a save takes it, so an edit made while saving waits for the next one. */
  let pending = Option.none<Scene>()
  input.emit({ _tag: 'Loaded', title: board.board.title, revision })

  const save = Effect.suspend(() => {
    if (Option.isNone(pending)) return Effect.void
    const scene = pending.value
    pending = Option.none()
    input.emit({ _tag: 'Saving' })
    return input.client.invoke(whiteboardUpdate, { boardId: input.boardId, expectedRevision: revision, ...scene }).pipe(
      Effect.match({
        onSuccess: summary => {
          revision = summary.revision
          input.emit({ _tag: 'Saved', revision })
        },
        onFailure: error =>
          error._tag === 'StaleBoardRevision'
            ? input.emit({ _tag: 'Conflict', revision: error.currentRevision })
            : input.emit({ _tag: 'Failed', message: `${describeError(error)}; your drawing is kept here and saves with the next edit` }),
      }),
    )
  })

  let editor: EditorApi | undefined
  let fitted = false
  const edits = yield* Queue.unbounded<void>()
  yield* Stream.fromQueue(edits).pipe(
    Stream.debounce(saveDelay),
    Stream.runForEach(() => save),
    Effect.forkScoped,
  )

  // The page keeps one atomic stylesheet (`cssCodeSplit: false`, `test/styles.test.ts`), so the editor's own CSS rides in
  // this lazy chunk as text and is a style element only while a board is open, never a second stylesheet of the page's.
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const style = document.createElement('style')
      style.dataset['whiteboardEditor'] = ''
      style.textContent = `${pageControlsReset}\n${editorStyles}`
      document.head.append(style)
      return style
    }),
    style => Effect.sync(() => style.remove()),
  )
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const root = createRoot(input.element)
      root.render(
        createElement(Excalidraw, {
          // The stored scene goes through Excalidraw's own `restore()`, which fills any field an agent's JSON left out.
          initialData: loadFromBlob(
            new Blob([JSON.stringify({ type: 'excalidraw', version: 2, source: 'notrecode', ...board.scene })], { type: 'application/json' }),
            null,
            null,
          ).then((restored: RestoredScene) => ({ elements: restored.elements, appState: restored.appState, files: restored.files, scrollToContent: true })),
          // The file name an export starts from.
          name: board.board.title,
          theme: themeOf(),
          onExcalidrawAPI: (api: EditorApi | null) => {
            editor = api ?? undefined
          },
          onChange: (elements: Serialized[0], appState: Serialized[1], files: Serialized[2]) => {
            // The first change is the restored scene arriving: fit the whole drawing, a phone's 390 px included, clear of the toolbars.
            if (!fitted && editor !== undefined && elements.length > 0) {
              fitted = true
              editor.setViewport({ target: elements, fit: 'contain', offsets: { ui: true }, animation: false })
            }
            const scene = decodeSerialized(serializeAsJSON(elements, appState, files, 'local'))
            if (Option.isNone(scene)) return
            const next = signatureOf(scene.value)
            if (next === signature) return
            signature = next
            pending = scene
            Queue.offerUnsafe(edits, undefined)
          },
        }),
      )
      return root
    }),
    root =>
      Effect.andThen(
        save,
        Effect.sync(() => root.unmount()),
      ),
  )
})
