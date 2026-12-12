import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { anchoredPanel } from '@notrecode/web-plugin/anchored-panel'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets, truncate } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { HostCall } from '@notrecode/web-plugin/host-call'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Schema, Stream } from 'effect'
import { CloneProgress, type CloneStage, CloneVcs, cloneSourceOf, projectsClone, projectsCloneProgress } from '../clone-contracts.ts'

/**
 * Clone a repository… (owner round 21, r21-img2), from the new-thread page's folder picker or `page.composer.clone`:
 * t3code's Add project → Git URL / GitHub repository flow (MIT, `CommandPalette.tsx` + `AddProjectToMachineDialog.tsx`)
 * as one form — the repository (a URL or a GitHub `owner/repo`), the new folder it names, jj or git — then the clone's
 * own progress, as t3code's clone banner shows it, and the project picked once it is added. Every step is an operation
 * on the chosen machine (`projects.clone`, `projects.cloneProgress`), so a paired server clones into its own folders.
 *
 * Owner round 37 #7: it hangs from the folder chip in the anchored panel Add a machine… and the composer's MCP servers
 * popover use (no dimmed page on a desktop, a bottom sheet on a phone, ✕ instead of Cancel). A press outside, Escape or
 * ✕ closes it and hands the page the repository and a folder the person typed, which the next open restores.
 */

const CloneDialogProps = Schema.Struct({
  /** The id prefix this drawing owns. */
  id: Schema.String,
  /** The id of the element the popover hangs from (the folder chip). */
  anchor: Schema.String,
  /** The paired server the clone runs on; `''` is this machine. */
  host: Schema.String,
  /** Where the new folder goes, as the picker shows it (`~/dev`). */
  parent: Schema.String,
  /** A repository the person already typed or pasted (`page.composer.clone { source }`), or a dismissal kept. */
  source: Schema.String,
  /** A folder the person typed before a dismissal; `''` names it after the repository. */
  destination: Schema.String,
})

/**
 * What the page hears: the popover closed, with the folder it cloned and added (`''` when dismissed), and what was left
 * typed: the repository, and the folder only when the person typed it.
 */
export const CloneDialogEvents = UiSchema.TaggedEnum({
  Closed: { path: Schema.String, source: Schema.String, destination: Schema.String },
  /** Back to the folder picker it came from, with what was typed. */
  WentBack: { draft: Schema.Struct({ source: Schema.String, destination: Schema.String }) },
})

export const CloneDialogMessage = UiSchema.TaggedEnum({
  TypedSource: { value: Schema.String },
  TypedDestination: { value: Schema.String },
  PickedVcs: { vcs: CloneVcs },
  PressedClone: {},
  Progressed: { progress: Schema.NullOr(CloneProgress) },
  Cloned: { path: Schema.String },
  Failed: { message: Schema.String },
  PressedClose: {},
  PressedBack: {},
})

const CloneDialogModel = Schema.Struct({
  source: Schema.String,
  destination: Schema.String,
  /** The person edited the folder: typing the repository no longer renames it. */
  destinationEdited: Schema.Boolean,
  vcs: CloneVcs,
  /** The destination of the clone that runs, `''` while the form is open. */
  cloning: Schema.String,
  progress: Schema.NullOr(CloneProgress),
  error: Schema.String,
})
type CloneDialogModel = typeof CloneDialogModel.Type

/** The clone on the chosen machine, answering the folder it added. */
export class Clone extends Command.Service<Clone>()('clone-dialog/Clone', {
  args: { host: Schema.String, source: Schema.String, destination: Schema.String, vcs: CloneVcs },
  success: CloneDialogMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ host, source, destination, vcs }) =>
        HostCall.typed(client, host, projectsClone, { source, destination, vcs }).pipe(
          Effect.map(cloned => CloneDialogMessage.Cloned({ path: cloned.project.path })),
          Effect.catch(error => Effect.succeed(CloneDialogMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** A clone takes seconds to minutes: where it stands is read twice a second while it runs, here or on the paired server. */
const progressOf = (host: string, destination: string) =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        Stream.tick('500 millis').pipe(
          Stream.mapEffect(() =>
            HostCall.typed(client, host, projectsCloneProgress, { destination }).pipe(
              Effect.map(answer => CloneDialogMessage.Progressed({ progress: answer.progress })),
              Effect.orElseSucceed(() => CloneDialogMessage.Progressed({ progress: null })),
            ),
          ),
        ),
      ),
    ),
  )

const stageLabels = {
  connecting: 'Connecting',
  counting: 'Counting objects',
  compressing: 'Compressing objects',
  receiving: 'Receiving objects',
  resolving: 'Resolving deltas',
  checkout: 'Checking out files',
  adding: 'Adding the project',
} satisfies Record<CloneStage, string>

const styles = {
  back: css.class({ marginLeft: -1 }),
  titleText: css.class({ flex: 1, minWidth: 0 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    '&:disabled': { color: 'fg-muted' },
    phone: { minHeight: '44px', fontSize: 'lg' },
  }),
  segments: css.class({
    display: 'grid',
    gridAutoColumns: 'minmax(0, 1fr)',
    gridAutoFlow: 'column',
    padding: 0.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
  }),
  segment: css.class({
    minHeight: '28px',
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'sm',
    fontWeight: 'medium',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    '&[aria-checked="true"]': { backgroundColor: 'bg-muted', color: 'fg' },
    '&:disabled': { cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  progress: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, fontSize: 'sm', color: 'fg-muted' }),
  progressLine: css.class({ display: 'flex', justifyContent: 'space-between', gap: 2 }),
  track: css.class({ position: 'relative', height: '4px', borderRadius: 'sm', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  bar: css.class({
    position: 'absolute',
    insetBlock: 0,
    left: 0,
    borderRadius: 'sm',
    backgroundColor: 'fg-muted',
    transitionProperty: 'width',
    transitionDuration: 'fast',
  }),
  // No percent yet (connecting, or jj, which prints none): the whole track pulses, as the composer's live work does.
  sweep: css.class({
    width: '100%',
    animation: 'pulse 1.4s ease-in-out infinite',
    $raw: { '@media (prefers-reduced-motion: reduce)': { animation: 'none', opacity: 0.4 } },
  }),
}

const CloneDialogDef = Html.component({
  name: 'CloneDialog',
  props: CloneDialogProps,
  model: CloneDialogModel,
  message: CloneDialogMessage,
  events: CloneDialogEvents,
})

/** What is left typed: the repository, and the folder only when the person typed it. */
const draftOf = (model: CloneDialogModel) => ({ source: model.source.trim(), destination: model.destinationEdited ? model.destination : '' })

const join = (parent: string, name: string) => (name === '' ? '' : `${parent.replace(/\/+$/u, '')}/${name}`)

export const CloneDialogNoDeps = CloneDialogDef.make({
  init: $ =>
    $.set({
      source: $.props.source,
      destination: $.props.destination === '' ? join($.props.parent, cloneSourceOf($.props.source).name) : $.props.destination,
      destinationEdited: $.props.destination !== '',
      vcs: 'jj',
      cloning: '',
      progress: null,
      error: '',
    }),
  subscriptions: $ => [
    $.model.cloning === '' ? false : Subscription.make('progress', `${$.props.host}\u0000${$.model.cloning}`, () => progressOf($.props.host, $.model.cloning)),
  ],
  update: {
    TypedSource: ($, { value }) =>
      $.evolve({
        source: value,
        error: '',
        destination: destination => ($.model.destinationEdited ? destination : join($.props.parent, cloneSourceOf(value).name)),
      }),
    TypedDestination: ($, { value }) => $.evolve({ destination: value, destinationEdited: true, error: '' }),
    PickedVcs: ($, { vcs }) => ($.model.cloning === '' ? $.evolve({ vcs }) : $),
    PressedClone: $ => {
      const model: CloneDialogModel = $.model
      if (model.cloning !== '') return $
      const source = model.source.trim()
      const destination = model.destination.trim()
      if (source === '') return $.evolve({ error: 'Paste a repository URL or a GitHub owner/repo first.' })
      if (destination === '') return $.evolve({ error: 'Name the folder to clone into.' })
      return $.evolve({ cloning: destination, progress: { stage: 'connecting', percent: null }, error: '' }).run(
        Clone.make({ host: $.props.host, source, destination, vcs: model.vcs }),
      )
    },
    // A read that lands after the clone answered is dropped: the dialog is already closing or showing the error.
    Progressed: ($, { progress }) => ($.model.cloning === '' || progress === null ? $ : $.evolve({ progress })),
    Cloned: ($, { path }) => $.evolve({ cloning: '', progress: null }).emit(CloneDialogEvents.Closed({ path, source: '', destination: '' })),
    Failed: ($, { message }) => $.evolve({ cloning: '', progress: null, error: message }),
    // A running clone finishes on the server either way; closing only stops following it here.
    PressedClose: $ => {
      const draft = draftOf($.model)
      return $.emit(CloneDialogEvents.Closed({ path: '', source: draft.source, destination: draft.destination }))
    },
    PressedBack: $ => $.emit(CloneDialogEvents.WentBack({ draft: draftOf($.model) })),
  },
  view: (h, model) => {
    const id = (name: string) => `${h.props.id}-${name}`
    const busy = model.cloning !== ''
    const percent = model.progress?.percent ?? null
    const vcsButton = (vcs: typeof CloneVcs.Type) =>
      h.button
        .key(vcs)
        .attr('type', 'button')
        .attr('role', 'radio')
        .attr('aria-checked', String(model.vcs === vcs))
        .attr('data-clone-vcs', vcs)
        .attr('disabled', busy ? '' : undefined)
        .class(styles.segment)
        .on('click', CloneDialogMessage.PickedVcs({ vcs }))
        .children(vcs === 'jj' ? 'jj' : 'git')
    const progress =
      model.progress === null
        ? null
        : h.div
            .class(styles.progress)
            .attr('role', 'status')
            .attr('data-clone-progress', model.progress.stage)
            .children(
              h.div
                .class(styles.progressLine)
                .children(
                  h.span.class(truncate).children(stageLabels[model.progress.stage]),
                  percent !== null && h.span.attr('data-clone-percent', String(percent)).children(`${String(percent)}%`),
                ),
              h.div
                .class(styles.track)
                .attr('aria-hidden', 'true')
                .children(percent === null ? h.div.class(classes(styles.bar, styles.sweep)) : h.div.class(styles.bar).style({ width: `${String(percent)}%` })),
            )
    const title = h.props.host === '' ? 'Clone a repository' : `Clone a repository on ${h.props.host}`
    return Popover(h, {
      key: 'clone-popover',
      props: {
        open: true,
        id: id('popover'),
        anchor: h.props.anchor,
        side: 'top',
        align: 'start',
        sideOffset: 8,
        collisionPadding: 8,
        // A dropdown's rule: above or below the chip, never beside it; the body scrolls in the room that side has.
        collisionAvoidance: { side: 'flip', align: 'shift', fallbackAxisSide: 'none' },
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => CloneDialogMessage.PressedClose(),
        Settled: () => undefined,
      },
      view: popover =>
        h.div.attr('data-clone-dialog', h.props.host === '' ? 'local' : h.props.host).children(
          popover.portal(h.dialog)?.children(
            popover.backdrop(h.div.class(anchoredPanel.layer)),
            popover.positioner(h.div).children(
              popover
                .popup(h.div.class(classes(anchoredPanel.popup, phoneTargets)))
                .attr('aria-labelledby', id('title'))
                .attr('data-clone-panel', '')
                .children(
                  h.div.class(anchoredPanel.header).children(
                    // Linear's in-menu sub-page: the arrow goes back to the folder picker, keeping what was typed.
                    h.button
                      .attr('type', 'button')
                      .attr('data-clone-back', '')
                      .attr('aria-label', 'Back to the folders')
                      .attr('data-tip', 'Back')
                      .class(classes(buttonClasses.iconSm, styles.back))
                      .on('click', CloneDialogMessage.PressedBack())
                      .children(h.span.class(iconMasks.arrowLeft).attr('aria-hidden', 'true')),
                    h.h2.attr('id', id('title')).class(classes(anchoredPanel.title, styles.titleText)).children(title),
                    h.button
                      .attr('type', 'button')
                      .attr('data-clone-cancel', '')
                      .attr('aria-label', 'Close')
                      .attr('data-tip', 'Close')
                      .class(buttonClasses.iconSm)
                      .on('click', CloneDialogMessage.PressedClose())
                      .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
                  ),
                  h.div.class(anchoredPanel.body).children(
                    h.label.class(styles.field).children(
                      'Repository',
                      h.input
                        .attr('type', 'text')
                        .attr('id', id('source'))
                        .attr('placeholder', 'https://github.com/owner/repo or owner/repo')
                        .attr('autocomplete', 'off')
                        .attr('spellcheck', 'false')
                        .attr('autofocus', '')
                        .attr('data-clone-source', '')
                        .attr('disabled', busy ? '' : undefined)
                        .class(styles.input)
                        .value(model.source)
                        .on('input', ({ value }) => CloneDialogMessage.TypedSource({ value }))
                        .on('keydown', ({ key }) => (key === 'Enter' ? CloneDialogMessage.PressedClone() : undefined)),
                    ),
                    h.label.class(styles.field).children(
                      'Folder',
                      h.input
                        .attr('type', 'text')
                        .attr('id', id('destination'))
                        .attr('placeholder', `${h.props.parent.replace(/\/+$/u, '')}/my-app`)
                        .attr('autocomplete', 'off')
                        .attr('spellcheck', 'false')
                        .attr('data-clone-destination', '')
                        .attr('disabled', busy ? '' : undefined)
                        .class(styles.input)
                        .value(model.destination)
                        .on('input', ({ value }) => CloneDialogMessage.TypedDestination({ value }))
                        .on('keydown', ({ key }) => (key === 'Enter' ? CloneDialogMessage.PressedClone() : undefined)),
                    ),
                    h.div
                      .class(styles.field)
                      .children(
                        h.span.attr('id', id('vcs-label')).children('Clone with'),
                        h.div
                          .class(styles.segments)
                          .attr('role', 'radiogroup')
                          .attr('aria-labelledby', id('vcs-label'))
                          .children(vcsButton('jj'), vcsButton('git')),
                      ),
                    progress,
                    progress,
                    model.error !== '' && h.p.attr('role', 'alert').attr('data-clone-error', '').class(inlineError).children(model.error),
                  ),
                  h.div.class(anchoredPanel.footer).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-clone-submit', '')
                      .attr('disabled', busy ? '' : undefined)
                      .class(buttonClasses.primary)
                      .on('click', CloneDialogMessage.PressedClone())
                      .children(busy ? 'Cloning…' : 'Clone'),
                  ),
                ),
            ),
          ),
        ),
    })
  },
})

/** The popover on Effect UI: its clone and its progress reads go through the page's connection. */
export const CloneDialog = CloneDialogNoDeps.pipe(Component.provide([Clone.layer], { local: true }))
