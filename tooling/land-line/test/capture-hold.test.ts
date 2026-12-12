import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * `tooling/land-line/capture-hold.sh` is the ONE rule for "may this line pass the capture-freshness hold": a line whose
 * own change retakes or repairs the captures passes the rc=3 `STALE captures` refusal in `land-line.sh`, every other line
 * is still held while main's captures are stale. Without it the hold deadlocks the queue: the line that exists to
 * refresh the captures is refused by the staleness it exists to end (2026-12-12).
 */
const script = 'tooling/land-line/capture-hold.sh'

/** What `jj diff --name-only main@origin..<tip>` prints: one changed path per line. */
const changed = (files: ReadonlyArray<string>) => files.map(file => `${file}\n`).join('')

/** The rule answers with its exit code: 0 a capture-repair line may pass, 1 the hold applies. */
const answer = (files: ReadonlyArray<string>, bookmark: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const child = yield* ChildProcess.make('bash', [script, bookmark], {
      cwd: repoRoot,
      stderr: 'inherit',
      stdin: Stream.make(new TextEncoder().encode(changed(files))),
    })
    const stdout = yield* Stream.mkString(Stream.decodeText(child.stdout))
    return { code: Number(yield* child.exitCode), stdout }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const passes = (files: ReadonlyArray<string>, bookmark: string) =>
  Effect.map(answer(files, bookmark), result => {
    assert.strictEqual(result.code, 0, `expected ${bookmark} over [${files.join(', ')}] to pass the hold`)
  })

const held = (files: ReadonlyArray<string>, bookmark: string) =>
  Effect.map(answer(files, bookmark), result => {
    assert.strictEqual(result.code, 1, `expected ${bookmark} over [${files.join(', ')}] to stay held`)
  })

describe('capture-hold', () => {
  it.effect('passes a line whose bookmark says it repairs the captures', () => passes(['plugins/x/src/ui/a.ts'], 'l-captures-retake'))

  it.effect('passes a line that commits retaken pictures', () => passes(['apps/web/artifacts/scene-home-1280-dark.png'], 'l-guard-x'))

  it.effect('passes a line that commits a panel picture', () => passes(['apps/web/artifacts/generated/panel-settings.png'], 'l-guard-x'))

  it.effect('passes a line that commits a capture stamp', () => passes(['apps/web/artifacts/capture-stamps/scene.home.txt'], 'l-guard-x'))

  it.effect('passes a line that fixes the freshness checker', () => passes(['tooling/capture-freshness/freshness.ts'], 'l-guard-x'))

  it.effect('passes a line that fixes the capture generator', () => passes(['verification/src/proofs/main.ts'], 'l-guard-x'))

  it.effect('passes a line that fixes the scene runner', () => passes(['apps/web/test/scene-captures.system.test.ts'], 'l-guard-x'))

  it.effect('holds a UI-only line while the captures are stale', () => held(['plugins/x/src/ui/a.ts'], 'l-fix-composer'))

  it.effect('holds a docs line', () => held(['docs/README.md'], 'l-docs'))

  it.effect('holds a line that only touches a similar-looking name', () => held(['apps/web/artifacts.md'], 'l-docs'))

  it.effect('is the rule land-line.sh consults at its capture hold, not a second copy', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
      const wiring = yield* fs.readFileString(path.join(repoRoot, 'tooling/land-line/land-line.sh'))
      assert.include(wiring, 'capture-hold.sh', 'land-line.sh runs this rule at its capture hold')
      assert.include(wiring, 'STALE captures, but this line repairs them', 'a repair line says why it passed the hold')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
