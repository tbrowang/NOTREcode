import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layoutPlugin } from '@notrecode/docklayout/plugin'
import { contribute, definePlugin, type KernelShape, makeKernel, withInvocation } from '@notrecode/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { toolsExposed } from '@notrecode/mcp/contracts'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { landingDrop, landingEnqueue, landingHistory, landingQueue, landingReorder } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'

/**
 * The fleet's landing queue, read from the two files the lead's scripts own (`land-queue.txt` and `landq/ledger.tsv`).
 * These fixtures stand in for the live queue: no test here ever reads or writes `/Users/astahmer/dev/maocode-threads`,
 * and every write runs in a temp folder copied from them.
 */

const alice = human('alice', { correlationId: 'test' })

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

type FleetPaths = { readonly queue: string; readonly ledger: string }

interface FleetHarness {
  readonly kernel: KernelShape
  /** The temp folder the two files were copied into: the only queue a test may touch. */
  readonly fleet: FleetPaths
}

/** A private copy of the fixtures. */
const copyFixtures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landing-fleet-files-' })
  const fixtures = path.resolve(yield* path.fromFileUrl(new URL('.', import.meta.url)), 'fixtures/fleet')
  const fleet: FleetPaths = { queue: path.join(directory, 'land-queue.txt'), ledger: path.join(directory, 'ledger.tsv') }
  yield* fs.copy(path.join(fixtures, 'land-queue.txt'), fleet.queue)
  yield* fs.copy(path.join(fixtures, 'ledger.tsv'), fleet.ledger)
  return fleet
})

/** The queue plugin on a temp SQLite file with the layout and the runs engine, pointed at a copy of the fixtures. */
const withQueue = <A, E>(
  body: (context: FleetHarness) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  options: { readonly fleet?: FleetPaths | false } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landing-fleet-' })
    const fleet = yield* copyFixtures
    // `fleet: false` is the unconfigured kernel; anything else, the copied fixtures unless the case names its own.
    const configured = options.fleet === false ? null : (options.fleet ?? fleet)
    const pluginOptions = configured === null ? { paused: true } : { paused: true, fleet: configured }
    const kernel = yield* makeKernel([exposureBase, layoutPlugin(), runsPlugin(), integrationQueuePlugin(pluginOptions)]).pipe(
      Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'integrations.db') })),
    )
    return yield* body({ kernel, fleet: configured ?? fleet })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('landing.queue', () => {
  it.live(
    'the queue file in order, each line with its last verdict from the ledger',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const entries = yield* kernel.invoke(landingQueue, {}).pipe(withInvocation(alice))
          assert.strictEqual(entries.length, 22)
          assert.deepStrictEqual(
            entries.slice(0, 3).map(entry => [entry.position, entry.id, entry.bookmark, entry.status]),
            [
              [1, 'd8162c4a9f70', 'l-r124-alpha', 'running'],
              [2, 'e9273d5b0a81', 'l-r124-beta', 'running'],
              [3, '4f1c9a2b7d10', 'l-r124-hmrb56', 'queued'],
            ],
          )
          // A running line names the lane and the lander its event was written on.
          assert.strictEqual(entries[0]?.detail, 'batch of 1 on m1-perso (lane 1) mode=selected')
          assert.strictEqual(entries[0]?.lane, 1)
          assert.strictEqual(entries[0]?.lander, 'm1-perso')
          assert.strictEqual(entries[1]?.lane, 2)
          assert.strictEqual(entries[1]?.lander, 'cachyos-x8664-alex')
          // A queued line's last event is who queued it, not why anything stopped.
          assert.strictEqual(entries[2]?.since, '2026-12-08 23:20:00')
          assert.strictEqual(entries[2]?.detail, 'by=lead')
          assert.isNull(entries[2]?.gate)
          assert.isNull(entries[2]?.firstRed)
          assert.isNull(entries[2]?.sha)
          assert.isTrue(fleet.queue.endsWith('land-queue.txt'))
        }),
      ),
    20_000,
  )

  it.live(
    'a queue line the ledger never saw is queued with no verdict, and a malformed ledger row is skipped instead of failing the read',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* fs.writeFileString(fleet.queue, 'dd44ee55ff66 l-r124-zeta\neeff00112233 l-r124-never-seen\n')
          const entries = yield* kernel.invoke(landingQueue, {}).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            entries.map(entry => [entry.bookmark, entry.status]),
            [
              ['l-r124-zeta', 'pushed'],
              ['l-r124-never-seen', 'queued'],
            ],
          )
          assert.match(entries[0]?.detail ?? '', /gate 2m22s/u)
          assert.strictEqual(entries[0]?.sha, '3d9f1e0')
          assert.isNull(entries[1]?.since)
        }),
      ),
    20_000,
  )

  it.live(
    'off by default: without the two paths it refuses and names the settings that turn it on, never an empty queue',
    () =>
      withQueue(
        ({ kernel }) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(kernel.invoke(landingQueue, {}).pipe(withInvocation(alice)))
            assert.strictEqual(error._tag, 'LandingQueueUnavailable')
            assert.include(error.hint, 'integration-queue.fleet.queue')
            assert.include(error.hint, 'integration-queue.fleet.ledger')
          }),
        { fleet: false },
      ),
    20_000,
  )
})

describe('landing.history', () => {
  it.live(
    'settled verdicts newest first with the gate time, the first red, the lane and the lander',
    () =>
      withQueue(({ kernel }) =>
        Effect.gen(function* () {
          const history = yield* kernel.invoke(landingHistory, {}).pipe(withInvocation(alice))
          assert.strictEqual(history.total, 4)
          const single = yield* kernel.invoke(landingHistory, { bookmark: 'l-r124-gamma', limit: 1 }).pipe(withInvocation(alice))
          assert.strictEqual(single.total, 1)
          assert.strictEqual(single.rows[0]?.bookmark, 'l-r124-gamma')
          assert.deepStrictEqual(
            history.rows.map(row => [row.bookmark, row.verdict]),
            [
              ['l-r124-zeta', 'pushed'],
              ['l-r124-delta', 'refused'],
              ['l-r124-epsilon', 'refused'],
              ['l-r124-gamma', 'pushed'],
            ],
          )
          const pushed = history.rows[0]
          assert.strictEqual(pushed?.gateSeconds, 142)
          assert.strictEqual(pushed?.gateText, '2m22s')
          assert.strictEqual(pushed?.sha, '3d9f1e0')
          assert.strictEqual(pushed?.lane, 2)
          assert.strictEqual(pushed?.lander, 'cachyos-x8664-alex')
          assert.isNull(pushed?.firstRed)
          const refused = history.rows[1]
          assert.strictEqual(
            refused?.firstRed,
            'packages/web-plugin/test/panel.system.test.ts > Panel parts > header count is the queue depth, not the history',
          )
          assert.strictEqual(refused?.gate, 'tests')
          assert.isNull(refused?.sha)
          assert.isNull(refused?.gateSeconds)
          assert.isNull(refused?.gateText)
          assert.isNull(history.rows[2]?.firstRed)
          assert.strictEqual(history.rows[2]?.detail, 'CONFLICTS VISION.md plugins/agent-loop/src/turn.ts')
          assert.strictEqual(history.rows[3]?.sha, '8f3a2c1')
        }),
      ),
    20_000,
  )
})

describe('landing writes', () => {
  it.live(
    'reorder moves a queued line before another without touching the ledger, and drop removes only the line it names',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const ledgerBefore = yield* fs.readFileString(fleet.ledger)
          const reordered = yield* kernel.invoke(landingReorder, { bookmark: 'l-r124-landq2', before: 'l-r124-hmrb56' }).pipe(withInvocation(alice))
          assert.strictEqual(reordered.length, 22)
          assert.deepStrictEqual(
            reordered.slice(0, 4).map(entry => entry.bookmark),
            ['l-r124-alpha', 'l-r124-beta', 'l-r124-landq2', 'l-r124-hmrb56'],
          )
          const dropped = yield* kernel.invoke(landingDrop, { bookmark: 'l-r124-hmrb56' }).pipe(withInvocation(alice))
          assert.strictEqual(dropped.length, 21)
          assert.ok(!dropped.some(entry => entry.bookmark === 'l-r124-hmrb56'))
          const lines = (yield* fs.readFileString(fleet.queue)).trimEnd().split('\n')
          assert.strictEqual(lines.length, 21)
          assert.strictEqual(lines[2], '8b9c0d1e2f34 l-r124-landq2')
          assert.ok(!lines.some(line => line.endsWith('l-r124-hmrb56')))
          assert.strictEqual(yield* fs.readFileString(fleet.ledger), ledgerBefore)
          assert.isTrue(fleet.queue.startsWith(path.sep))
        }),
      ),
    20_000,
  )

  it.live(
    'a lock another process holds refuses with the way out, and the queue file is left exactly as it was',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const before = yield* fs.readFileString(fleet.queue)
          yield* fs.makeDirectory(path.join(path.dirname(fleet.queue), '.qadd.lock'))
          const error = yield* Effect.flip(kernel.invoke(landingDrop, { bookmark: 'l-r124-alpha' }).pipe(withInvocation(alice)))
          assert.strictEqual(error._tag, 'LandingQueueBusy')
          assert.include(error.hint, 'qadd')
          assert.strictEqual(yield* fs.readFileString(fleet.queue), before)
        }),
      ),
    20_000,
  )

  it.live(
    'a bookmark the queue does not hold is refused, so a drop never rewrites the file for nothing',
    () =>
      withQueue(({ kernel }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(kernel.invoke(landingDrop, { bookmark: 'l-r120-nope' }).pipe(withInvocation(alice)))
          assert.strictEqual(error._tag, 'LandingNotFound')
          assert.include(error.hint, 'notre landing queue')
        }),
      ),
    20_000,
  )

  it.live(
    'enqueue hands the id, the bookmark and the two paths to the configured qadd script, then answers the queue it read back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landing-fleet-' })
        const allowed = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landing-fleet-allowed-' })
        const fleet = yield* copyFixtures
        // A stand-in for the lead's qadd: the adapter contract is the argv, the two env paths, and the queue it leaves.
        const script = path.join(directory, 'qadd-fake.sh')
        yield* fs.writeFileString(
          script,
          [
            '#!/usr/bin/env bash',
            'set -eu',
            'test "$QADD_QUEUE" = "' + fleet.queue + '" || exit 9',
            'test "$QADD_JJ_REPO" = "' + allowed + '" || exit 9',
            'printf "%s %s\\n" "$1" "$2" >> "$QADD_QUEUE"',
            'echo "QUEUED $1 $2"',
            '',
          ].join('\n'),
        )
        const kernel = yield* makeKernel([
          exposureBase,
          layoutPlugin(),
          runsPlugin(),
          integrationQueuePlugin({
            paused: true,
            fleet: { queue: fleet.queue, ledger: fleet.ledger, qadd: script, repo: allowed },
          }),
        ]).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'integrations.db') })))
        const entries = yield* kernel.invoke(landingEnqueue, { id: 'ff00ff00ff00', bookmark: 'l-r121-new' }).pipe(withInvocation(alice))
        assert.strictEqual(entries.length, 23)
        assert.strictEqual(entries[22]?.bookmark, 'l-r121-new')
        assert.include(yield* fs.readFileString(fleet.queue), 'ff00ff00ff00 l-r121-new')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )
})
