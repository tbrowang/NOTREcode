import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { PlanView } from '../src/contracts.ts'

type PlanStep = PlanView['steps'][number]
import { PlanCardModel } from '../src/ui/plan-card.ts'

/**
 * The plan card's rendering model: the plan a `todos.get` answered → the rows the card draws. Pure, so the shapes are
 * pinned here and the island (`./plan-card.ts`) only presses them into the page:
 *
 * 1. one row per step, in plan order, with its title, its status, whether it is the step in flight and how long it took;
 * 2. the step in flight is the only highlighted row, and a finished plan highlights nothing;
 * 3. a plan longer than the window folds to six rows around the step in flight, says how many it hid, and `all` shows
 *    every row (DSH's `StepTrail` draws all of them; a 50-step plan needs the fold).
 */

const step = (content: string, status: PlanStep['status'], elapsedMs: number | null = null): PlanStep => ({
  content,
  status,
  startedAt: status === 'pending' ? null : 1_000,
  completedAt: status === 'completed' ? 5_000 : null,
  elapsedMs,
})

const plan = (steps: ReadonlyArray<PlanStep>): PlanView => {
  const completed = steps.filter(each => each.status === 'completed').length
  const index = steps.findIndex(each => each.status === 'in_progress')
  const next = index >= 0 ? index : steps.findIndex(each => each.status === 'pending')
  return {
    threadId: 't-1',
    writes: 2,
    updatedAt: 5_000,
    label: next < 0 ? `${String(steps.length)} of ${String(steps.length)} done` : `Step ${String(next + 1)} of ${String(steps.length)}`,
    total: steps.length,
    completed,
    current: next >= 0 ? next + 1 : null,
    done: steps.length > 0 && completed === steps.length,
    steps,
  }
}

describe('the plan card’s rows', () => {
  it.effect('draws one row per step: its title, its status, the step in flight and how long it took', () =>
    Effect.sync(() => {
      const rows = PlanCardModel.rows({
        plan: plan([step('Read the bug', 'completed', 2_000), step('Fix it', 'in_progress', 12_000), step('Prove it', 'pending')]),
      })
      assert.deepStrictEqual(
        rows.map(row => ({ label: row.label, status: row.status, current: row.current, durationMs: row.durationMs })),
        [
          { label: 'Read the bug', status: 'completed', current: false, durationMs: 2_000 },
          { label: 'Fix it', status: 'in_progress', current: true, durationMs: 12_000 },
          // A step that never started has no duration: the row keeps an empty seat rather than "0ms".
          { label: 'Prove it', status: 'pending', current: false, durationMs: null },
        ],
      )
    }),
  )

  it.effect('highlights nothing once every step is done', () =>
    Effect.sync(() => {
      const rows = PlanCardModel.rows({ plan: plan([step('One', 'completed', 1_000), step('Two', 'completed', 900)]) })
      assert.deepStrictEqual(
        rows.map(row => row.current),
        [false, false],
      )
    }),
  )

  it.effect('folds a long plan to six rows around the step in flight, and expands to all of them', () =>
    Effect.sync(() => {
      const steps = Array.from({ length: 9 }, (_, index) =>
        step(`Step ${String(index + 1)}`, index < 6 ? 'completed' : index === 6 ? 'in_progress' : 'pending', index < 6 ? 1_000 : index === 6 ? 5_000 : null),
      )
      const rows = PlanCardModel.rows({ plan: plan(steps) })
      const folded = PlanCardModel.window({ rows, limit: 6, all: false })
      assert.deepStrictEqual(
        folded.rows.map(row => row.label),
        ['Step 4', 'Step 5', 'Step 6', 'Step 7', 'Step 8', 'Step 9'],
        'a six-row window that keeps the step in flight (7) inside it',
      )
      assert.strictEqual(folded.hidden, 3)
      const open = PlanCardModel.window({ rows, limit: 6, all: true })
      assert.strictEqual(open.rows.length, 9)
      assert.strictEqual(open.hidden, 0)
    }),
  )

  it.effect("reads the plan a call recorded from the call's own result, and nothing from a failed or empty one", () =>
    Effect.sync(() => {
      const recorded = plan([step('Read the bug', 'completed', 2_000), step('Fix it', 'in_progress', 12_000)])
      assert.deepStrictEqual(
        PlanCardModel.snapshot({ output: JSON.stringify(recorded), isError: false })?.steps.map(each => each.status),
        ['completed', 'in_progress'],
        "the write's own plan, so an older row never shows a later rewrite",
      )
      assert.isUndefined(PlanCardModel.snapshot({ output: '', isError: false }), 'a call still running has no result')
      assert.isUndefined(PlanCardModel.snapshot({ output: JSON.stringify(recorded), isError: true }), 'a failed write wrote no plan')
      assert.isUndefined(PlanCardModel.snapshot({ output: '{"steps":"nope"}', isError: false }), 'text the contract cannot read is no plan')
    }),
  )

  it.effect('draws no row for a thread without a plan', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(PlanCardModel.window({ rows: PlanCardModel.rows({ plan: plan([]) }), limit: 6, all: false }), { rows: [], hidden: 0 })
    }),
  )
})
