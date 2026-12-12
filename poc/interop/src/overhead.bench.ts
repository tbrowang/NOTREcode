import { Array, Effect } from 'effect'
import { type KernelShape, makeKernel } from '@notrecode/kernel'
import { notesPlugin, textSlugify } from './contracts.ts'
import { pyTextPlugin } from './python-plugins.ts'

const perCallUs = (kernel: KernelShape, options: { readonly calls: number; readonly concurrency: number }) =>
  Effect.gen(function* () {
    const inputs = Array.makeBy(options.calls, index => ({ text: `Note number ${index}` }))
    const started = performance.now()
    yield* Effect.forEach(inputs, input => kernel.invoke(textSlugify, input), { concurrency: options.concurrency, discard: true })
    return Math.round((((performance.now() - started) * 1000) / options.calls) * 10) / 10
  })

/** Same operation, same kernel, same input: the only difference is whether `text.slugify` runs in TS or in a Python process. */
export const measureOverhead = (options: { readonly calls: number }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const native = yield* makeKernel([notesPlugin])
      const python = yield* makeKernel([notesPlugin, pyTextPlugin()])
      yield* perCallUs(native, { calls: 200, concurrency: 1 })
      yield* perCallUs(python, { calls: 200, concurrency: 1 })
      const nativeSequentialUs = yield* perCallUs(native, { calls: options.calls, concurrency: 1 })
      const pythonSequentialUs = yield* perCallUs(python, { calls: options.calls, concurrency: 1 })
      const nativeConcurrentUs = yield* perCallUs(native, { calls: options.calls, concurrency: 16 })
      const pythonConcurrentUs = yield* perCallUs(python, { calls: options.calls, concurrency: 16 })
      const reloadStarted = performance.now()
      yield* python.reload([notesPlugin, pyTextPlugin({ version: '1.0.1' })])
      const reloadMs = Math.round((performance.now() - reloadStarted) * 10) / 10
      return {
        calls: options.calls,
        nativeSequentialUs,
        pythonSequentialUs,
        stdioOverheadUs: Math.round((pythonSequentialUs - nativeSequentialUs) * 10) / 10,
        nativeConcurrentUs,
        pythonConcurrentUs,
        reloadMs,
      }
    }),
  )
