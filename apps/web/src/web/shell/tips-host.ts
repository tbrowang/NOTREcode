import { Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { Tips } from './tips.ts'

/** One mount value for every render: a new one each render remounted the bubble, dropping a hover's pending timer. */
const tipsMount = Tips({}).pipe(Mount.map(() => Component.noop))

/** The page's tooltip host (`tips.ts`), a lazy component so the first frame does not carry it. */
export const TipsHost = Html.component({ name: 'TipsHost', model: Schema.Null, message: UiSchema.TaggedEnum({ Placed: {} }) }).make({
  init: $ => $.set(null),
  update: { Placed: $ => $ },
  view: h => h.div.attr('data-shell-tips', '').onMount(tipsMount),
})
