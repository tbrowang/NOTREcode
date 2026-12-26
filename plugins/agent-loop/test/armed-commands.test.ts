import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ScriptedStep } from '@notrecode/models'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsApprove, runsGet, runsReject } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema, type Scope, Stream } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A trigger that holds a command asks what running that command asks (`shell.run`), once, when an agent arms it: the
 * same mode, the same kept approvals, and the card says that it runs again and again.
 */

const tools = ['wake.me', 'triggers.create', 'triggers.update', 'shell.run']
const agents = [{ id: 'default', model: 'scripted/default', tools, approvalMode: 'inherit' as const }]

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: text })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

const Armed = Schema.Array(
  Schema.Struct({ id: Schema.String, name: Schema.String, source: Schema.Struct({ type: Schema.String, config: Schema.Record(Schema.String, Schema.Json) }) }),
)
const armed = Effect.gen(function* () {
  const kernel = yield* Kernel

  return yield* Schema.decodeUnknownEffect(Armed)(yield* kernel.invokeEncoded('triggers.list', {}))
})

const pending = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const asked = (yield* kernel.invoke(runsGet, { runId })).pendingApproval

    return { key: asked?.key ?? '', reason: asked?.reason ?? '', tool: asked?.request?.tool ?? '' }
  })

const toolResults = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel

    return JSON.stringify(yield* kernel.invokeEncoded('messages.list', { thread: threadId, limit: 500 }))
  })

const calls = (name: string, params: typeof Schema.Json.Type): ScriptedStep => ({ toolCalls: [{ name, params }] })
const done: ScriptedStep = { text: ['done'] }
/** An action that asks nothing, so only the command counts. */
const listing = { _tag: 'Invoke', operation: 'threads.list', input: {} }
const polling = (command: string, id = 'poller', every = '5m') => ({
  id,
  name: 'poller',
  source: { type: 'poll', config: { command, every } },
  action: listing,
})

describe('a trigger that holds a command', () => {
  live('asks in the mode that asks before commands, by wake.me, triggers.create and triggers.update, and says it repeats', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [
            calls('wake_me', { on: 'poll', target: 'git status', every: '5m' }),
            calls('wake_me', { on: 'script', target: 'tail -f log' }),
            calls('triggers_create', polling('git fetch')),
            calls('triggers_update', { id: 'kept', source: { type: 'poll', config: { command: 'git log', every: '1h' } } }),
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          // A person arms one directly: they are the approver.
          yield* kernel.invokeEncoded('triggers.create', polling('git status', 'kept'))
          const cards = yield* Effect.forEach(['wake', 'follow', 'create', 'update'], name =>
            Effect.gen(function* () {
              const run = yield* kernel.invoke(agentRun, { threadId: yield* startThread(name), wait: true })
              assert.strictEqual(run.state, 'waitingApproval', name)

              return yield* pending(run.runId)
            }),
          )
          const [wake, follow, create, update] = cards.map(card => card.reason)
          assert.include(wake, 'this trigger runs this command again and again, every 5m, without asking again: git status')
          assert.include(follow, 'keeps this command running and acts on every line it prints, without asking again: tail -f log')
          assert.include(create, 'every 5m, without asking again: git fetch')
          assert.include(update, 'every 1h, without asking again: git log')
          assert.deepStrictEqual(
            (yield* armed).map(trigger => trigger.source.config['command']),
            ['git status'],
            'nothing is armed or changed before the yes',
          )
        }),
      )
    }),
  )

  live('a no arms nothing; a yes arms it, and it then runs and wakes the thread without another question', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const command = `echo ran >> ${dirs.file('ran.txt')}; wc -l < ${dirs.file('ran.txt')}`
      const wake = calls('wake_me', { on: 'poll', target: command, every: '1s' })
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [wake, done, wake, done, done, done, done, done],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refused = yield* kernel.invoke(agentRun, { threadId: yield* startThread('refused'), wait: true })
          const no = yield* kernel.invoke(runsReject, { runId: refused.runId, approval: (yield* pending(refused.runId)).key })
          assert.strictEqual(no.run.state, 'completed')
          assert.lengthOf(yield* armed, 0)
          assert.isFalse(yield* dirs.exists('ran.txt'), 'asking runs nothing')

          const threadId = yield* startThread('approved')
          const parked = yield* kernel.invoke(agentRun, { threadId, wait: true })
          const yes = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: (yield* pending(parked.runId)).key })
          assert.strictEqual(yes.run.state, 'completed')
          assert.lengthOf(yield* armed, 1)

          const fired = yield* kernel.streamEncoded('triggers.run', {}).pipe(
            Stream.map(fire => Schema.decodeUnknownSync(Schema.Struct({ outcome: Schema.String }))(fire)),
            Stream.runHead,
          )
          assert.strictEqual(fired._tag === 'Some' ? fired.value.outcome : 'none', 'fired')
          assert.include(yield* dirs.read('ran.txt'), 'ran')
        }),
      )
    }),
  )

  live('a mode that runs commands without asking arms one without asking, and a wake without a command never asks', () =>
    Effect.gen(function* () {
      const free = yield* scratch
      yield* session(
        {
          home: free.home,
          workspace: free.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'full-access' },
          turns: [
            calls('wake_me', { on: 'poll', target: 'git status' }),
            calls('triggers_create', polling('git fetch')),
            calls('triggers_update', { id: 'poller', source: { type: 'poll', config: { command: 'git log' } } }),
            done,
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(agentRun, { threadId: yield* startThread('free'), wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.deepStrictEqual((yield* armed).map(trigger => trigger.source.config['command']).toSorted(), ['git log', 'git status'])
        }),
      )
      const asking = yield* scratch
      yield* session(
        {
          home: asking.home,
          workspace: asking.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [calls('wake_me', { on: 'timer', target: '30m' }), done],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(agentRun, { threadId: yield* startThread('timer'), wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.lengthOf(yield* armed, 1)
        }),
      )
    }),
  )

  live('an edit that leaves the command alone does not ask', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [calls('triggers_update', { id: 'poller', name: 'renamed', source: { type: 'poll', config: { command: 'git fetch', every: '10m' } } }), done],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invokeEncoded('triggers.create', polling('git fetch'))
          const run = yield* kernel.invoke(agentRun, { threadId: yield* startThread('rename'), wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.deepStrictEqual(
            (yield* armed).map(trigger => [trigger.name, trigger.source.config['every']]),
            [['renamed', '10m']],
          )
        }),
      )
    }),
  )

  live('"Allow for this thread" given for a command covers arming one there, and in no other thread', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [
            calls('shell_run', { command: 'echo one' }),
            calls('wake_me', { on: 'poll', target: 'git status' }),
            done,
            calls('wake_me', { on: 'poll', target: 'git status' }),
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parked = yield* kernel.invoke(agentRun, { threadId: yield* startThread('commands'), wait: true })
          const yes = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: (yield* pending(parked.runId)).key, remember: 'thread' })
          assert.strictEqual(yes.run.state, 'completed')
          assert.lengthOf(yield* armed, 1)
          const other = yield* kernel.invoke(agentRun, { threadId: yield* startThread('another thread'), wait: true })
          assert.strictEqual(other.state, 'waitingApproval', 'another thread still asks')
        }),
      )
    }),
  )

  live('an agent that asks before every change: a kept yes to a wake is not one to a command', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools, approvalMode: 'ask' }] },
          turns: [
            calls('wake_me', { on: 'timer', target: '30m' }),
            calls('wake_me', { on: 'timer', target: '40m' }),
            calls('wake_me', { on: 'poll', target: 'git status', every: '5m' }),
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parked = yield* kernel.invoke(agentRun, { threadId: yield* startThread('wakes'), wait: true })
          const next = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: (yield* pending(parked.runId)).key, remember: 'thread' })
          assert.strictEqual(next.run.state, 'waitingApproval')
          assert.lengthOf(yield* armed, 2, 'the second timer ran on the kept yes')
          assert.include((yield* pending(parked.runId)).reason, 'every 5m, without asking again: git status')
        }),
      )
    }),
  )

  live('"Allow for this thread" given for arming a command covers arming another one there, and no command run', () =>
    Effect.gen(function* () {
      const arming = calls('wake_me', { on: 'poll', target: 'git status' })
      const askedAfterArming = (approvalMode: 'inherit' | 'ask', after: ScriptedStep) =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          return yield* session(
            {
              home: dirs.home,
              workspace: dirs.workspace,
              agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools, approvalMode }] },
              approvals: { defaultMode: 'ask' },
              turns: [arming, calls('wake_me', { on: 'poll', target: 'git fetch' }), after, done],
            },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const parked = yield* kernel.invoke(agentRun, { threadId: yield* startThread('arming'), wait: true })
              const first = yield* pending(parked.runId)
              assert.strictEqual(first.tool, 'wake.me')
              const next = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: first.key, remember: 'thread' })
              assert.lengthOf(yield* armed, 2, 'the second command was armed on the kept yes')
              assert.strictEqual(next.run.state, 'waitingApproval', 'the call after it asks')

              return (yield* pending(parked.runId)).tool
            }),
          )
        })
      const command = calls('shell_run', { command: 'echo one' })
      assert.strictEqual(yield* askedAfterArming('inherit', command), 'shell.run')
      assert.strictEqual(yield* askedAfterArming('ask', command), 'shell.run')
      assert.strictEqual(yield* askedAfterArming('ask', calls('wake_me', { on: 'timer', target: '30m' })), 'wake.me', 'a plain wake is another yes')
    }),
  )

  live('"Allow for this thread" given for arming a program covers another one there, and no command', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const program = (name: string) =>
        calls('triggers_create', { ...polling('git status', name), action: { _tag: 'Invoke', operation: 'codemode.run', input: { code: '1' } } })
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools, approvalMode: 'ask' }] },
          approvals: { defaultMode: 'full-access' },
          turns: [program('one'), program('two'), calls('wake_me', { on: 'poll', target: 'git log' }), done],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parked = yield* kernel.invoke(agentRun, { threadId: yield* startThread('programs'), wait: true })
          const next = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: (yield* pending(parked.runId)).key, remember: 'thread' })
          assert.strictEqual(next.run.state, 'waitingApproval')
          assert.deepStrictEqual((yield* armed).map(trigger => trigger.id).toSorted(), ['one', 'two'])
          assert.strictEqual((yield* pending(parked.runId)).tool, 'wake.me')
        }),
      )
    }),
  )

  live('the approval names a long command to its end, and marks where a line ends', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const long = `gh run list ${'--json databaseId,status,conclusion '.repeat(8)}| tail -1`
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [calls('wake_me', { on: 'poll', target: `${long} # the last run\ndate` })],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(agentRun, { threadId: yield* startThread('long'), wait: true })
          assert.include((yield* pending(run.runId)).reason, `without asking again: ${long} # the last run ⏎ date · shell.run runs (approval mode ask)`)
        }),
      )
    }),
  )

  live('an operation that would be stopped at each fire is refused when it is armed, with what to do instead', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const invoke = { _tag: 'Invoke', operation: 'shell.run', input: { command: 'git fetch' } }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents },
          approvals: { defaultMode: 'ask' },
          turns: [calls('triggers_create', { name: 'hourly', source: { type: 'timer', config: { every: '1h' } }, action: invoke }), done],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('invoke')
          const run = yield* kernel.invoke(agentRun, { threadId, wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.lengthOf(yield* armed, 0)
          assert.include(yield* toolResults(threadId), 'Nobody is asked when it fires')
        }),
      )
    }),
  )

  live('an agent of a command-line runtime: full access arms without asking, and asking names the command', () =>
    Effect.gen(function* () {
      const arm = (mode: 'ask' | 'full-access') =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          return yield* session(
            { home: dirs.home, workspace: dirs.workspace, approvals: { defaultMode: mode }, turns: [done] },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const threadId = yield* startThread('cli')
              const asCli = withInvocation({ participant: { id: 'mcp:claude', kind: 'mcp' }, scope: { thread: threadId }, correlationId: 'cli' })

              return yield* Effect.result(
                kernel.invokeEncoded('wake.me', { on: 'poll', target: 'git status', every: '5m', model: 'scripted/default' }).pipe(asCli),
              )
            }),
          )
        })
      assert.strictEqual((yield* arm('full-access'))._tag, 'Success')
      const asked = yield* arm('ask')
      const refusal = asked._tag === 'Failure' && asked.failure._tag === 'ApprovalRequired' ? asked.failure : undefined
      assert.strictEqual(refusal?.covers, 'shell.run')
      assert.include(refusal?.reason ?? '', 'this trigger runs this command again and again, every 5m, without asking again: git status')
    }),
  )

  live('a yes is for the exact call: a short thread id beside a command is refused, a whole one asks', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, approvals: { defaultMode: 'ask' }, turns: [done] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('short')
          const wake = (thread: string) =>
            Effect.flip(
              kernel
                .invokeEncoded('wake.me', { threadId: thread, on: 'poll', target: 'git status' })
                .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: threadId }, correlationId: 'short' })),
            )
          const short = yield* wake(threadId.slice(0, 13))
          assert.include(short._tag === 'OperationDenied' ? short.reason : short._tag, 'give the whole thread id')
          assert.strictEqual((yield* wake(threadId))._tag, 'ApprovalRequired')
        }),
      )
    }),
  )

  live('a trigger that is stored already keeps running after the mode starts to ask', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const command = `echo ran >> ${dirs.file('ran.txt')}; wc -l < ${dirs.file('ran.txt')}`
      const at = { home: dirs.home, workspace: dirs.workspace, agentLoop: { agents } }
      yield* session(
        { ...at, approvals: { defaultMode: 'full-access' }, turns: [calls('triggers_create', polling(command, 'poller', '1s')), done] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(agentRun, { threadId: yield* startThread('armed'), wait: true })
          assert.lengthOf(yield* armed, 1)
        }),
      )
      yield* session(
        { ...at, approvals: { defaultMode: 'ask' }, turns: [done] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fired = yield* kernel.streamEncoded('triggers.run', {}).pipe(
            Stream.map(fire => Schema.decodeUnknownSync(Schema.Struct({ outcome: Schema.String }))(fire)),
            Stream.runHead,
          )
          assert.strictEqual(fired._tag === 'Some' ? fired.value.outcome : 'none', 'fired')
        }),
      )
    }),
  )
})
