import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { scratch, session } from './harness.ts'

/** The whole distribution, without a project folder: what an agent gets when it arms a command there. */
const arm = (mode: 'ask' | 'full-access', command: string) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(dirs.home, { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ approvals: { mode } }))

    return yield* session({
      home: dirs.home,
      use: Effect.gen(function* () {
        const kernel = yield* Kernel
        const trigger = {
          name: 'watch',
          source: { type: 'poll', config: { command, every: '5m' } },
          action: { _tag: 'Invoke', operation: 'threads.list', input: {} },
        }
        const armed = yield* Effect.result(
          kernel
            .invokeEncoded('triggers.create', trigger)
            .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: {}, correlationId: 'no-folder' })),
        )

        return armed._tag === 'Success' ? 'armed' : armed.failure._tag === 'ApprovalRequired' ? armed.failure.reason : armed.failure._tag
      }),
    })
  })

it.live('without a project folder, an agent in full access arms a command without asking, and one that asks says why', () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* arm('full-access', 'git status'), 'armed')
    assert.include(yield* arm('ask', 'git status'), 'every 5m, without asking again: git status · shell.run runs (approval mode ask)')
    // Whether this one is refused depends on the folder, so it cannot be told here.
    assert.include(yield* arm('full-access', 'git reset --hard'), 'shell.run cannot be checked here')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
