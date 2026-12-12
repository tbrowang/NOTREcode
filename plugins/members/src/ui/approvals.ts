import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Layer, Schema } from 'effect'
import { ApprovalPolicy, ThreadAccess, threadsAccess, threadsApprovalsSet } from '../contracts.ts'

/**
 * Who needs approval (owner round 40 council, D39): whose agent changes in this thread wait for the owner, as a setting of
 * the conversation rather than a row of Share. A thread panel, so the thread menu lists it with the thread's other
 * settings (Approval mode beside it). Picking writes at once, as a settings switch; Nobody, which lets everyone's agent
 * change files and run commands unasked, asks first. Anyone who may not manage the thread reads it without a control.
 */

const choices = [
  { policy: 'everyone', label: 'Everyone but the owner', hint: 'An agent’s file change or command in anyone else’s turn waits for the owner.' },
  { policy: 'by-role', label: 'People who cannot approve', hint: 'Someone given the right to approve runs their own turns unasked.' },
  { policy: 'nobody', label: 'Nobody', hint: 'Everyone’s agent changes files and runs commands as the owner’s does.' },
] as const satisfies ReadonlyArray<{ readonly policy: ApprovalPolicy; readonly label: string; readonly hint: string }>

export const ApprovalsMessage = UiSchema.TaggedEnum({
  Loaded: { access: ThreadAccess },
  Picked: { policy: ApprovalPolicy },
  Confirmed: {},
  Cancelled: {},
  Failed: { message: Schema.String },
})
type ApprovalsMessage = typeof ApprovalsMessage.Type

/** The panel's thread: who may manage it and its policy. */
export class LoadApprovals extends Command.Service<LoadApprovals>()('members/LoadApprovals', { args: {}, success: ApprovalsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams)['threadId'] ?? ''
      return () =>
        thread === ''
          ? Effect.succeed(ApprovalsMessage.Failed({ message: 'Open this from a thread’s menu: it sets who needs approval in that thread.' }))
          : client.invoke(threadsAccess, { thread }).pipe(
              Effect.match({
                onSuccess: access => ApprovalsMessage.Loaded({ access }),
                onFailure: error => ApprovalsMessage.Failed({ message: `${describeError(error)}. Reopen the panel to retry.` }),
              }),
            )
    }),
  )
}

/** `threads.approvals.set`: answers with the thread's access, so the panel draws what the server now holds. */
export class SetApprovals extends Command.Service<SetApprovals>()('members/SetApprovals', {
  args: { thread: Schema.String, policy: ApprovalPolicy },
  success: ApprovalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, policy }: { readonly thread: string; readonly policy: ApprovalPolicy }) =>
        client.invoke(threadsApprovalsSet, { thread, policy }).pipe(
          Effect.match({
            onSuccess: access => ApprovalsMessage.Loaded({ access }),
            onFailure: error => ApprovalsMessage.Failed({ message: `${describeError(error)}. Try again.` }),
          }),
        )
    }),
  )
}

/** Nobody asks first, in the page dialog: every agent in the thread then writes unasked. */
export class AskApprovals extends Command.Service<AskApprovals>()('members/AskApprovals', { args: {}, success: ApprovalsMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return () =>
        askPerson<ApprovalsMessage>(dialogs, {
          plugin: 'members',
          title: 'Let everyone’s agent run unasked?',
          body: 'Agents in other people’s turns will change files and run commands in this thread without waiting for you.',
          confirmLabel: 'Nobody needs approval',
          tone: 'danger',
          yes: ApprovalsMessage.Confirmed(),
          no: ApprovalsMessage.Cancelled(),
          busy: message => ApprovalsMessage.Failed({ message }),
        })
    }),
  )
}

const styles = {
  choices: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  choice: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0.25,
    minHeight: '44px',
    height: 'auto',
    paddingBlock: 1.25,
    paddingInline: 1.5,
    textAlign: 'start',
    whiteSpace: 'normal',
    // The picked policy: the accent edge, as a selected radio card (Linear's and GitHub's settings), from `aria-pressed`.
    '&[aria-pressed="true"]': { backgroundColor: 'accent-subtle', borderColor: 'accent' },
  }),
  label: css.class({ maxWidth: '100%', fontWeight: 'medium', fontSize: 'sm', whiteSpace: 'normal' }),
  hint: css.class({ maxWidth: '100%', color: 'fg-muted', fontSize: 'sm', whiteSpace: 'normal' }),
}

const Model = Schema.Struct({ access: Schema.NullOr(ThreadAccess), pending: Schema.NullOr(ApprovalPolicy), busy: Schema.Boolean, error: Schema.String })

const header = { title: 'Who needs approval', subtitle: 'Whose agent changes in this thread wait for the owner.' }

/** The panel without services: what a scene test drives. */
export const approvalsComponent = Html.component({ name: 'ThreadApprovals', model: Model, message: ApprovalsMessage, events: IslandEvents }).make({
  init: $ => $.set({ access: null, pending: null, busy: false, error: '' }).run(LoadApprovals.make()),
  update: {
    Loaded: ($, { access }) => $.evolve({ access, pending: null, busy: false, error: '' }),
    Picked: ($, { policy }) => {
      const access = $.model.access
      if (access === null || $.model.busy || policy === access.approvals) return $
      if (policy === 'nobody') return $.evolve({ pending: policy, error: '' }).run(AskApprovals.make())
      return $.evolve({ busy: true, error: '' }).run(SetApprovals.make({ thread: access.thread, policy }))
    },
    Confirmed: $ => {
      const access = $.model.access
      if (access === null || $.model.pending === null) return $
      return $.evolve({ busy: true, pending: null }).run(SetApprovals.make({ thread: access.thread, policy: $.model.pending }))
    },
    Cancelled: $ => $.evolve({ pending: null }),
    Failed: ($, { message }) => $.evolve({ busy: false, pending: null, error: message }),
  },
  view: (h, model) => {
    const access = model.access
    const chosen = choices.find(choice => choice.policy === access?.approvals)
    return h.section
      .attr('data-panel-page', '')
      .attr('data-approvals', access === null ? 'loading' : access.rights.includes('manage') ? 'manage' : 'read-only')
      .attr('aria-busy', String(model.busy))
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, header),
        model.error !== '' && h.p.attr('role', 'alert').class(panelClasses.error).children(model.error),
        !(access === null || chosen === undefined) &&
          (!access.rights.includes('manage')
            ? h.p.class(panelClasses.note).children(`${chosen.label}: ${chosen.hint} Only someone who manages the thread changes it.`)
            : h.div
                .attr('role', 'group')
                .attr('aria-label', header.title)
                .class(styles.choices)
                .children(
                  ...choices.map(choice =>
                    h.button
                      .key(choice.policy)
                      .attr('type', 'button')
                      .attr('data-approvals-choice', choice.policy)
                      .attr('aria-pressed', String(access.approvals === choice.policy))
                      .disabled(model.busy)
                      .class(classes(buttonClasses.secondarySm, styles.choice))
                      .on('click', ApprovalsMessage.Picked({ policy: choice.policy }))
                      .children(h.span.class(styles.label).children(choice.label), h.span.class(styles.hint).children(choice.hint)),
                  ),
                )),
      )
  },
})

export default {
  component: approvalsComponent.pipe(
    Component.provide([LoadApprovals.layer, SetApprovals.layer, AskApprovals.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
  ),
  events: IslandEvents,
} satisfies IslandModule
