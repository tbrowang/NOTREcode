// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import type { Body } from '@notrecode/docklayout/ui/body'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { StatusItems } from '../src/web/shell/status-items.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootShell, commandMessages, shellRegistry, until } from './fixtures/shell-root.ts'

/**
 * The status bar's items as declared data a person arranges (owner round 35, r35-img7): every item a plugin puts in
 * `statusbar.items` is drawn in its own draggable box, in the order `web.regions` says; a drop moves one before another
 * (`page.status.move`), the items menu takes one off or adds it back (`page.status.hide`), and an item offered hidden
 * (`hiddenByDefault`, a host reading that costs machine time) stays off the bar until a person adds it.
 */

const DemoMessage = UiSchema.TaggedEnum({ Drew: {} })

const demoBody = (text: string): Body<ShellBodyRequirements> => ({
  component: Html.component({ name: 'Demo', model: Schema.Null, message: DemoMessage, events: IslandEvents }).make({
    init: () => null,
    update: { Drew: $ => $ },
    view: h => h.span.attr('data-demo', '').children(text),
  }),
  events: IslandEvents,
})

const drawn = (root: Element) =>
  [...root.querySelectorAll('[data-ui-region="statusbar.items"] > [data-ui-item]')].map(item => item.getAttribute('data-ui-item'))

const booted = () =>
  Effect.gen(function* () {
    const registry = shellRegistry()
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'demo.alpha', title: 'Alpha', body: () => Promise.resolve(demoBody('Alpha')) })
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'demo.beta', title: 'Beta', body: () => Promise.resolve(demoBody('Beta')) })
    registry.registerSlotItem({
      slot: 'statusbar.items',
      id: 'demo.cpu',
      title: 'CPU',
      hiddenByDefault: true,
      body: () => Promise.resolve(demoBody('CPU 12%')),
    })
    const page = yield* bootShell({ registry })
    yield* appeared(page.element, '[data-ui-item="demo.beta"] [data-demo]', 'Beta')
    return page
  })

describe("the status bar's items", () => {
  it.effect('draws each item in a draggable box, and leaves an item offered hidden off the bar', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      assert.deepStrictEqual(drawn(page.element), ['demo.alpha', 'demo.beta'])
      const box = page.element.querySelector('[data-ui-region="statusbar.items"] > [data-ui-item="demo.alpha"]')
      assert.strictEqual(box?.getAttribute('draggable'), 'true', 'an item drags')
      assert.isNotNull(page.element.querySelector('#status-items-menu'), "the bar ends with its items menu's button")
    }).pipe(Effect.scoped),
  )

  it.effect('moves an item before another, and writes the whole drawn order to web.regions', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      for (const message of commandMessages('status.move', page.model(), { item: 'demo.beta', before: 'demo.alpha' })) page.root.send(message)
      yield* until(page.element, () => drawn(page.element)[0] === 'demo.beta')
      assert.deepStrictEqual(drawn(page.element), ['demo.beta', 'demo.alpha'])
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.order, ['demo.beta', 'demo.alpha'])
      // To the end.
      for (const message of commandMessages('status.move', page.model(), { item: 'demo.beta' })) page.root.send(message)
      yield* until(page.element, () => drawn(page.element)[0] === 'demo.alpha')
    }).pipe(Effect.scoped),
  )

  it.effect('adds the item offered hidden and takes another off, from the items menu', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      for (const message of commandMessages('status.menu', page.model(), { open: true })) page.root.send(message)
      yield* appeared(page.element, '[data-status-menu-item="demo.cpu"]', 'CPU')
      const cpu = page.element.querySelector('[data-status-menu-item="demo.cpu"]')
      assert.strictEqual(cpu?.getAttribute('aria-checked'), 'false')
      assert.strictEqual(page.element.querySelector('[data-status-menu-item="demo.alpha"]')?.getAttribute('aria-checked'), 'true')
      for (const message of commandMessages('status.hide', page.model(), { item: 'demo.cpu', hidden: false })) page.root.send(message)
      yield* appeared(page.element, '[data-ui-item="demo.cpu"] [data-demo]', 'CPU 12%')
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.shown, ['demo.cpu'])
      for (const message of commandMessages('status.hide', page.model(), { item: 'demo.alpha', hidden: true })) page.root.send(message)
      yield* until(page.element, () => !drawn(page.element).includes('demo.alpha'))
      assert.deepStrictEqual(drawn(page.element), ['demo.beta', 'demo.cpu'])
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.hidden, ['demo.alpha'])
      // Taking the offered item off again forgets it was added, rather than hiding it on top.
      page.root.send(ShellMessage.HidStatusItem({ item: 'demo.cpu', hidden: true }))
      yield* until(page.element, () => !drawn(page.element).includes('demo.cpu'))
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot], { hidden: ['demo.alpha'], shown: [] })
    }).pipe(Effect.scoped),
  )
})
