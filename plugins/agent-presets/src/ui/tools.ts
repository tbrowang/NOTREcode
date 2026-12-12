import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { agentTile, agentToneSlot } from '@notrecode/web-plugin/agent-tile'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { agentsList, agentsOfThread } from '@notrecode/agent-loop/contracts'
import { Effect, Schema } from 'effect'
import { agentPresetsList } from '../contracts.ts'

/**
 * The composer's agent menu (`thread.composer.start`), owner round 51: "These tool profiles should just be agent
 * profiles (or All tools)." Each row is an agent profile: who it is (glyph, name) and, in the details, what it is for
 * and the policy it carries (the preset it names, else All tools). A pick runs the thread's next turns as that profile
 * (`page.picker.agent`), with its instructions and policy, on the model the model picker chose (owner d22#1099: roles
 * stay out of the model picker); the thread stores it. The profiles themselves are edited in the Agents panel. A new
 * thread's pick is drafted and written on the thread its first message creates.
 *
 * Owner round 37 (r37-img10) gave it DSH's model-picker grammar, kept here: one line per choice at Linear's dropdown
 * density (glyph, name, the check on the current one, a quiet Default mark), then the details of the row under the keys
 * or the pointer, as Raycast's list detail shows them. The details area has a fixed height, so moving between a short
 * and a long description never moves the menu (owner round 51: hovering shifted the popover).
 */

const presetSetting = 'agent-presets.preset'

const Tools = Schema.Union([
  Schema.Literal('inherit'),
  Schema.Struct({
    allow: Schema.optionalKey(Schema.Array(Schema.String)),
    deny: Schema.optionalKey(Schema.Array(Schema.String)),
    rules: Schema.optionalKey(Schema.Array(Schema.Struct({ tool: Schema.String }))),
  }),
])
const Entry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tools: Schema.NullOr(Tools),
})
type Entry = typeof Entry.Type

/** An agent profile as the menu draws it: its identity, what it is for and the policy (preset) it names. */
const Profile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  glyph: Schema.String,
  /** The colour the agent chose, or `null` for the stable hash of its handle; the tile reads the pair. */
  tone: Schema.NullOr(Schema.Number),
  description: Schema.String,
  policy: Schema.NullOr(Schema.String),
  isDefault: Schema.Boolean,
})
type Profile = typeof Profile.Type

export const Message = UiSchema.TaggedEnum({
  Loaded: {
    thread: Schema.String,
    agents: Schema.Array(Profile),
    presets: Schema.Array(Entry),
    current: Schema.String,
  },
  Failed: { error: Schema.String },
  Toggled: { open: Schema.Boolean },
  Highlighted: { value: Schema.NullOr(Schema.String) },
  Picked: { value: Schema.String },
})

/** The profiles a person can pick: the loop's own, enabled, that this machine can run (a CLI's harness is not a profile). */
export class Load extends Command.Service<Load>()('agent-presets-tools/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''
      const picked = params.agent ?? ''
      // The page's pick for the next turn wins; an open thread with none names the agent its next turn runs.
      const current =
        picked !== '' || threadId === ''
          ? Effect.succeed(picked)
          : client.invoke(agentsOfThread, { thread: threadId }).pipe(
              Effect.map(agent => agent.id),
              Effect.orElseSucceed(() => picked),
            )
      return () =>
        Effect.all([client.invoke(agentsList, {}), client.invoke(agentPresetsList, {}), current]).pipe(
          Effect.map(([agents, list, currentId]) => {
            const profiles = agents.flatMap(agent =>
              agent.external === true || agent.available === false || agent.enabled === false
                ? []
                : [
                    {
                      id: agent.id,
                      name: agent.name ?? agent.id,
                      glyph: agent.glyph ?? '',
                      tone: agent.tone ?? null,
                      description: agent.description,
                      policy: agent.preset ?? null,
                      isDefault: agent.isDefault,
                    },
                  ],
            )
            return Message.Loaded({
              thread: threadId,
              agents: profiles,
              presets: list.presets.map(preset => ({ id: preset.id, name: preset.name, tools: preset.tools ?? null })),
              // A thread whose agent is a CLI runtime (its model route) runs the default profile.
              current: profiles.some(profile => profile.id === currentId) ? currentId : (profiles.find(profile => profile.isDefault)?.id ?? ''),
            })
          }),
          Effect.catch(error => Effect.succeed(Message.Failed({ error: failure(error, 'read') }))),
        )
    }),
  )
}

/** The refusal in the person's words, with the operation's own next step when it gave one. */
const failure = (error: unknown, action: string) => `The agents could not be ${action}: ${describeError(error)}`

/** What a policy lets the agent call, in a line: all, only some, or all but some, and how many call rules refuse. */
const toolsLine = (preset: Entry | undefined) => {
  const tools = preset?.tools
  if (tools === undefined || tools === null || tools === 'inherit') return 'Has all tools.'
  const list = (names: ReadonlyArray<string>) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`
  const rules = tools.rules?.length ?? 0
  const refuses = rules === 0 ? '' : ` Refuses ${rules === 1 ? 'one kind' : `${rules} kinds`} of call.`
  if ((tools.allow ?? []).length > 0) return `Only ${list(tools.allow ?? [])}.${refuses}`
  if ((tools.deny ?? []).length > 0) return `All tools but ${list(tools.deny ?? [])}.${refuses}`
  return `Has all tools.${refuses}`
}

/** A profile's mark: the tile the Agents panel draws, from the glyph and tone that profile declares. */
const profileIcon = <M>(h: Html.H<M>, profile: Profile) =>
  agentTile(h, { glyph: profile.glyph, name: profile.name, tone: agentToneSlot({ handle: profile.id, tone: profile.tone }) })

const styles = {
  trigger: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    height: '32px',
    maxWidth: 'min(220px, 36vw)',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-popup-open]': { backgroundColor: 'bg-hover', color: 'fg' },
    '&:disabled': { cursor: 'default', opacity: 0.6 },
    // A phone draws the wrench alone, a 44 px square: the row's words were cut to "Al" (dogfood 2026-12-05 d-phone #11).
    phone: { height: '44px', minWidth: '44px', justifyContent: 'center' },
    touch: { height: '44px' },
  }),
  // The name stays the button's label and tip on a phone, where the run state keeps its dot the same way.
  label: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    phone: { position: 'absolute', width: '1px', height: '1px', clipPath: 'inset(50%)' },
  }),
  positioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    width: 'min(340px, 92vw)',
    // The rows scroll inside the room the anchor leaves (the kit's `--available-height`); the details stay in view.
    maxHeight: 'var(--available-height, 480px)',
    paddingBlock: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '36px',
    marginInline: 0.5,
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'md',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    '&[data-disabled]': { color: 'fg-subtle', cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  list: css.class({ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }),
  entryLabel: css.class({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  separator: css.class({ height: '1px', marginBlock: 0.5, backgroundColor: 'border' }),
  // The details hug the row: two lines of brief at most, then the policy (owner r-y3: a one-line brief reserved an empty
  // three-line block and made the menu 300 px tall). A long brief is cut at two lines; the Agents panel holds the whole text.
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    boxSizing: 'border-box',
    overflow: 'hidden',
    paddingInline: 1.75,
    paddingBlock: 0.5,
  }),
  detailText: css.class({ flex: 'none', maxHeight: '39px', margin: 0, overflow: 'hidden', fontSize: 'sm', lineHeight: 'tight' }),
  detailTools: css.class({
    flex: 'none',
    margin: 0,
    overflow: 'hidden',
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'tight',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  badge: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'sm' }),
  mark: css.class({ flex: 'none', color: 'danger-ink', fontSize: 'sm' }),
  check: css.class({ display: 'grid', placeItems: 'center', flex: 'none', width: '16px' }),
  alert: css.class({ margin: 0, paddingInline: 1.75, paddingBlock: 0.75, color: 'danger-ink', fontSize: 'sm' }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  agents: Schema.Array(Profile),
  presets: Schema.Array(Entry),
  /** The profile the thread runs (a new thread: the page's pick, else the default). */
  current: Schema.String,
  open: Schema.Boolean,
  /** The row under the keys or the pointer, whose details the menu shows; `null` shows the checked one. */
  highlighted: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

type Parts = Component.Headless.Parts<typeof Menu>

const ToolsDef = Html.component({ name: 'ThreadAgent', model: Model, message: Message, events: IslandEvents })

export const ThreadToolsNoDeps = ToolsDef.make({
  init: $ => $.set({ threadId: '', agents: [], presets: [], current: '', open: false, highlighted: null, busy: true, error: null }).run(Load.make()),
  update: {
    Loaded: ($, { thread, agents, presets, current }) => {
      const next = $.evolve({ threadId: thread, agents, presets, current, busy: false, error: null })
      // A new thread runs the profile's own policy: an older tools pick drafted on the page is dropped.
      return thread === '' ? next.emit(IslandEvents.ThreadSettingDrafted({ key: presetSetting, value: null })) : next
    },
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
    Toggled: ($, { open }) => $.evolve({ open, highlighted: null }),
    Highlighted: ($, { value }) => $.evolve({ highlighted: value }),
    Picked: ($, { value }) =>
      value === $.model.current
        ? $.evolve({ open: false })
        : $.evolve({ current: value, open: false, error: null }).emit(IslandEvents.RunCommand({ command: 'picker.agent', input: { agent: value } })),
  },
  view: (h, model) => {
    // Two tabs draw two of these: each popup is named by its thread, so a trigger opens its own.
    const suffix = model.threadId === '' ? '' : `-${model.threadId}`
    const ordered = [...model.agents.filter(agent => agent.isDefault), ...model.agents.filter(agent => !agent.isDefault)]
    const current = ordered.find(agent => agent.id === model.current)
    // Owner d22#1099: the select reads "Agent" while the thread runs the default profile.
    const label = current === undefined || current.isDefault ? 'Agent' : current.name
    const policyOf = (profile: Profile) => model.presets.find(preset => preset.id === profile.policy)
    const shown = ordered.find(agent => agent.id === (model.highlighted ?? model.current)) ?? ordered[0]
    const items = ordered.map(agent => ({ value: agent.id, label: agent.name }))
    const policyLine = (profile: Profile) => {
      const policy = policyOf(profile)
      return policy === undefined ? 'All tools.' : `${policy.name}: ${toolsLine(policy)}`
    }
    return Menu(h, {
      key: 'thread-tools',
      props: { open: model.open, id: `thread-tools-menu${suffix}`, items, side: 'top', align: 'start', disabled: model.busy },
      onEmit: {
        Picked: ({ value }) => Message.Picked({ value }),
        Highlighted: ({ value }) => Message.Highlighted({ value }),
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
      },
      view: (menu: Parts) =>
        h.span.attr('data-thread-agent', model.current).children(
          menu
            .trigger({ element: h.button })
            .attr('type', 'button')
            .attr('id', `thread-tools${suffix}`)
            .attr('data-thread-tools', '')
            .attr('aria-label', `Agent for this thread: ${label}`)
            .attr('data-tip', model.error ?? label)
            .class(styles.trigger)
            .children(
              current === undefined ? h.span.class(iconMasks.bot).attr('aria-hidden', 'true') : profileIcon(h, current),
              h.span.class(styles.label).attr('data-part', 'tools-label').children(label),
              ...(model.error === null ? [] : [h.span.attr('role', 'alert').class(styles.mark).children('!')]),
            ),
          menu.positioner(h.div.class(styles.positioner)).children(
            menu
              .popup(h.div.class(styles.popup))
              .attr('aria-label', 'Agent for this thread')
              .children(
                menu.radioGroup({ element: h.div.class(styles.list), value: model.current }).children(
                  ...ordered.map(agent =>
                    menu
                      .radioItem({ element: h.div, value: agent.id })
                      .class(styles.entry)
                      .attr('data-agent-option', agent.id)
                      .attr('data-default', agent.isDefault ? '' : undefined)
                      .children(
                        profileIcon(h, agent),
                        h.span.class(styles.entryLabel).children(agent.name),
                        ...(agent.isDefault ? [h.span.class(styles.badge).children('Default')] : []),
                        h.span.class(styles.check).children(menu.radioItemIndicator({ element: h.span.class(iconMasks.check), value: agent.id }) ?? []),
                      ),
                  ),
                ),
                h.div.class(styles.separator),
                shown !== undefined &&
                  h.div
                    .class(styles.detail)
                    .attr('data-agent-detail', shown.id)
                    .children(
                      ...(shown.description === '' ? [] : [h.p.class(styles.detailText).attr('data-agent-brief', '').children(shown.description)]),
                      h.p
                        .class(styles.detailTools)
                        .attr('data-agent-policy', shown.policy ?? 'all')
                        .children(policyLine(shown)),
                    ),
                ...(model.error === null ? [] : [h.p.class(styles.alert).attr('role', 'alert').children(model.error)]),
              ),
          ),
        ),
    })
  },
})

/** The control on Effect UI: its reads take this instance's thread (`local`), never a sibling island's. */
export const ThreadTools = ThreadToolsNoDeps.pipe(Component.provide([Load.layer], { local: true }))

export default { component: ThreadTools, events: IslandEvents } satisfies IslandModule
