import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { describeError } from '@notrecode/web-plugin/errors'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { threadsGet, threadsList } from '@notrecode/threads/contracts'
import { Clock, Effect, Schema } from 'effect'
import { allThreadEvents, SubscriptionEntry, ThreadEvent, threadsMute, threadsSubscribe, threadsSubscriptions, threadsUnsubscribe } from '../contracts.ts'

/**
 * The Subscriptions panel (VISION collaboration §27), rebuilt after Linear's issue subscribers and GitHub's notification
 * subscriptions (docs/research/panels-r29b-2026-12-05.md): one thread's turn-end notices, both directions — the threads
 * it listens to, the threads listening to it — each row the other thread's title, whether it wakes, since when and how
 * it began. The thread is the one the panel was opened on (`threadId`), else the newest, and another is picked from a
 * searchable list, never a native select. An empty direction is one quiet line, and a thread with neither is one empty
 * state, never two empty boxes. Each row has the other thread's title, whether it wakes,
 * and the two things a person does to one: mute the wake (`threads.mute`) or stop it for good (`threads.unsubscribe`).
 * `threads.subscriptions` is the read; until now those were the CLI, the MCP tools and the TUI screen only.
 *
 * Opened from a thread's ⋯ (Subscriptions…, its `thread` param) it starts on that thread, the way Slack's channel menu
 * opens that channel's notification settings. "Hear another thread" subscribes the picked thread to one more
 * (`threads.subscribe`), with the events it hears as toggles: turns, questions, goals.
 *
 * It writes only behind a press a person makes: Mute/Unmute runs on the click, Stop asks for a second press because a
 * stopped subscription is gone — the panel's own confirmation, not a person's approval.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads and writes through the page's own connection, and the shell gives
 * it a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), loaded only when the panel is first opened.
 */

/** The threads the picker offers: the most recently updated ones, where a person looks for what they started. */
const threadWindow = 50

/** One thread the picker offers: its id for `threads.subscriptions`, its title for the person. */
const ThreadChoice = Schema.Struct({ id: Schema.String, title: Schema.String })

export const SubscriptionsMessage = UiSchema.TaggedEnum({
  /** The picker's threads, and the one the panel was opened on (`''`: the newest). */
  ThreadsLoaded: { threads: Schema.Array(ThreadChoice), opened: Schema.String },
  PickedThread: { id: Schema.String },
  ToggledPicker: {},
  TypedSearch: { value: Schema.String },
  /** `threads.subscriptions` of one thread: what it hears (`watching`) and who hears it (`watchers`). */
  Loaded: { thread: Schema.String, watching: Schema.Array(SubscriptionEntry), watchers: Schema.Array(SubscriptionEntry), now: Schema.optionalKey(Schema.Int) },
  ClickedMute: { subscriber: Schema.String, target: Schema.String, muted: Schema.Boolean },
  ClickedStop: { subscriber: Schema.String, target: Schema.String },
  /** A write landed: the panel reads the pair again, so a row shows the state it is in now. */
  Changed: {},
  PickedTarget: { id: Schema.String },
  ToggledEvent: { event: ThreadEvent },
  ClickedSubscribe: {},
  Failed: { message: Schema.String },
})

/** The threads the picker offers, newest first (`threads.list`); the panel opens on the first. */
export class LoadThreads extends Command.Service<LoadThreads>()('subscriptions-island/LoadThreads', {
  args: {},
  success: SubscriptionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const opened = (yield* IslandParams)['thread'] ?? ''
      // The thread a menu opened the panel on joins the picker when it is not among the newest.
      const withOpened = (threads: ReadonlyArray<typeof ThreadChoice.Type>) =>
        opened === '' || threads.some(thread => thread.id === opened)
          ? Effect.succeed(threads)
          : client.invoke(threadsGet, { thread: opened }).pipe(
              Effect.map(found => [{ id: opened, title: found.title }, ...threads]),
              Effect.orElseSucceed(() => threads),
            )
      return () =>
        client.invoke(threadsList, { limit: threadWindow }).pipe(
          Effect.flatMap(page => withOpened(page.threads.map(thread => ({ id: thread.id, title: thread.title })))),
          Effect.match({
            onSuccess: threads => SubscriptionsMessage.ThreadsLoaded({ threads, opened }),
            onFailure: error => SubscriptionsMessage.Failed({ message: `Could not read the threads: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

/** `threads.subscriptions` of the picked thread: both directions, each row with its muted state. */
export class LoadSubscriptions extends Command.Service<LoadSubscriptions>()('subscriptions-island/LoadSubscriptions', {
  args: { thread: Schema.String },
  success: SubscriptionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(threadsSubscriptions, { thread }).pipe(
          Effect.flatMap(answer =>
            Effect.map(Clock.currentTimeMillis, now =>
              SubscriptionsMessage.Loaded({ thread: answer.thread, watching: answer.watching, watchers: answer.watchers, now }),
            ),
          ),
          Effect.catch(error => Effect.succeed(SubscriptionsMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** `threads.mute` on one pair: the subscription stays, its wake stops (`muted`) or starts again. */
export class SetMuted extends Command.Service<SetMuted>()('subscriptions-island/SetMuted', {
  args: { subscriber: Schema.String, target: Schema.String, muted: Schema.Boolean },
  success: SubscriptionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ subscriber, target, muted }: { readonly subscriber: string; readonly target: string; readonly muted: boolean }) =>
        client.invoke(threadsMute, { thread: subscriber, target, muted }).pipe(
          Effect.match({
            onSuccess: () => SubscriptionsMessage.Changed(),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `threads.unsubscribe` on one pair: the subscriber stops hearing the target's turn ends. Idempotent. */
export class StopWatch extends Command.Service<StopWatch>()('subscriptions-island/StopWatch', {
  args: { subscriber: Schema.String, target: Schema.String },
  success: SubscriptionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ subscriber, target }: { readonly subscriber: string; readonly target: string }) =>
        client.invoke(threadsUnsubscribe, { threadId: target, subscriberThreadId: subscriber }).pipe(
          Effect.match({
            onSuccess: () => SubscriptionsMessage.Changed(),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `threads.subscribe`: the picked thread hears `target`'s chosen events. */
export class Subscribe extends Command.Service<Subscribe>()('subscriptions-island/Subscribe', {
  args: { subscriber: Schema.String, target: Schema.String, events: Schema.Array(ThreadEvent) },
  success: SubscriptionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ subscriber, target, events }: { readonly subscriber: string; readonly target: string; readonly events: ReadonlyArray<ThreadEvent> }) => {
        const [first, ...rest] = events
        if (first === undefined) return Effect.succeed(SubscriptionsMessage.Failed({ message: 'Pick at least one event to hear.' }))
        return client.invoke(threadsSubscribe, { threadId: target, subscriberThreadId: subscriber, events: [first, ...rest] }).pipe(
          Effect.match({
            onSuccess: () => SubscriptionsMessage.Changed(),
            onFailure: error => SubscriptionsMessage.Failed({ message: describeError(error) }),
          }),
        )
      }
    }),
  )
}

const eventLabels = { turn: 'Turns', question: 'Questions', goal: 'Goals' } as const satisfies Record<ThreadEvent, string>

const styles = {
  /** The list item is a frame only: the row inside carries the padding and the separator. */
  item: css.class({ display: 'block', '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  row: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    minHeight: '52px',
    paddingBlock: 1,
    paddingInline: 2,
    phone: { paddingInline: 1.5 },
  }),
  main: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: '1 1 200px' }),
  name: css.class({ minWidth: 0, fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  meta: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }),
  // The thread picker (Linear's issue picker): a button that names the thread, and under it a search over a list.
  pick: css.class({
    display: 'inline-flex',
    alignSelf: 'flex-start',
    alignItems: 'center',
    gap: 1,
    maxWidth: '100%',
    minHeight: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    fontWeight: 'medium',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  pickTitle: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  caret: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  picker: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  choices: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', maxHeight: '280px', overflowY: 'auto' }),
  choice: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    width: '100%',
    minHeight: '32px',
    alignItems: 'center',
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-current="true"]': { backgroundColor: 'bg-active' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '44px' },
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
  form: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 1, minWidth: 0 }),
  grow: css.class({ flex: '1 1 220px', minWidth: 0 }),
  toggles: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5 }),
  // A pressed event toggle reads as chosen: the accent ring and ink on the quiet button.
  toggle: css.class({ '&[aria-pressed="true"]': { borderColor: 'accent', color: 'accent-ink' } }),
}

const SubscriptionsModel = Schema.Struct({
  /** The threads the picker offers, as `threads.list` answered; empty until it has. */
  threads: Schema.Array(ThreadChoice),
  /** The thread the panel reads: the newest one until a person picks another; null while there is none. */
  thread: Schema.NullOr(Schema.String),
  /** What the picked thread hears (`threads.subscriptions`), each row the thread at the other end. */
  watching: Schema.Array(SubscriptionEntry),
  /** Who hears the picked thread, in the same shape. */
  watchers: Schema.Array(SubscriptionEntry),
  /** The pair `<subscriber>:<target>` whose Stop was pressed once; null when no Stop waits for its second press. */
  armed: Schema.NullOr(Schema.String),
  /** Whether a write is in flight: a row waits, so one press makes one change. */
  busy: Schema.Boolean,
  /** Why the last read or write failed, with the next step; `''` when nothing did. */
  error: Schema.String,
  /** Whether the thread picker is open, and what its search holds: this instance's own. */
  picking: Schema.Boolean,
  search: Schema.String,
  /** False until the pair answers once: no empty state before the read. */
  read: Schema.Boolean,
  now: Schema.Int,
  /** The thread "Hear another thread" would subscribe the picked one to; `''` while none is picked. */
  target: Schema.String,
  /** The events it would hear. */
  events: Schema.Array(ThreadEvent),
})

type SubscriptionsModel = typeof SubscriptionsModel.Type

const SubscriptionsDef = Html.component({ name: 'Subscriptions', model: SubscriptionsModel, message: SubscriptionsMessage, events: IslandEvents })

/** A pair as one key: the row's identity, and what Stop's second press compares against. */
const pairOf = (subscriber: string, target: string) => `${subscriber}:${target}`

/** The other end's name: its title, or `(gone)` for a thread that was deleted while the subscription stayed. */
const nameOf = (entry: SubscriptionEntry) => entry.title ?? '(gone)'

/** How the subscription began, in the person's words. */
const sourceOf = (source: string) => (source === 'create' ? 'since it was started' : source === 'prompt' ? 'from a message' : source)

/**
 * One subscription: the other thread, whether it wakes this one, and the two actions. `Hears` rows have the picked
 * thread as the subscriber, `Heard by` rows as the target, which is what Mute and Stop pass to the operations.
 */
const rowView = SubscriptionsDef.fragment((h, model: SubscriptionsModel, subscriber: string, target: string, entry: SubscriptionEntry) => {
  const pair = pairOf(subscriber, target)
  return h.li
    .key(pair)
    .attr('data-pair', pair)
    .class(styles.item)
    .children(
      h.div.class(styles.row).children(
        h.div.class(styles.main).children(
          h.span.class(styles.name).children(nameOf(entry)),
          h.span.class(styles.meta).children(
            h.span
              .attr('data-state', entry.muted ? 'muted' : 'wakes')
              .class(entry.muted ? panelClasses.chip : panelClasses.chipSuccess)
              .children(entry.muted ? 'muted' : 'wakes'),
            h.span.attr('data-events', entry.events.join(',')).children(entry.events.map(event => eventLabels[event].toLowerCase()).join(', ')),
            h.span.children(
              `${sourceOf(entry.source)} · ${model.now === 0 ? TextKit.timestamp({ at: entry.since }) : TextKit.age({ now: model.now, at: entry.since, style: 'detail' })}`,
            ),
          ),
        ),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button' }, onPress: SubscriptionsMessage.ClickedMute({ subscriber, target, muted: !entry.muted }) })
            .attr('data-action', 'mute')
            .class(buttonClasses.secondarySm)
            .children(entry.muted ? 'Unmute' : 'Mute'),
          // A native button: its label says what the next press does, and a press always reaches the island.
          Button(h, { props: { type: 'button' }, onPress: SubscriptionsMessage.ClickedStop({ subscriber, target }) })
            .attr('data-action', 'stop')
            .class(model.armed === pair ? buttonClasses.danger : buttonClasses.secondarySm)
            .children(model.armed === pair ? 'Press again to stop' : 'Stop'),
        ),
      ),
    )
})

/** One direction: its heading, and its rows, or one quiet line when there is none (no empty box). */
const listView = SubscriptionsDef.fragment(
  (h, model: SubscriptionsModel, direction: 'hears' | 'heard-by', id: string, heading: string, empty: string, rows: ReadonlyArray<SubscriptionEntry>) =>
    h.section.class(panelClasses.section).children(
      h.h2.class(panelClasses.sectionTitle).children(heading),
      rows.length === 0
        ? h.p.attr('data-subscriptions-none', direction).class(panelClasses.note).children(empty)
        : h.ul
            .attr('id', id)
            .class(panelClasses.list)
            .children(
              // `Listens to`: the picked thread is the subscriber. `Listened to by`: it is the one being heard.
              ...rows.map(entry =>
                direction === 'hears' ? rowView(h, model, model.thread ?? '', entry.thread, entry) : rowView(h, model, entry.thread, model.thread ?? '', entry),
              ),
            ),
    ),
)

/** The picked thread as a button, and when open the search and the matching threads (Linear's issue picker). */
const pickerView = SubscriptionsDef.fragment((h, model: SubscriptionsModel) => {
  const current = model.threads.find(thread => thread.id === model.thread)
  const query = model.search.trim().toLowerCase()
  const matches = query === '' ? model.threads : model.threads.filter(thread => `${thread.title} ${thread.id}`.toLowerCase().includes(query))
  return h.div.class(panelClasses.section).children(
    h.button
      .attr('type', 'button')
      .attr('data-subscriptions-pick', '')
      .attr('aria-expanded', String(model.picking))
      .attr('aria-label', `Thread: ${current?.title ?? 'none'}. Pick another`)
      .class(styles.pick)
      .disabled(model.threads.length === 0)
      .on('click', () => SubscriptionsMessage.ToggledPicker())
      .children(
        h.span
          .class(styles.pickTitle)
          .children(
            current === undefined ? (model.threads.length === 0 ? 'No thread yet' : 'Pick a thread') : current.title === '' ? current.id : current.title,
          ),
        h.span.attr('aria-hidden', 'true').class(styles.caret).children('▾'),
      ),
    model.picking &&
      h.div
        .attr('data-subscriptions-picker', '')
        .class(styles.picker)
        .children(
          h.input
            .attr('type', 'search')
            .attr('data-subscriptions-search', '')
            .attr('aria-label', 'Find a thread')
            .attr('placeholder', 'Find a thread')
            .attr('autofocus', '')
            .class(panelClasses.input)
            .value(model.search)
            .on('input', ({ value }) => SubscriptionsMessage.TypedSearch({ value }))
            .on('keydown', ({ key }) => (key === 'Escape' ? SubscriptionsMessage.ToggledPicker() : undefined)),
          matches.length === 0
            ? h.p.class(panelClasses.note).children(`No thread matches “${model.search.trim()}”.`)
            : h.ul
                .attr('role', 'listbox')
                .class(styles.choices)
                .children(
                  ...matches.map(thread =>
                    h.li.key(thread.id).children(
                      h.button
                        .attr('type', 'button')
                        .attr('role', 'option')
                        .attr('data-subscriptions-choice', thread.id)
                        .attr('aria-current', String(thread.id === model.thread))
                        .class(styles.choice)
                        .on('click', () => SubscriptionsMessage.PickedThread({ id: thread.id }))
                        .children(thread.title === '' ? thread.id : thread.title),
                    ),
                  ),
                ),
        ),
  )
})

/**
 * "Hear another thread": the thread to hear (any offered one but the picked thread and those it already hears), the
 * events as toggles, then Subscribe. The server refuses a pair that would wake two threads forever and says why.
 */
const hearForm = SubscriptionsDef.fragment((h, model: SubscriptionsModel) => {
  const heard = new Set(model.watching.map(entry => entry.thread))
  const choices = model.threads.filter(choice => choice.id !== model.thread && !heard.has(choice.id))
  return h.section
    .attr('id', 'subscriptions-hear')
    .class(panelClasses.section)
    .children(
      h.h2.class(panelClasses.sectionTitle).children('Hear another thread'),
      h.div.class(styles.form).children(
        h.label.class(classes(styles.field, styles.grow)).children(
          'Thread to hear',
          SelectField(h, {
            key: 'target',
            props: {
              id: 'subscriptions-target',
              label: 'Thread to hear',
              value: model.target,
              disabled: choices.length === 0,
              wide: true,
              options: [
                { value: '', label: choices.length === 0 ? 'No other thread' : 'Pick a thread' },
                ...choices.map(choice => ({ value: choice.id, label: choice.title === '' ? choice.id : choice.title })),
              ],
            },
            onEmit: ({ value }) => SubscriptionsMessage.PickedTarget({ id: value }),
          }),
        ),
        h.div
          .attr('role', 'group')
          .attr('aria-label', 'Events to hear')
          .class(styles.toggles)
          .children(
            ...allThreadEvents.map(event =>
              Button(h, { props: { type: 'button' }, onPress: SubscriptionsMessage.ToggledEvent({ event }) })
                .attr('data-event-toggle', event)
                .attr('aria-pressed', String(model.events.includes(event)))
                .class(classes(buttonClasses.secondarySm, styles.toggle))
                .children(eventLabels[event]),
            ),
          ),
        Button(h, {
          props: { type: 'button', disabled: model.busy || model.target === '' || model.events.length === 0 },
          onPress: SubscriptionsMessage.ClickedSubscribe(),
        })
          .attr('data-action', 'subscribe')
          .class(buttonClasses.primarySm)
          .children('Subscribe'),
      ),
    )
})

export const SubscriptionsNoDeps = SubscriptionsDef.make({
  init: $ =>
    $.set({
      threads: [],
      thread: null,
      watching: [],
      watchers: [],
      armed: null,
      busy: false,
      error: '',
      picking: false,
      search: '',
      read: false,
      now: 0,
      target: '',
      events: [...allThreadEvents],
    }).run(LoadThreads.make()),
  update: {
    // The panel opens on the newest thread and reads it; a pick a person already made survives a later answer.
    ThreadsLoaded: ($, { threads, opened }) => {
      const kept = $.model.thread !== null && threads.some(choice => choice.id === $.model.thread) ? $.model.thread : null
      const thread = kept ?? (threads.some(choice => choice.id === opened) ? opened : (threads[0]?.id ?? null))
      const next = $.evolve({ threads, thread, armed: null, error: '' })
      return thread === null ? next : next.run(LoadSubscriptions.make({ thread }))
    },
    // A pick of another thread reads that thread; a pick of the one shown keeps the rows it already has.
    PickedThread: ($, { id }) =>
      id === $.model.thread
        ? $.evolve({ armed: null, picking: false, search: '' })
        : $.evolve({ thread: id, watching: [], watchers: [], armed: null, error: '', target: '', picking: false, search: '', read: false }).run(
            LoadSubscriptions.make({ thread: id }),
          ),
    ToggledPicker: $ => $.evolve({ picking: !$.model.picking, search: '' }),
    TypedSearch: ($, { value }) => $.evolve({ search: value }),
    Loaded: ($, { thread, watching, watchers, now = $.model.now }) =>
      $.evolve({ thread, watching, watchers, now, read: true, armed: null, busy: false, error: '' }),
    ClickedMute: ($, { subscriber, target, muted }) =>
      $.model.busy ? $.evolve({ armed: null }) : $.evolve({ armed: null, busy: true, error: '' }).run(SetMuted.make({ subscriber, target, muted })),
    // Stop's first press only arms the pair; the second stops it. Any other press on another row arms that one instead.
    ClickedStop: ($, { subscriber, target }) => {
      const pair = pairOf(subscriber, target)
      if ($.model.busy) return $.evolve({})
      return $.model.armed === pair ? $.evolve({ armed: null, busy: true, error: '' }).run(StopWatch.make({ subscriber, target })) : $.evolve({ armed: pair })
    },
    Changed: $ => {
      const thread = $.model.thread
      return thread === null ? $.evolve({ busy: false }) : $.evolve({ armed: null, busy: false }).run(LoadSubscriptions.make({ thread }))
    },
    Failed: ($, { message }) => $.evolve({ armed: null, busy: false, error: message }),
    PickedTarget: ($, { id }) => $.evolve({ target: id }),
    ToggledEvent: ($, { event }) =>
      $.evolve({
        events: $.model.events.includes(event)
          ? $.model.events.filter(each => each !== event)
          : allThreadEvents.filter(each => each === event || $.model.events.includes(each)),
      }),
    ClickedSubscribe: $ => {
      const thread = $.model.thread
      if ($.model.busy || thread === null || $.model.target === '' || $.model.events.length === 0) return $.evolve({})
      return $.evolve({ busy: true, error: '', target: '' }).run(Subscribe.make({ subscriber: thread, target: $.model.target, events: $.model.events }))
    },
  },
  view: (h, model) =>
    h.section
      .attr('id', 'subscriptions-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, { title: 'Subscriptions', count: model.read ? model.watching.length + model.watchers.length : undefined }),
        model.error === '' ? h.p.attr('id', 'subscriptions-error') : PanelParts.error(h, { message: model.error, id: 'subscriptions-error' }),
        pickerView(h, model),
        model.error === '' && model.thread !== null && model.read && hearForm(h, model),
        // A read that failed knows nothing about the pair: the alert says why, and no empty state claims there is none.
        model.error !== '' || model.thread === null || !model.read
          ? []
          : model.watching.length === 0 && model.watchers.length === 0
            ? PanelParts.empty(h, {
                icon: panelIcons.users,
                title: 'Listens to no thread, and no thread listens to it',
                text: 'A thread started from this one, or a message sent with Watch, adds one.',
                marker: 'data-subscriptions-empty',
              })
            : [
                listView(h, model, 'hears', 'subscriptions-hears', 'Listens to', 'Listens to no thread.', model.watching),
                listView(h, model, 'heard-by', 'subscriptions-heard-by', 'Listened to by', 'No thread listens to this one.', model.watchers),
              ],
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const SubscriptionsEvents = IslandEvents

/** Subscriptions on Effect UI: its reads and writes go through the page's connection. */
export const Subscriptions = SubscriptionsNoDeps.pipe(
  Component.provide([LoadThreads.layer, LoadSubscriptions.layer, SetMuted.layer, StopWatch.layer, Subscribe.layer], { local: true }),
)

export default { component: Subscriptions, events: SubscriptionsEvents } satisfies IslandModule
