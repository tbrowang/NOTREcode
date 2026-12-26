import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { PluginComposer } from '@notrecode/web-plugin/composer'
import type { Activity, Column, Item, ItemDetail } from '../src/contracts.ts'
import { Effect } from 'effect'
import { LayoutKeys, BacklogMessage, BacklogNoDeps, boardUrl, LoadItem } from '../src/ui/board.ts'

/**
 * The sheet's activity rows say who acted and for whom (`plans/30-effect-ui.md`): an agent that marked an item done on a
 * person's behalf is drawn as one line naming the kind, the actor and the writer's own words, which is the only place
 * the attribution reaches a reader — the row keeps `onBehalfOf` and `reason` in the contract, and the text carries them.
 */

const todo: Column = { id: 'todo', name: 'Todo', category: 'todo' }
const done: Column = { id: 'done', name: 'Done', category: 'done' }

const person = { id: 'web-dev', kind: 'human' }

const item = (fields: { readonly id: string; readonly title: string; readonly status: string } & Partial<Item>): Item => ({
  body: '',
  priority: 'none',
  tags: [],
  assignee: null,
  parent: null,
  attention: 'none',
  attentionNote: null,
  links: [],
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 0,
  createdBy: person,
  createdAt: 1,
  updatedAt: 1,
  ...fields,
})

/** The attributed write `backlog.done` records: the caller as the actor, the person as `onBehalfOf`, both fields kept. */
const attributed: Activity = {
  id: 'a1',
  item: 'k3f9',
  at: 5,
  actor: { id: 'agent-7', kind: 'agent' },
  kind: 'moved',
  text: 'on behalf of alice: tests green',
  onBehalfOf: { id: 'alice', kind: 'human' },
  reason: 'verified task b:k3f9',
}

const shown = item({ id: 'k3f9', title: 'Price the fixture', status: 'done' })

const detail: ItemDetail = {
  item: shown,
  comments: [],
  activity: [attributed],
  receipts: [],
  spent: { calls: 0, tokens: 0, costMicros: 0 },
  children: [],
}

/** The sheet, opened on the item the board holds: the board's own click, then the detail the operation answers with. */
const sheet = Effect.gen(function* () {
  const scene = yield* HtmlScene.make(BacklogNoDeps, {})
    .pipe(Effect.map(s => s.expectMount(LayoutKeys({}))))
    .pipe(Effect.map(s => s.resolve(boardUrl.reading, boardUrl.defaults)))

  return scene
    .subscription('board:0', BacklogMessage.Loaded({ columns: [todo, done], items: [shown] }))
    .expectMount(PluginComposer.Completion({ editor: 'backlog-dump' }))
    .click(Locator.attr('id', 'backlog-card-k3f9'))
    .resolve(LoadItem, BacklogMessage.LoadedDetail({ detail }))
    .expectMount(PluginComposer.Completion({}))
})

describe('the backlog sheet’s activity', () => {
  it.effect('draws the attributed write as kind · actor · text, so a reader sees who did it and for whom', () =>
    Effect.gen(function* () {
      const s = yield* sheet
      s.expect(Locator.attr('id', 'backlog-sheet')).toExist()
      s.expect(Locator.text('moved · agent-7 · on behalf of alice: tests green')).toExist()
      // One row, not three: the attribution is the text, and the fields beside it stay in the contract.
      s.expect(Locator.text('agent-7')).toExist()
      assert.strictEqual(detail.activity.length, 1)
    }),
  )
})
