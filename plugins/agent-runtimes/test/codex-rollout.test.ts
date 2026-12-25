import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option } from 'effect'
import { CodexRollout } from '../src/codex-rollout.ts'
import { Spend } from '../src/spend.ts'

/** A Codex home whose one session ended a turn on this running total, as codex-cli 0.179 writes it. */
const homeWith = (total: Record<string, number>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const codexHome = yield* fs.makeTempDirectoryScoped()
    const day = `${codexHome}/sessions/2026/12/24`
    yield* fs.makeDirectory(day, { recursive: true })
    const lines = [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total } } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } },
    ]
    yield* fs.writeFileString(`${day}/rollout-2026-12-24T10-00-00-ses-1.jsonl`, lines.map(line => `${JSON.stringify(line)}\n`).join(''))

    return { codexHome, sessionId: 'ses-1', file: `${day}/rollout-2026-12-24T10-00-00-ses-1.jsonl` }
  })

describe('codex rollout', () => {
  it.effect('reads what the session wrote to the prompt cache as a part of its input', () =>
    Effect.gen(function* () {
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 60, output_tokens: 10 })
      const spent = { inputTokens: 100, outputTokens: 10, cachedTokens: 40, cacheWriteTokens: 60, costMicros: 0 }
      assert.deepStrictEqual(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), {
        _tag: 'Usage',
        provider: 'codex',
        model: null,
        ...spent,
        ledger: 'session',
      })
      assert.deepStrictEqual(yield* CodexRollout.lastTurn(session), { turnId: 'turn-1', spent })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('still reads a session of a CLI that names no cache writes', () =>
    Effect.gen(function* () {
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      assert.deepStrictEqual((yield* CodexRollout.lastTurn(session))?.spent, { inputTokens: 100, outputTokens: 10, cachedTokens: 40, costMicros: 0 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('finds the running total before an answer longer than the end that is read first', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      const answer = JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'x'.repeat(300 * 1024) } })
      yield* fs.writeFileString(session.file, `${answer}\n`, { flag: 'a' })
      assert.include(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), { inputTokens: 100, outputTokens: 10 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('reads the total of a session longer than one text can hold', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      const last = yield* fs.readFileString(session.file)
      // A hole, so the file takes no room on disk: Node refuses a text over 512 MiB, so reading it whole finds nothing.
      yield* fs.truncate(session.file, 600 * 1024 * 1024)
      yield* fs.writeFileString(session.file, `\n${last}`, { flag: 'a' })
      assert.include(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), { inputTokens: 100, outputTokens: 10 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('what a running total grew by', () => {
  const base = { inputTokens: 1_000, outputTokens: 50, cachedTokens: 600, cacheWriteTokens: 300, costMicros: 7 }
  const total = { inputTokens: 1_500, outputTokens: 70, cachedTokens: 1_000, cacheWriteTokens: 380, costMicros: 9 }

  it('is the difference of the two', () => {
    assert.deepStrictEqual(Spend.since(total, base), { inputTokens: 500, outputTokens: 20, cachedTokens: 400, cacheWriteTokens: 80, costMicros: 2 })
  })

  it('never counts more cache writes than the turn had input outside the cache', () => {
    // A total kept before Codex's writes were read has none: the session's 380 are not this turn's.
    const { cacheWriteTokens: _unread, ...before } = base
    assert.strictEqual(Spend.since(total, before).cacheWriteTokens, 100)
  })
})
