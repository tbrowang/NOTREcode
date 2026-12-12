import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { notreCli, openSession, platform, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The plan card in the transcript (`timeline.card:todos.write`, `@notrecode/agent-plan/ui/plan-card`): DSH's flat step
 * trail under the plan's own tool row. The fixture imports one turn that writes a four-step plan through `todos.write`,
 * so the card draws the plan that call recorded — the call's own result, no live read — with the durations it carried.
 *
 * At 390 px a row is a 32 px seat and a long title wraps instead of scrolling sideways; the step in flight is the only
 * row in the foreground and the only one with `aria-current`.
 *
 * Screenshots under `apps/web/artifacts/timeline/` (`plan-card-{desktop,phone}.png`) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const
const at = Date.UTC(2026, 11, 12, 14, 0)
const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** The picture is the card, not a hover: park the pointer and drop focus before the shot, so no row action bar rides along. */
const parkPointer = (page: Page) =>
  Effect.promise(async () => {
    await page.mouse.move(1, 1)
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
  })

describe('web: plan card', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the plan that call wrote under its tool row',
      () =>
        Effect.gen(function* () {
          const { openAt, paths, home, pageErrors } = yield* openSession('[]')
          const durations = [121000, 1129000, 569000, 1166000]
          const steps = [
            'Recover progress and inspect surviving visual and test artifacts',
            'Validate graph behavior and capture demo on cachyos',
            'Obtain visual council verdict',
            'Queue green revision and verify landing',
          ].map((content, index) => ({
            content,
            status: index === 3 ? 'in_progress' : 'completed',
            startedAt: at,
            completedAt: index === 3 ? null : at + 1000,
            elapsedMs: durations[index] ?? null,
          }))
          const document = {
            format: 'notrecode.threads.export',
            version: 1,
            exportedAt: at + 2000,
            thread: {
              id: 'review',
              title: 'Release checks',
              project: null,
              createdBy: human,
              createdAt: at,
              updatedAt: at + 2000,
              archivedAt: null,
              forkedFrom: null,
              importedFrom: null,
            },
            messages: [
              {
                id: 'q',
                thread: 'review',
                seq: 1,
                parts: [{ _tag: 'Text', text: 'Validate the graph and land the reviewed changes.' }],
                author: human,
                onBehalfOf: null,
                correlationId: 'q',
                at,
              },
              {
                id: 'a',
                thread: 'review',
                seq: 2,
                author: agent,
                onBehalfOf: null,
                correlationId: 'a',
                at: at + 1000,
                parts: [
                  { _tag: 'ToolCall', tool: 'todos.write', callId: 'plan', input: { todos: steps } },
                  {
                    _tag: 'ToolResult',
                    callId: 'plan',
                    output: { threadId: 'review', writes: 4, updatedAt: at, label: 'Step 4 of 4', total: 4, completed: 3, current: 4, done: false, steps },
                    isError: false,
                  },
                  { _tag: 'Text', text: 'All checks passed. I’m verifying the landing now.' },
                ],
              },
            ],
          }
          const parent = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document, asNew: true }), '--json']),
          )
          for (const viewport of viewports) {
            // A cold dev server compiles the app inside `goto`; the 30 s default is what a loaded test host overruns.
            const page = yield* openAt(viewport, `/?thread=${encodeURIComponent(parent.id)}`, { navigationTimeout: 90_000 })
            yield* seeVisible(page, '[data-agent-plan="card"] [data-current]', 30_000)
            // One header row (owner round 3): "Plan · Step 4 of 4 · the step in flight" with the count right, drawn by the
            // card in the generic tool row's place, so no "4 steps" and no second "Plan" line above it.
            const header = yield* Effect.promise(() => page.locator('[data-plan-header]').textContent())
            assert.match(header ?? '', /Plan · Step 4 of 4 · Queue green revision and verify landing/u)
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="tool-head"]').count()), 0)
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-plan-count]').textContent()), '3/4')
            // The count sits at the header's right edge on both widths (the phone keeps it inline, not on a second row).
            const headerBox = yield* Effect.promise(() => page.locator('[data-plan-header]').boundingBox())
            const countBox = yield* Effect.promise(() => page.locator('[data-plan-count]').boundingBox())
            assert.isAbove((countBox?.x ?? 0) + (countBox?.width ?? 0), (headerBox?.x ?? 0) + (headerBox?.width ?? 0) * 0.8)
            assert.isAtMost((countBox?.x ?? 0) + (countBox?.width ?? 0), (headerBox?.x ?? 0) + (headerBox?.width ?? 0))
            assert.strictEqual(yield* Effect.promise(() => page.getByText('4 steps').count()), 0)
            const card = page.locator('[data-agent-plan="card"]')
            assert.strictEqual(yield* Effect.promise(() => card.locator('li').count()), 4)
            assert.strictEqual(yield* Effect.promise(() => card.locator('[data-current]').count()), 1)
            assert.strictEqual(yield* Effect.promise(() => card.locator('[data-duration]').count()), 4)
            assert.strictEqual(yield* Effect.promise(() => card.locator('[data-current]').getAttribute('aria-current')), 'step')
            assert.strictEqual(yield* Effect.promise(() => card.locator('[data-current] [data-step]').textContent()), 'Queue green revision and verify landing')
            // Every row stays a seat a finger or a pointer hits, and a long title wraps inside the column, never overflows.
            const rows = card.locator('li')
            for (let index = 0; index < 4; index += 1) {
              const box = yield* Effect.promise(() => rows.nth(index).boundingBox())
              assert.isAtLeast(box?.height ?? 0, viewport.touch ? 32 : 24)
              assert.isAtMost((box?.x ?? 0) + (box?.width ?? 0), viewport.width)
            }
            if (viewport.touch) {
              // The time is a fixed right column, not an ellipse squeezing the title: every duration's right edge lines up
              // and no duration breaks into two lines.
              const boxes: Array<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null> = []
              for (let index = 0; index < 4; index += 1) {
                boxes.push(yield* Effect.promise(() => rows.nth(index).locator('[data-duration]').boundingBox()))
              }
              const rights = boxes.map(box => (box?.x ?? 0) + (box?.width ?? 0))
              for (const right of rights) assert.closeTo(right, rights[0] ?? 0, 1)
              for (const box of boxes) assert.isBelow(box?.height ?? 99, 20)
              // The time stays on the FIRST line of a wrapped step (baseline-aligned with it), never centred in the row.
              for (let index = 0; index < 4; index += 1) {
                const row = yield* Effect.promise(() => rows.nth(index).boundingBox())
                const time = boxes[index]
                assert.isAtMost((time?.y ?? 0) + (time?.height ?? 0) - (row?.y ?? 0), 24)
              }
              // A title that wraps keeps its glyph on the first line, not centred against the whole two-line row.
              const first = rows.nth(0)
              const row = yield* Effect.promise(() => first.boundingBox())
              const glyph = yield* Effect.promise(() => first.locator('[aria-hidden="true"]').boundingBox())
              const label = yield* Effect.promise(() => first.locator('[data-step]').boundingBox())
              assert.isAbove(label?.height ?? 0, 24)
              assert.isBelow((glyph?.y ?? 0) - (row?.y ?? 0), 6)
              assert.isBelow(glyph?.y ?? 0, (label?.y ?? 0) + 6)
            }
            yield* parkPointer(page)
            yield* paths.shoot(page, `timeline/plan-card-${viewport.name}.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      180000,
    )
  })
})
