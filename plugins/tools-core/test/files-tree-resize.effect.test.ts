// @vitest-environment happy-dom
import { Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, type KernelShape, withInvocation } from '@notrecode/kernel'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Schema, Stream } from 'effect'
import { Files } from '../src/ui/files.ts'
import { alice, workspace } from './harness.ts'

/**
 * The Files panel's tree column is resizable (owner screenshot 2026-12-12): the page's one width handle
 * (`@notrecode/web-plugin/column-handle`) sits on the column's edge as a `separator` with `aria-valuenow`, the arrow keys
 * step it, and each panel instance writes its own width (`p.tools-core.<panel>.tree`), so two Files panels resize apart
 * (plugin rule 7). Two panels on one page, a real kernel over a scratch workspace, real key presses.
 */

/** The tree column's class width, and one arrow press. */
const defaultTreeWidth = 260
const step = 32

const connection = (kernel: KernelShape) =>
  KernelClient.of({
    participant: alice.participant,
    invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(alice)),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation(alice)),
    stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** A Files panel as the layout provides it: its params (the thread whose workspace it shows) and its own panel id. */
const panelIn = (instance: string, thread: string) =>
  Files.pipe(
    Component.provide([
      Layer.succeed(IslandParams, IslandParams.of({ threadId: thread })),
      Layer.succeed(IslandInstance, IslandInstance.of({ id: instance, live: () => true })),
    ]),
  )

const HostMessage = UiSchema.TaggedEnum({ Emitted: {} })

/** Two Files panels on one page, each its own dock instance (the layout keys them p8 and p9). */
const twoFilesPanels = (thread: string) => {
  const left = panelIn('p8', thread)
  const right = panelIn('p9', thread)
  return Html.component({ name: 'TwoFilesPanels', model: Schema.Null, message: HostMessage }).make({
    init: () => null,
    update: { Emitted: $ => $ },
    view: h =>
      h.div.children(
        h.section.attr('data-panel', 'p8').children(left(h, { key: 'p8', props: {}, onEmit: () => HostMessage.Emitted() })),
        h.section.attr('data-panel', 'p9').children(right(h, { key: 'p9', props: {}, onEmit: () => HostMessage.Emitted() })),
      ),
  })
}

/** One panel's tree column, and the handle on its edge. */
const inPanel = (element: Element, instance: string, selector: string) => {
  const found = element.querySelector(`[data-panel="${instance}"] ${selector}`)
  assert.instanceOf(found, HTMLElement)
  return found
}

const handleOf = (element: Element, instance: string) => inPanel(element, instance, '[data-part="column-handle"]')
const columnOf = (element: Element, instance: string) => inPanel(element, instance, '[data-files-tree-column]')
const widthOf = (element: Element, instance: string) => Number(handleOf(element, instance).getAttribute('aria-valuenow'))

/** Resolves once `predicate` holds: the panels' Commands answer on their own fibers. */
const settled = (element: Element, predicate: () => boolean) =>
  Effect.callback<void>(resume => {
    if (predicate()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!predicate()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

const press = (element: Element, instance: string, key: string, shift = false) =>
  handleOf(element, instance).dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }))

const address = () => new URLSearchParams(window.location.search)

/** Resolves once the address bar carries `value` under `name`: the panel's `save` writes it on its own Command fiber. */
const addressed = (name: string, value: string | null, left = 1000): Effect.Effect<void> =>
  address().get(name) === value || left === 0 ? Effect.void : Effect.flatMap(Effect.yieldNow, () => addressed(name, value, left - 1))

describe('the Files panel’s tree column', () => {
  it.live('is the shared width handle, and two panels keep their own width', () =>
    Effect.gen(function* () {
      window.history.replaceState(null, '', '/')
      const { kernel } = yield* workspace({ files: { 'src/index.ts': 'export const one = 1\n' } })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(twoFilesPanels('t1'), {}, element, { head: false }).pipe(Effect.provideService(KernelClient, connection(kernel)))
      const listed = (instance: string) => element.querySelector(`[data-panel="${instance}"] [data-files-folder="src"]`) !== null
      yield* settled(element, () => listed('p8') && listed('p9'))

      // The column's edge is the page's one separator, with its width as the value and the bounds a drag stays inside.
      const handle = handleOf(element, 'p8')
      assert.strictEqual(handle.getAttribute('role'), 'separator')
      assert.strictEqual(handle.getAttribute('aria-orientation'), 'vertical')
      assert.strictEqual(handle.getAttribute('tabindex'), '0')
      assert.strictEqual(handle.getAttribute('aria-valuemin'), '180')
      assert.strictEqual(handle.getAttribute('aria-valuemax'), '560')
      assert.strictEqual(widthOf(element, 'p8'), defaultTreeWidth)
      assert.strictEqual(widthOf(element, 'p9'), defaultTreeWidth)
      assert.strictEqual(columnOf(element, 'p8').style.width, '', 'the class width holds until someone resizes it')

      // Arrow → widens a tree anchored on its start edge, and writes the width under this panel's own address parameter.
      press(element, 'p8', 'ArrowRight')
      yield* settled(element, () => widthOf(element, 'p8') === defaultTreeWidth + step)
      assert.strictEqual(columnOf(element, 'p8').style.width, `${defaultTreeWidth + step}px`)
      yield* addressed('p.tools-core.p8.tree', String(defaultTreeWidth + step))
      assert.strictEqual(address().get('p.tools-core.p8.tree'), String(defaultTreeWidth + step))
      // The panel beside it kept its own width, and wrote nothing.
      assert.strictEqual(widthOf(element, 'p9'), defaultTreeWidth, 'the other panel stayed where it was')
      assert.strictEqual(columnOf(element, 'p9').style.width, '')
      assert.strictEqual(address().get('p.tools-core.p9.tree'), null)

      // Shift steps further, ← narrows, and Home goes back to the class width (which drops the parameter).
      press(element, 'p8', 'ArrowRight', true)
      yield* settled(element, () => widthOf(element, 'p8') === defaultTreeWidth + step + 64)
      press(element, 'p8', 'ArrowLeft')
      yield* settled(element, () => widthOf(element, 'p8') === defaultTreeWidth + 64)
      handleOf(element, 'p8').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
      yield* settled(element, () => widthOf(element, 'p8') === defaultTreeWidth)
      assert.strictEqual(columnOf(element, 'p8').style.width, '', 'a reset goes back to the column’s own width')
      yield* addressed('p.tools-core.p8.tree', null)
      assert.strictEqual(address().get('p.tools-core.p8.tree'), null)
    }).pipe(Effect.scoped),
  )
})
