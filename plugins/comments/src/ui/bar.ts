import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { messagesList } from '@notrecode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Schema } from 'effect'
import { commentsAdd } from '../contracts.ts'

/**
 * The commenter's Comment bar (multiplayer M8, §8.1): in the composer's place, for a person who may comment but not
 * send to the agent (the panel's `reader` param is `comment`), one field that comments on the thread's latest message,
 * GitHub Mobile's sticky Comment bar. It replaces the shell's "View only" line (`core:reader`); with this plugin off a
 * commenter reads that line instead. The discussion lands on the message, where its count and popover show it.
 */

export const BarMessage = UiSchema.TaggedEnum({
  Configured: { threadId: Schema.String },
  Typed: { value: Schema.String },
  Sent: {},
  Posted: {},
  Failed: { message: Schema.String },
})
export type BarMessage = typeof BarMessage.Type

/** The bar's thread, read once from the slot's params. */
export class ConfigureBar extends Command.Service<ConfigureBar>()('comments/ConfigureBar', { args: {}, success: BarMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(BarMessage.Configured({ threadId: params['threadId'] ?? '' }))
    }),
  )
}

/** The latest message is read when the person sends, so a comment never anchors to one the bar drew earlier. */
export class PostComment extends Command.Service<PostComment>()('comments/PostComment', {
  args: { threadId: Schema.String, text: Schema.String },
  success: BarMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, text }) =>
        client.invoke(messagesList, { thread: threadId, order: 'desc', limit: 1 }).pipe(
          Effect.flatMap(page => {
            const latest = page.messages[0]
            return latest === undefined
              ? Effect.succeed<BarMessage>(BarMessage.Failed({ message: 'This thread has no message to comment on yet.' }))
              : client.invoke(commentsAdd, { thread: threadId, message: latest.id, text }).pipe(Effect.as<BarMessage>(BarMessage.Posted()))
          }),
          Effect.catch(error => Effect.succeed(BarMessage.Failed({ message: `${describeError(error)}. Try again.` }))),
        )
    }),
  )
}

const styles = {
  // The composer card's place and shape (the reader line's height, inset and corner), so the page does not move.
  bar: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'xl',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    _focusWithin: { borderColor: 'fg-subtle' },
  }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  icon: css.class({ flex: 'none', color: 'fg-subtle' }),
  field: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: '36px',
    paddingInline: 0.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _focus: { outline: 'none' },
    // 16 px keeps iOS from zooming the page when the field takes the keys.
    phone: { fontSize: 'md', minHeight: '44px' },
  }),
  send: css.class({ flex: 'none', phone: { minHeight: '44px' } }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs' }),
}

const Model = Schema.Struct({ threadId: Schema.String, draft: Schema.String, sending: Schema.Boolean, error: Schema.String })

/** The bar's state machine, without its services: what a scene test drives. */
export const commentBarComponent = Html.component({ name: 'CommentBar', model: Model, message: BarMessage, events: IslandEvents }).make({
  init: $ => $.set({ threadId: '', draft: '', sending: false, error: '' }).run(ConfigureBar.make()),
  update: {
    Configured: ($, { threadId }) => $.evolve({ threadId }),
    Typed: ($, { value }) => $.evolve({ draft: value }),
    Sent: $ => {
      const text = $.model.draft.trim()
      if (text === '' || $.model.sending || $.model.threadId === '') return $.evolve({})
      return $.evolve({ sending: true, error: '' }).run(PostComment.make({ threadId: $.model.threadId, text }))
    },
    Posted: $ => $.evolve({ sending: false, draft: '', error: '' }),
    Failed: ($, { message }) => $.evolve({ sending: false, error: message }),
  },
  view: (h, model) =>
    h.form
      .class(styles.bar)
      .attr('data-comment-bar', '')
      .attr('aria-label', 'Comment')
      .on('submit', BarMessage.Sent(), { preventDefault: true })
      .children(
        h.div.class(styles.row).children(
          h.span.class(`${iconMasks.chat} ${styles.icon}`).attr('aria-hidden', 'true'),
          h.input
            .class(styles.field)
            .attr('type', 'text')
            .attr('data-comment-bar', 'field')
            .attr('aria-label', 'Comment on the latest message')
            .attr('placeholder', 'Comment · people only')
            .attr('enterkeyhint', 'send')
            .value(model.draft)
            .on('input', ({ value }) => BarMessage.Typed({ value })),
          h.button
            .attr('type', 'submit')
            .class(`${buttonClasses.primarySm} ${styles.send}`)
            .attr('data-comment-bar', 'send')
            .attr('disabled', model.sending || model.draft.trim() === '' ? '' : undefined)
            .children('Comment'),
        ),
        model.error !== '' && h.p.class(styles.error).attr('data-comment-bar', 'error').attr('role', 'alert').children(model.error),
      ),
})

export default {
  component: commentBarComponent.pipe(Component.provide([ConfigureBar.layer, PostComment.layer], { local: true })),
  events: IslandEvents,
} satisfies IslandModule
