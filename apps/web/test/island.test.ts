// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Layer, Schema } from 'effect'
import { mountIsland } from '../src/web/effect-ui/island.ts'

const TinyMessage = UiSchema.TaggedEnum({ ClickedPress: {} })
const TinyEvents = UiSchema.TaggedEnum({ Pressed: {} })

const Tiny = Html.component({ name: 'Tiny', model: Schema.Null, message: TinyMessage, events: TinyEvents }).make({
  init: () => null,
  update: { ClickedPress: $ => $.emit(TinyEvents.Pressed()) },
  view: h => h.button.on('click', TinyMessage.ClickedPress()).children('Press'),
})

describe('Effect UI island', () => {
  it.effect('mounts the component, forwards its events typed, and removes it with the scope', () =>
    Effect.gen(function* () {
      const container = document.createElement('div')
      document.body.append(container)
      const seen = yield* Deferred.make<{ readonly _tag: 'Pressed' }>()
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* mountIsland({
            component: Tiny,
            events: TinyEvents,
            props: {},
            element: container,
            layer: Layer.empty,
            onEvent: event => Deferred.doneUnsafe(seen, Effect.succeed(event)),
          })
          const button = container.querySelector('button')
          assert.isNotNull(button)
          button.click()
          assert.deepStrictEqual(yield* Deferred.await(seen), { _tag: 'Pressed' })
        }),
      )
      assert.strictEqual(container.innerHTML, '')
      container.remove()
    }),
  )
})
