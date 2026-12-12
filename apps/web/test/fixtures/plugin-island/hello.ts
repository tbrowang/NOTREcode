import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { Schema } from 'effect'

const Hello = Html.component({ name: 'Hello', model: Schema.Null, message: UiSchema.TaggedEnum({}), events: IslandEvents }).make({
  init: () => null,
  update: {},
  view: h => h.p.children('Hello from a plugin'),
})

export default { component: Hello, events: IslandEvents } satisfies IslandModule<IslandEvents>
