// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { documentColumnFallback, pageColumnOf } from '@notrecode/web-plugin/document-column'
import { Effect, Schema } from 'effect'
import { PanelPage } from '../src/web/shell/panel-page.ts'
import { documentWidthPatch } from '../src/web/views/column-handle-component.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * A panel's page comes from the shell (golden rule 16): the kind declares how wide its page is (`PanelKind.pageColumn`,
 * `page` when it says nothing), the shell wraps the view in that column and draws the one width handle beside it, and a
 * kind that fills its pane (`false`) gets neither. Two panels of one kind keep their own width (plugin rule 7).
 *
 * The kinds are every one the plugins ship, read from their `ui-metadata` modules, so a new panel kind is covered here
 * the day it lands: a page-like kind with no handle, or a pane-filling one with a column, fails this file.
 */

/** The repository's `tsconfig` has no `vite/client` types (`types: ["node"]`), so the one Vitest feature this test reads declares itself. */
declare global {
  interface ImportMeta {
    readonly glob: (pattern: string) => Record<string, () => Promise<object>>
  }
}

const metadata: Record<string, () => Promise<object>> = import.meta.glob('/plugins/*/src/ui-metadata.ts')

interface KindEntry {
  readonly _tag: 'PanelKind'
  readonly id: string
  readonly pageColumn?: 'page' | 'lane' | false | undefined
}

const isPanelKind = (entry: unknown): entry is KindEntry =>
  typeof entry === 'object' && entry !== null && '_tag' in entry && entry._tag === 'PanelKind' && 'id' in entry && typeof entry.id === 'string'

/** The plugin modules load on first use: one of them reads its roster at import, which a bare module load should not require. */
const kindsLoaded = Promise.all(Object.values(metadata).map(load => load())).then(modules =>
  modules.flatMap(module => (typeof module === 'object' && module !== null ? Object.values(module) : [])).filter(isPanelKind),
)

const handle = '[data-part="column-handle"]'

const PreviewMessage = UiSchema.TaggedEnum({})
const PreviewEvents = UiSchema.TaggedEnum({})

/** One panel's page as the shell draws it, mountable on its own: the kind's declaration in, the harness's body out. */
const TestPage = Html.component({
  name: 'TestPage',
  props: Schema.Struct({
    panel: Schema.String,
    kindId: Schema.String,
    pageColumn: Schema.optionalKey(Schema.Union([Schema.Literals(['page', 'lane']), Schema.Literal(false)])),
  }),
  model: Schema.Null,
  message: PreviewMessage,
  events: PreviewEvents,
}).make({
  init: () => null,
  update: {},
  view: h =>
    PanelPage(h, {
      panel: h.props.panel,
      kindId: h.props.kindId,
      kind: h.props.pageColumn === undefined ? {} : { pageColumn: h.props.pageColumn },
      children: [h.p.attr('data-test-body', '').children(`the body of ${h.props.panel}`)],
    }),
})

/** A pane body, as the dock draws one: the host the shell places the handle against. */
const body = (): HTMLElement => {
  const host = document.createElement('div')
  host.setAttribute('data-wb-body', '')
  document.body.append(host)
  return host
}

const mounted = (options: { readonly panel: string; readonly kind: KindEntry }) =>
  Effect.gen(function* () {
    const host = yield* Effect.acquireRelease(Effect.sync(body), created => Effect.sync(() => created.remove()))
    const props =
      options.kind.pageColumn === undefined
        ? { panel: options.panel, kindId: options.kind.id }
        : { panel: options.panel, kindId: options.kind.id, pageColumn: options.kind.pageColumn }
    yield* BrowserHost.mountEffect(TestPage, props, host, { head: false })
    return host
  })

/** Each test starts from the page's own address, no panel width in it. */
const freshAddress = () => window.history.replaceState(null, '', '/')

describe('web: a panel’s page comes from the shell', () => {
  it.effect('finds every panel kind the plugins ship, so the enumeration below cannot quietly cover none', () =>
    Effect.gen(function* () {
      const kinds = yield* Effect.promise(() => kindsLoaded)
      assert.isAbove(kinds.length, 40, `only ${kinds.length} panel kinds were read from the plugins`)
      // Both sides of the declaration are represented: pages by default and kinds that fill their pane.
      assert.isTrue(kinds.some(kind => pageColumnOf(kind) !== null))
      assert.isTrue(kinds.some(kind => pageColumnOf(kind) === null))
    }),
  )

  it.effect('draws a page column and the one width handle for every page-like panel kind', () =>
    Effect.gen(function* () {
      freshAddress()
      const kinds = yield* Effect.promise(() => kindsLoaded)
      const pageLike = kinds.filter(kind => pageColumnOf(kind) !== null)
      for (const kind of pageLike) {
        const host = yield* mounted({ panel: `p-${kind.id}`, kind })
        const column = host.querySelector(`[${documentColumnFallback}]`)
        assert.instanceOf(column, HTMLElement, `${kind.id}: the shell draws its page column`)
        yield* appeared(host, handle)
        const found = host.querySelector(handle)
        assert.instanceOf(found, HTMLElement, `${kind.id}: its page carries the width handle`)
        assert.strictEqual(found.getAttribute('aria-label'), 'Panel width', kind.id)
        host.remove()
      }
    }),
  )

  it.effect('draws no column and no handle for a kind that fills its pane', () =>
    Effect.gen(function* () {
      freshAddress()
      const kinds = yield* Effect.promise(() => kindsLoaded)
      const panes = kinds.filter(kind => pageColumnOf(kind) === null)
      for (const kind of panes) {
        const host = yield* mounted({ panel: `p-${kind.id}`, kind })
        assert.isNull(host.querySelector(`[${documentColumnFallback}]`), `${kind.id}: no shell page column`)
        assert.isNull(host.querySelector(handle), `${kind.id}: no width handle`)
        // Its body is still drawn, once: the shell's own wrapper stays out of the way.
        assert.strictEqual(host.querySelectorAll('[data-test-body]').length, 1, kind.id)
        host.remove()
      }
    }),
  )

  it.effect('keeps two panels of one kind apart: a drag writes only the panel it happened in', () =>
    Effect.gen(function* () {
      freshAddress()
      const inbox = { _tag: 'PanelKind' as const, id: 'workstream.work' }
      const left = yield* mounted({ panel: 'p1', kind: inbox })
      const right = yield* mounted({ panel: 'p2', kind: inbox })
      yield* appeared(left, `${handle}[data-drag="ready"]`)
      yield* appeared(right, `${handle}[data-drag="ready"]`)
      assert.notStrictEqual(left.querySelector(handle)?.id, right.querySelector(handle)?.id, 'each panel keys its own handle')
      const dragged = left.querySelector(handle)
      assert.instanceOf(dragged, HTMLElement)
      dragged.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 0, button: 0 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 520 }))
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 520 }))
      yield* appeared(left, `${handle}[aria-valuenow="1040"]`)
      assert.strictEqual(right.querySelector(handle)?.getAttribute('aria-valuenow'), '1200', 'the other panel kept its own width')
      // Each panel's width is its own address parameter (`p.web.<panel>.width`), so a link never carries one panel's
      // drag into another's page (plugin rule 7).
      assert.deepStrictEqual(documentWidthPatch({ instance: 'p1', width: 1040 }), { 'p.web.width': null, 'p.web.p1.width': '1040' })
      assert.deepStrictEqual(documentWidthPatch({ instance: 'p2', width: 1040 }), { 'p.web.width': null, 'p.web.p2.width': '1040' })
    }),
  )
})
