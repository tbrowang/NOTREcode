import { Kernel } from '@notrecode/kernel'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { InvalidTrigger, type SourceEvent, SourceFailed, type TriggerSource } from '../contracts.ts'
import { Durations } from '../duration.ts'
import { triggerSource } from '../source.ts'

const Config = Schema.Struct({
  bookmark: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  every: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})
const Verdict = Schema.Struct({ bookmark: Schema.String, verdict: Schema.String, sha: Schema.NullOr(Schema.String), gate: Schema.NullOr(Schema.String) })
const decodeHistory = Schema.decodeUnknownEffect(Schema.Struct({ total: Schema.Int, rows: Schema.Array(Verdict) }))
const hint =
  'Enable integration-queue and set integration-queue.fleet.queue and integration-queue.fleet.ledger to the fleet files; the Fleet landing queue panel lists the verdicts.'
const history = (bookmark: string, limit: number) =>
  Kernel.use(kernel => kernel.invokeEncoded('landing.history', { bookmark, limit }).pipe(Effect.flatMap(decodeHistory)))

// Snapshot before saving, not when the supervisor first sees the trigger: a verdict can arrive between those two calls.
export const armLanding = (source: TriggerSource) =>
  Effect.gen(function* () {
    const config = yield* Schema.decodeUnknownEffect(Config)(source.config)
    const baseline = yield* history(config.bookmark, 1)
    return { type: 'landing', config: { bookmark: config.bookmark, every: config.every ?? '30s', after: baseline.total } }
  }).pipe(Effect.mapError(() => new InvalidTrigger({ message: 'Cannot read the fleet landing ledger.', hint })))

export const landingSource = triggerSource({
  type: 'landing',
  description: 'A fleet bookmark was pushed or refused. Checks landing.history every 30 seconds by default.',
  config: Config,
  eventData: Verdict,
  validate: (config: typeof Config.Type) => ((Durations.parse(config.every ?? '30s') ?? 0) < 1000 ? 'Use an interval of at least 1s.' : null),
  describe: config => ({ summary: `landing verdict for ${config.bookmark}`, once: true }),
  events: (config, context) => {
    const interval = Duration.millis(Durations.parse(config.every ?? '30s') ?? 30_000)
    const after = typeof context.cursor === 'number' ? context.cursor : config.after
    return Stream.paginate({ after, first: true }, state =>
      Effect.gen(function* () {
        if (!state.first) yield* Effect.sleep(interval)
        const page = yield* history(config.bookmark, 200).pipe(
          Effect.mapError(() => new SourceFailed({ type: 'landing', message: 'Cannot read landing.history.', hint })),
        )
        const events: Array<SourceEvent> = []
        for (const [index, row] of page.rows.entries()) {
          const cursor = page.total - index
          if (cursor <= (state.after ?? page.total)) break
          if (row.bookmark !== config.bookmark || (row.verdict !== 'pushed' && row.verdict !== 'refused')) continue
          events.unshift({
            key: `landing:${row.bookmark}:${cursor}`,
            subject: null,
            summary: `${row.bookmark} ${row.verdict} ${row.sha ?? row.gate ?? ''}`.trim(),
            data: row,
            cursor,
          })
        }
        return [events, Option.some({ after: page.total, first: false })] as const
      }),
    )
  },
})
