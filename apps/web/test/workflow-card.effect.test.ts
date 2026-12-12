// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { ReadWorkflow, WorkflowCardNoDeps, workflowSnapshot, WorkflowMessage } from '@notrecode/workflows/ui/workflow-card'
import { Effect } from 'effect'
import { pluginIslands } from '../src/web/plugin-islands.gen.ts'

describe('workflow card', () => {
  it('ships a lazy timeline island for workflow calls', () => {
    assert.property(pluginIslands, '@notrecode/workflows/ui/workflow-card')
  })

  it('never guesses which steps started, or falls back to pending after a bad result', () => {
    const input = JSON.stringify({ steps: [{ id: 'check', prompt: 'Review' }] })
    assert.deepStrictEqual(workflowSnapshot({ input }).members, [{ id: 'check', state: 'pending', thread: null, reason: null }])
    assert.deepStrictEqual(workflowSnapshot({ input, output: '{}' }).members, [])
    assert.deepStrictEqual(workflowSnapshot({ input, isError: 'true' }).members, [])
    assert.deepStrictEqual(workflowSnapshot({ input: 'not JSON' }).members, [])
  })

  it.effect('keeps a late failure visible in a long workflow and expands without revealing answers', () =>
    Effect.gen(function* () {
      const steps = Array.from({ length: 16 }, (_, i) => ({
        id: `review-${String(i)}`,
        state: i === 14 ? 'failed' : i === 15 ? 'skipped' : 'done',
        thread: i === 15 ? null : `t-${String(i)}`,
        reason: null,
        answer: 'private output',
      }))
      const scene = yield* HtmlScene.make(WorkflowCardNoDeps, {})
      scene.resolve(ReadWorkflow, WorkflowMessage.Loaded(workflowSnapshot({ output: JSON.stringify({ steps }) })))
      const rows = () => Locator.all(scene.root, Locator.attr('data-status'))
      assert.lengthOf(rows(), 6)
      scene.expect(Locator.attr('data-workflow', 'card')).toHaveText(/16 members.*Failed 1 of 16/su)
      scene.expect(Locator.attr('aria-label', 'Open thread: review-14, Failed')).toExist()
      scene.expect(Locator.attr('data-status', 'skipped')).toHaveText(/review-15.*Skipped/u)
      scene.click(Locator.attr('aria-expanded', 'false'))
      assert.lengthOf(rows(), 16)
      assert.notInclude(Locator.textOf(scene.root), 'private output')
      scene.click(Locator.attr('aria-expanded', 'true'))
      assert.lengthOf(rows(), 6)
    }),
  )
})
