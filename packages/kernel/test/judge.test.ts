import { assert, describe, it } from '@effect/vitest'
import { Effect, Ref, Schema } from 'effect'
import { contribute, Verdict } from '../src/contribution.ts'
import { withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { OnlyJudged } from '../src/kernel-service.ts'
import { defineOperation } from '../src/operation.ts'
import { definePlugin } from '../src/plugin.ts'
import { DecisionLog } from '../src/explain.ts'

const write = defineOperation({ id: 'files.write', kind: 'mutation', input: Schema.Struct({ size: Schema.FiniteFromString }), output: Schema.Finite })
const agent = withInvocation({ participant: { id: 'agent:a', kind: 'agent' }, scope: {}, correlationId: 'c-1' })

const files = (ran: Ref.Ref<ReadonlyArray<string>>) => {
  const mark = (step: string) => Ref.update(ran, steps => [...steps, step])
  return definePlugin({
    id: 'files',
    version: '1',
    operations: [write],
    setup: Effect.succeed([
      contribute(write).admit({
        name: 'agents',
        match: { participant: 'agent' },
        guard: input =>
          Effect.gen(function* () {
            yield* mark(`guard, only judged: ${yield* OnlyJudged}`)

            return input.size > 10 ? Verdict.deny('too large') : Verdict.ask('agents ask')
          }),
      }),
      contribute(write).prepare({ name: 'prepare', map: input => Effect.as(mark('prepare'), input) }),
      contribute(write).observe({ name: 'observe', tap: () => mark('observe') }),
      contribute(write).impl({ name: 'impl', run: input => Effect.as(mark('impl'), input.size) }),
    ]),
  })
}

describe('judging a call without making it', () => {
  it.live('answers what the guards answer that caller, and runs nothing but them', () =>
    Effect.gen(function* () {
      const ran = yield* Ref.make<ReadonlyArray<string>>([])
      const recorded = yield* Ref.make(0)
      const kernel = yield* makeKernel([files(ran)])
      const judge = (size: string) =>
        kernel.judge(write.id, { size }).pipe(Effect.provideService(DecisionLog, { record: () => Effect.runSync(Ref.update(recorded, count => count + 1)) }))

      assert.deepStrictEqual(yield* judge('2').pipe(agent), { verdict: Verdict.ask('agents ask'), by: 'files/agents' })
      assert.deepStrictEqual(yield* judge('20').pipe(agent), { verdict: Verdict.deny('too large'), by: 'files/agents' })
      assert.deepStrictEqual(yield* judge('2'), { verdict: Verdict.allow }, 'a person has no guard here')
      assert.deepStrictEqual(yield* Ref.get(ran), ['guard, only judged: true', 'guard, only judged: true'])
      assert.strictEqual(yield* Ref.get(recorded), 0, 'no decision is recorded')
      assert.strictEqual((yield* Effect.flip(kernel.judge(write.id, { size: 2 })))._tag, 'InvalidInput')
      assert.strictEqual((yield* Effect.flip(kernel.judge('files.none', {})))._tag, 'ResolutionError')

      yield* Effect.flip(kernel.invoke(write, { size: 2 }).pipe(agent))
      assert.include(yield* Ref.get(ran), 'guard, only judged: false', 'a real call says so to its guards')
    }),
  )
})
