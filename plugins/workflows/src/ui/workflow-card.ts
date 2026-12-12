import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { stepTrail } from '@notrecode/web-plugin/step-trail'
import { Effect, Option, Schema } from 'effect'
import { WorkflowRunInput, WorkflowRunOutput, WorkflowStepState } from '../contracts.ts'

// DSH's workflow transcript card (owner capture, 2026-12-12): one linked member per row, without the nested run group.
const Member = Schema.Struct({
  id: Schema.String,
  state: Schema.Union([WorkflowStepState, Schema.Literal('pending')]),
  thread: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
})
const Members = Schema.Array(Member)
const resultOf = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowRunOutput))
const inputOf = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowRunInput))

// Only the final result records individual outcomes. A dependency or concurrency limit may hold any member back.
export const workflowSnapshot = (params: Readonly<Record<string, string>>) => {
  const input = Option.getOrUndefined(inputOf(params['input'] ?? ''))
  const title = input?.steps[0].prompt.split('\n')[0]?.trim() || 'Workflow'
  if (params['isError'] === 'true') return { title, members: [] }
  const output = params['output'] ?? ''
  const members: typeof Members.Type =
    output !== ''
      ? (Option.getOrUndefined(resultOf(output))?.steps.map(step => ({ id: step.id, state: step.state, thread: step.thread, reason: step.reason })) ?? [])
      : (input?.steps.map(step => ({ id: step.id, state: 'pending', thread: null, reason: null })) ?? [])
  return { title, members }
}

export const WorkflowMessage = UiSchema.TaggedEnum({ Loaded: { title: Schema.String, members: Members }, Opened: { threadId: Schema.String }, Toggled: {} })
export class ReadWorkflow extends Command.Service<ReadWorkflow>()('workflow-card/Read', { args: {}, success: WorkflowMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(WorkflowMessage.Loaded(workflowSnapshot(params)))
    }),
  )
}

const styles = {
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '28px',
    paddingInline: 0.5,
    borderRadius: 'sm',
    fontSize: 'sm',
    lineHeight: 'snug',
    phone: { minHeight: '32px' },
  }),
  heading: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1,
    minHeight: '32px',
    borderRadius: 'sm',
    backgroundColor: 'bg-hover',
    fontSize: 'sm',
    fontFamily: 'sans',
    phone: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', paddingBlock: 0.5 },
  }),
  title: css.class({ minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontWeight: 'medium', color: 'fg' }),
  count: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs' }),
  aggregate: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    marginInlineStart: 'auto',
    flex: 'none',
    fontSize: 'xs',
    fontWeight: 'medium',
    fontVariantNumeric: 'tabular-nums',
    phone: { gridColumn: '1 / -1', marginInlineStart: 0 },
  }),
  link: css.class({
    width: '100%',
    fontFamily: 'sans',
    textAlign: 'start',
    backgroundColor: 'transparent',
    border: 0,
    cursor: 'pointer',
    color: 'accent-ink',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  quiet: css.class({ color: 'fg-muted' }),
  failed: css.class({ color: 'danger-ink' }),
  status: css.class({ flex: 'none', fontSize: 'xs' }),
}
const words = { done: 'Done', failed: 'Failed', skipped: 'Skipped', pending: 'Awaiting result' }
const glyph = {
  done: `${stepTrail.glyph.completed} ${stepTrail.done}`,
  failed: `${stepTrail.glyph.failed} ${styles.failed}`,
  skipped: `${stepTrail.glyph.skipped} ${stepTrail.pending}`,
  pending: `${stepTrail.glyph.pending} ${stepTrail.pending}`,
}
const limit = 6
export const WorkflowCardNoDeps = Html.component({
  name: 'WorkflowCard',
  model: Schema.Struct({ title: Schema.String, members: Members, open: Schema.Boolean }),
  message: WorkflowMessage,
  events: IslandEvents,
}).make({
  init: $ => $.set({ title: '', members: [], open: false }).run(ReadWorkflow.make()),
  update: {
    Loaded: ($, { title, members }) => $.evolve({ title, members }),
    Opened: ($, { threadId }) => $.emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId } })),
    Toggled: $ => $.evolve({ open: !$.model.open }),
  },
  view: (h, model) => {
    const members = model.members
    if (members.length === 0) return h.span.attr('hidden', '')
    const failure = members.findIndex(member => member.state === 'failed')
    const failed = members.filter(member => member.state === 'failed').length
    const running = members.some(member => member.state === 'pending')
    const total = String(members.length)
    const summary = failed > 0 ? `Failed ${String(failed)} of ${total}` : running ? 'Running' : 'Done'
    const start = model.open ? 0 : Math.max(0, Math.min(failure - 2, members.length - limit))
    const visible = model.open ? members : members.slice(start, start + limit)
    return h.div
      .class(stepTrail.card)
      .attr('data-workflow', 'card')
      .children(
        h.div.class(styles.heading).children(
          h.span.class(styles.title).attr('data-tip', model.title).children(model.title),
          h.span.class(styles.count).children(`· ${total} ${members.length === 1 ? 'member' : 'members'}`),
          h.span.class(`${styles.aggregate} ${failed > 0 ? styles.failed : styles.quiet}`).children(
            h
              .span()
              .class(failed > 0 ? glyph.failed : running ? stepTrail.glyph.in_progress : glyph.done)
              .attr('aria-hidden', 'true'),
            summary,
          ),
        ),
        h.ul
          .class(stepTrail.list)
          .attr('aria-label', 'Workflow members')
          .children(
            ...visible.map((member, index) => {
              const name = `${member.id}, ${words[member.state]}`
              const content = [
                h.span().class(glyph[member.state]).attr('aria-hidden', 'true'),
                h.span.class(stepTrail.label).children(member.id),
                h.span.class(`${styles.status} ${member.state === 'failed' ? styles.failed : styles.quiet}`).children(words[member.state]),
              ]
              return h.li
                .key(String(start + index))
                .attr('data-status', member.state)
                .attr('data-tip', member.reason ?? undefined)
                .children(
                  member.thread === null
                    ? h.div.class(`${styles.row} ${styles.quiet}`).children(...content)
                    : Button(h, { onPress: WorkflowMessage.Opened({ threadId: member.thread }) })
                        .class(`${styles.row} ${styles.link}`)
                        .attr('aria-label', `Open thread: ${name}`)
                        .children(...content),
                )
            }),
          ),
        members.length <= limit
          ? []
          : Button(h, { onPress: WorkflowMessage.Toggled() })
              .class(stepTrail.control)
              .attr('aria-expanded', String(model.open))
              .children(model.open ? 'Show fewer members' : `Show all ${String(members.length)} members`),
      )
  },
})
export default { component: WorkflowCardNoDeps.pipe(Component.provide([ReadWorkflow.layer], { local: true })), events: IslandEvents } satisfies IslandModule
