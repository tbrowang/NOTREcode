import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { qrView } from '@notrecode/web-plugin/qr'
import { Effect, Schema } from 'effect'
import { minutesLeft, mintPairing, Pairing } from './pair-phone.ts'

/**
 * The rail foot's QR (owner round 35 #2; dshfiles' phone-pairing `PairingQrButton`): a popover beside the rail with the
 * QR code drawn inline, not a panel. Each open mints one fresh single-use sign-in link (`web.login`, a person's press),
 * and closing forgets it, as dshfiles discards its offer. "Open in a tab" still opens the Pair a phone panel.
 */

export const PairPopoverMessage = UiSchema.TaggedEnum({
  Configured: { compact: Schema.Boolean },
  Opened: {},
  Closed: {},
  Minted: { pairing: Pairing, now: Schema.Int },
  Failed: { message: Schema.String },
  PressedAgain: {},
  PressedTab: {},
})

export class Configure extends Command.Service<Configure>()('pair-phone-popover/Configure', { args: {}, success: PairPopoverMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(IslandParams, params => () => Effect.succeed(PairPopoverMessage.Configured({ compact: params.compact !== 'false' }))),
  )
}

export class Mint extends Command.Service<Mint>()('pair-phone-popover/Mint', { args: {}, success: PairPopoverMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        mintPairing(client).pipe(
          Effect.map(minted => PairPopoverMessage.Minted(minted)),
          Effect.catch(error => Effect.succeed(PairPopoverMessage.Failed({ message: describeError(error) }))),
        ),
    ),
  )
}

const styles = {
  host: css.class({ display: 'contents' }),
  rail: css.class({ justifyContent: 'center' }),
  menuRow: css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start' }),
  floating: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' }),
  // dshfiles' popover: 18 rem, the code centred, its words under it.
  popup: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 1.5,
    width: 'min(288px, calc(100vw - 16px))',
    padding: 2,
    // The phone menu's rows sit mid-screen: a shorter card fits above its row.
    phone: { gap: 1, padding: 1.5 },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  title: css.class({ alignSelf: 'stretch', margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  placeholder: css.class({ width: '208px', height: '208px', borderRadius: 'md', backgroundColor: 'bg-muted' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', textAlign: 'center' }),
  link: css.class({
    maxWidth: '100%',
    fontFamily: 'mono',
    fontSize: '2xs',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
    textAlign: 'center',
    userSelect: 'all',
  }),
  warnings: css.class({ margin: 0, paddingLeft: 2, color: 'warning-ink', fontSize: 'xs' }),
  actions: css.class({ display: 'flex', gap: 1, alignSelf: 'stretch', justifyContent: 'center' }),
}

const Model = Schema.Struct({
  compact: Schema.NullOr(Schema.Boolean),
  open: Schema.Boolean,
  pairing: Schema.NullOr(Pairing),
  now: Schema.Int,
  error: Schema.String,
})
type Model = typeof Model.Type

const Def = Html.component({ name: 'PairPhonePopover', model: Model, message: PairPopoverMessage, events: IslandEvents })

const body = Def.fragment((h, model: Model) => {
  if (model.error !== '')
    return [
      h.p.attr('role', 'alert').attr('data-pair-phone', 'error').class(inlineError).children(model.error),
      h.button
        .attr('type', 'button')
        .attr('data-pair-phone', 'retry')
        .class(buttonClasses.secondarySm)
        .on('click', PairPopoverMessage.PressedAgain())
        .children('Retry'),
    ]
  const pairing = model.pairing
  if (pairing === null)
    return [h.span.class(styles.placeholder).attr('aria-hidden', 'true'), h.p.class(styles.note).attr('aria-busy', 'true').children('Making a pairing code…')]
  return [
    qrView(h, { code: pairing.qr, label: 'QR code that signs a phone in to this notrecode' }).attr('data-pair-phone', 'qr'),
    h.p.class(styles.note).children(`Scan it once with the phone's camera. It expires in ${minutesLeft(pairing.expiresAt, model.now)} min.`),
    h.code.class(styles.link).attr('data-pair-phone', 'link').children(pairing.link),
    pairing.warnings.length === 0
      ? null
      : h.ul
          .class(styles.warnings)
          .attr('role', 'status')
          .children(...pairing.warnings.map(warning => h.li.children(warning))),
    h.div
      .class(styles.actions)
      .children(
        h.button
          .attr('type', 'button')
          .attr('data-pair-phone', 'again')
          .class(buttonClasses.secondarySm)
          .on('click', PairPopoverMessage.PressedAgain())
          .children('New code'),
        h.button
          .attr('type', 'button')
          .attr('data-pair-phone', 'tab')
          .class(buttonClasses.ghostXs)
          .on('click', PairPopoverMessage.PressedTab())
          .children('Open in a tab'),
      ),
  ]
})

export const PairPhonePopoverNoDeps = Def.make({
  init: $ => $.set({ compact: null, open: false, pairing: null, now: 0, error: '' }).run(Configure.make()),
  update: {
    Configured: ($, { compact }) => $.evolve({ compact }),
    // One fresh single-use code per open; closing forgets it (dshfiles' `onOpenChange`).
    Opened: $ => $.evolve({ open: true, pairing: null, error: '' }).run(Mint.make()),
    Closed: $ => $.evolve({ open: false, pairing: null, error: '' }),
    Minted: ($, { pairing, now }) => ($.model.open ? $.evolve({ pairing, now, error: '' }) : $),
    Failed: ($, { message }) => ($.model.open ? $.evolve({ error: message }) : $),
    PressedAgain: $ => $.evolve({ pairing: null, error: '' }).run(Mint.make()),
    PressedTab: $ => $.evolve({ open: false, pairing: null }).emit(IslandEvents.OpenPanel({ kind: 'pair-phone', params: {} })),
  },
  view: (h, model) => {
    if (model.compact === null) return h.span.attr('hidden', '')
    const compact = model.compact
    return h.span.class(styles.host).children(
      Popover(h, {
        key: 'pair-phone',
        props: {
          open: model.open,
          id: 'pair-phone-popover',
          triggerId: 'pair-phone',
          side: compact ? 'right' : 'top',
          align: compact ? 'end' : 'start',
          // Clear of the rail's edge: the rail is 60 px and the button sits in its middle (the bell's offset).
          sideOffset: compact ? 22 : 4,
          collisionPadding: 8,
        },
        onEmit: {
          RequestedOpen: () => PairPopoverMessage.Opened(),
          RequestedClose: () => PairPopoverMessage.Closed(),
          Settled: () => undefined,
        },
        view: popover => {
          const glyph = h.span.attr('aria-hidden', 'true').class(iconMasks.qr)
          const trigger = h.button.attr('id', 'pair-phone').attr('type', 'button').attr('data-tip', 'Pair a phone')
          const portal = popover.portal(h.dialog.class(styles.floating))
          return h.span.class(styles.host).children(
            popover.trigger({
              element: compact
                ? trigger.attr('aria-label', 'Pair a phone').attr('data-tip-side', 'right').class(buttonClasses.iconHeader, styles.rail).children(glyph)
                : trigger.class(buttonClasses.ghost, styles.menuRow).children(glyph, 'Pair a phone'),
            }),
            portal !== undefined &&
              portal.children(
                popover.positioner(h.div.class(styles.floating)).children(
                  popover
                    .popup(h.div)
                    .attr('data-pair-phone', 'popover')
                    .attr('aria-label', 'Pair a phone')
                    .class(styles.popup)
                    .children(h.p.class(styles.title).children('Pair a phone'), ...body(h, model)),
                ),
              ),
          )
        },
      }),
    )
  },
})

/** Each placement (rail, phone menu) keeps its own open state and code (`local`). */
export const PairPhonePopover = PairPhonePopoverNoDeps.pipe(Component.provide([Configure.layer, Mint.layer], { local: true }))

export default { component: PairPhonePopover, events: IslandEvents } satisfies IslandModule
