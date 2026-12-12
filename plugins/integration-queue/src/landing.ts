import { type Contribution, contribute } from '@notrecode/kernel'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Context, Effect, FileSystem, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import {
  type LandingFleet,
  LandingNotFound,
  landingDrop,
  landingEnqueue,
  landingHistory,
  landingQueue,
  landingReorder,
  LandingQueueBusy,
  LandingQueueUnavailable,
  LandingWriteFailed,
} from './contracts.ts'
import { LandingQueueFiles } from './landing-fleet.ts'

/**
 * The fleet landing queue, read from the files the shell consumer owns and written under the same lock it pops with.
 * One concern, one system: there is no second queue here. `tooling/land-queue/landq.sh` still runs the batches and pushes;
 * this module makes its queue visible and drivable from NOTREcode, and every write goes through the file and the
 * `.qadd.lock` folder the scripts already use, so a pop and an append never disagree.
 */

/** Where the queue's files are, and what to run to append a line: the plugin's decoded `fleet` option. */
interface LandingDeps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly fleet: LandingFleet | undefined
  readonly spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>
}

type Line = { readonly id: string; readonly bookmark: string }

const lockName = '.qadd.lock'
const tmpSuffix = '.tmp-notrecode'
const retries = 10

const unsetHint =
  'Set `integration-queue.fleet.queue` and `integration-queue.fleet.ledger` to the fleet files’ absolute paths (Settings › Config, or `notre config set integration-queue.fleet.queue \'"/path/to/land-queue.txt"\'`).'

const unset = () => new LandingQueueUnavailable({ message: 'the fleet landing queue is not configured', hint: unsetHint })

/** The decoded fleet paths, or the one refusal that says how to point the plugin at them. */
const fleetOf = (deps: LandingDeps) => (deps.fleet === undefined ? Effect.fail(unset()) : Effect.succeed(deps.fleet))

/** One of the queue's files as text; a missing or unreadable one is a refusal that names the setting, never an empty read. */
const readFile = (deps: LandingDeps, file: string, what: 'queue' | 'ledger') =>
  deps.fs.readFileString(file).pipe(
    Effect.mapError(
      () =>
        new LandingQueueUnavailable({
          message: `the queue’s ${what} could not be read at ${file}`,
          hint: `Point \`integration-queue.fleet.${what}\` at the file the fleet writes, or check that this host can read it. ${unsetHint}`,
        }),
    ),
  )

/** The queue as it now stands: what every read and every write answers, so a caller sees the file it just changed. */
const entriesNow = Effect.fn('fleet queue read')(function* (deps: LandingDeps) {
  const fleet = yield* fleetOf(deps)
  const [queue, ledger] = yield* Effect.all([readFile(deps, fleet.queue, 'queue'), readFile(deps, fleet.ledger, 'ledger')], { concurrency: 2 })
  return LandingQueueFiles.queueEntries({ queue, ledger })
})

/** Takes the queue folder's lock the way `qadd` does (`mkdir`), retrying briefly; the caller always gives it back. */
const acquireLock = (deps: LandingDeps, lock: string) => {
  const attempt = (left: number): Effect.Effect<void, LandingQueueBusy> =>
    Effect.result(deps.fs.makeDirectory(lock)).pipe(
      Effect.flatMap(result =>
        result._tag === 'Success'
          ? Effect.void
          : left <= 0
            ? Effect.fail(
                new LandingQueueBusy({
                  message: `the queue lock ${lock} is held`,
                  hint: 'The lead’s `qadd` or `land-runner` is popping or appending a line; retry in a moment (`notre landing queue` reads it without the lock).',
                }),
              )
            : Effect.sleep('100 millis').pipe(Effect.andThen(attempt(left - 1))),
      ),
    )
  return attempt(retries)
}

/** Runs one edit under the lock, writing a temp file in the queue's folder and renaming it over the queue. */
const editQueue = Effect.fn('fleet queue write')(function* (
  deps: LandingDeps,
  write: {
    /** The lines the file should hold after the write, in order. */
    readonly next: (lines: ReadonlyArray<Line>) => ReadonlyArray<Line>
    /** Refuses before any write when the file does not hold what the write names. */
    readonly require?: (lines: ReadonlyArray<Line>) => LandingNotFound | null
  },
) {
  const fleet = yield* fleetOf(deps)
  const lock = deps.path.join(deps.path.dirname(fleet.queue), lockName)
  return yield* Effect.acquireUseRelease(
    acquireLock(deps, lock),
    () =>
      Effect.gen(function* () {
        const lines = LandingQueueFiles.parseQueue(yield* readFile(deps, fleet.queue, 'queue'))
        const refused = write.require?.(lines) ?? null
        if (refused !== null) return yield* Effect.fail(refused)
        const temp = `${fleet.queue}${tmpSuffix}`
        yield* deps.fs.writeFileString(temp, LandingQueueFiles.serializeQueue(write.next(lines))).pipe(Effect.mapError(ioFailure(fleet.queue)))
        yield* deps.fs.rename(temp, fleet.queue).pipe(Effect.mapError(ioFailure(fleet.queue)))
        return yield* entriesNow(deps)
      }),
    () => deps.fs.remove(lock, { recursive: true }).pipe(Effect.ignore),
  )
})

const ioFailure = (file: string) => (error: { readonly message: string }) =>
  new LandingWriteFailed({
    message: `the queue file ${file} could not be written: ${error.message}`,
    hint: 'Check that this host can write the queue’s folder, then retry; nothing was changed.',
  })

const requireBookmark =
  (bookmark: string, before?: string) =>
  (lines: ReadonlyArray<Line>): LandingNotFound | null => {
    const missing = (want: string) =>
      new LandingNotFound({
        bookmark: want,
        message: `${want} is not in the fleet landing queue`,
        hint: 'Run `notre landing queue` to see the lines it holds; enqueue with `notre landing enqueue <id12> <bookmark>`.',
      })
    if (!lines.some(line => line.bookmark === bookmark)) return missing(bookmark)
    if (before !== undefined && !lines.some(line => line.bookmark === before)) return missing(before)
    return null
  }

/** Moves `bookmark` in front of `before` (or first), leaving every other line where it was. */
const moveLine =
  (bookmark: string, before?: string) =>
  (lines: ReadonlyArray<Line>): ReadonlyArray<Line> => {
    const moving = lines.find(line => line.bookmark === bookmark)
    if (moving === undefined) return lines
    const rest = lines.filter(line => line.bookmark !== bookmark)
    if (before === undefined) return [moving, ...rest]
    const at = rest.findIndex(line => line.bookmark === before)
    return [...rest.slice(0, at), moving, ...rest.slice(at)]
  }

/** The script that owns the enqueue's precheck and refusals: the configured one, else `qadd.sh` beside the queue. */
const qaddOf = (deps: LandingDeps, fleet: LandingFleet) => fleet.qadd ?? deps.path.join(deps.path.dirname(fleet.queue), 'qadd.sh')

/** Appends a line through `qadd.sh`, the one implementation of the precheck and of the enqueue's refusals. */
const enqueueViaQadd = Effect.fn('fleet queue enqueue')(function* (deps: LandingDeps, input: { readonly id: string; readonly bookmark: string }) {
  const fleet = yield* fleetOf(deps)
  if (fleet.repo === undefined)
    return yield* Effect.fail(
      new LandingQueueUnavailable({
        message: 'enqueueing needs the checkout qadd reads',
        hint: 'Set `integration-queue.fleet.repo` to the absolute path of the jj checkout qadd resolves commits in.',
      }),
    )
  const script = qaddOf(deps, fleet)
  const present = yield* deps.fs.exists(script).pipe(Effect.orElseSucceed(() => false))
  if (!present)
    return yield* Effect.fail(
      new LandingQueueUnavailable({
        message: `the enqueue script ${script} is not on this host`,
        hint: 'Point `integration-queue.fleet.qadd` at the fleet’s `qadd.sh`, or queue the line with `bash /path/to/qadd.sh <id12> <bookmark>`.',
      }),
    )
  const ran = yield* captureProcess({
    command: 'bash',
    args: [script, input.id, input.bookmark],
    // The script reads these two exactly as a person's shell would: the file it edits, and the checkout it validates.
    env: { QADD_QUEUE: fleet.queue, QADD_JJ_REPO: fleet.repo },
    timeout: '10 minutes',
    maxBytes: 256 * 1024,
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, deps.spawner),
    Effect.mapError(
      error => new LandingWriteFailed({ message: `qadd could not run: ${error.message}`, hint: 'Check that `bash` answers in a shell here, then retry.' }),
    ),
  )
  if (ran.timedOut)
    return yield* Effect.fail(
      new LandingWriteFailed({ message: 'qadd did not finish in 10 minutes', hint: 'Run `bash qadd.sh <id12> <bookmark>` in a shell to see where it stops.' }),
    )
  if (ran.exitCode !== 0)
    return yield* Effect.fail(
      new LandingWriteFailed({
        message: (ran.stderr.trim() === '' ? ran.stdout : ran.stderr).trim(),
        hint: 'qadd refused the line and appended nothing: fix what it names (the commit, a wip title, a conflict, a red precheck) and enqueue again.',
      }),
    )
  const entries = yield* entriesNow(deps)
  if (!entries.some(entry => entry.bookmark === input.bookmark))
    return yield* Effect.fail(
      new LandingWriteFailed({
        message: `qadd reported success but ${fleet.queue} does not hold ${input.bookmark}`,
        hint: 'Check that the script edits `QADD_QUEUE`, which notrecode sets to `integration-queue.fleet.queue`.',
      }),
    )
  return entries
})

export const landingContributions = (deps: LandingDeps): ReadonlyArray<Contribution> => [
  contribute(landingQueue).impl({ name: 'fleet-files', run: () => entriesNow(deps) }),
  contribute(landingHistory).impl({
    name: 'fleet-ledger',
    run: input =>
      Effect.gen(function* () {
        const fleet = yield* fleetOf(deps)
        const ledger = yield* readFile(deps, fleet.ledger, 'ledger')
        return LandingQueueFiles.historyRows({ ledger, limit: input.limit ?? 20, bookmark: input.bookmark })
      }),
  }),
  contribute(landingEnqueue).impl({ name: 'qadd', run: input => enqueueViaQadd(deps, input) }),
  contribute(landingReorder).impl({
    name: 'file',
    run: input => editQueue(deps, { next: moveLine(input.bookmark, input.before), require: requireBookmark(input.bookmark, input.before) }),
  }),
  contribute(landingDrop).impl({
    name: 'file',
    run: input =>
      editQueue(deps, {
        next: lines => lines.filter(line => line.bookmark !== input.bookmark),
        require: requireBookmark(input.bookmark),
      }),
  }),
]
