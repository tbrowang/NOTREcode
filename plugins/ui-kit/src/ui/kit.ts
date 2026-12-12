import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { classes, truncate } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import type { KitExample, KitRequirements } from '@notrecode/web-plugin/kit'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { KitCatalogs, type LoadedSource } from '../catalog.ts'
import { KitCatalog, type KitComponent, type KitToken, type KitTokenGroup, kitCatalog } from '../contracts.ts'

/**
 * The UI kit panel: every shared component in its variants and states, and every design token, searchable.
 *
 * Borrowed from Panda Studio (a sidebar of token groups, a filter over name, variable and value, a swatch per condition
 * side by side, radii as squares), shadcn's docs (a sidebar of components by section, each example a preview with its
 * code and a Copy, a usage block, a props table), Ladle (the toolbar's scheme, theme and width switches, the actions an
 * example fires logged at the foot, every switch kept in the address) and Radix Themes' playground (one page that
 * repaints in another theme). The data is `kit.catalog`'s; the examples' code is each package's `./kit-entries`.
 */

const Scheme = Schema.Literals(['page', 'light', 'dark'])
const Width = Schema.Literals(['fill', 'phone'])

/** Each panel's search, selection, scheme, theme and width, under its own names (writing plugins rule 7). */
export const kitUrl = PanelUrl.make({
  plugin: 'ui-kit',
  fields: { q: Schema.String, item: Schema.String, scheme: Scheme, theme: Schema.String, width: Width },
  defaults: { q: '', item: '', scheme: 'page', theme: 'default', width: 'fill' },
})

export const KitMessage = UiSchema.TaggedEnum({
  ReadUrl: { q: Schema.String, item: Schema.String, scheme: Scheme, theme: Schema.String, width: Width },
  Loaded: { catalog: KitCatalog },
  ExamplesLoaded: { failures: Schema.Array(Schema.String) },
  Failed: { message: Schema.String },
  Retried: {},
  Searched: { value: Schema.String },
  Selected: { item: Schema.String },
  PickedScheme: { value: Scheme },
  PickedTheme: { value: Schema.String },
  PickedWidth: { value: Width },
  ToggledCode: { key: Schema.String },
  ClickedCopy: { key: Schema.String, text: Schema.String },
  Copied: { key: Schema.String },
  Acted: { label: Schema.String },
})
export type KitMessage = typeof KitMessage.Type

/** The components' render functions by `<component>/<example>`: code, loaded once from the kit sources, never state. */
const renderers = new Map<string, KitExample['render']>()

/** Keeps the loaded sources' render functions, and answers which sources failed. */
export const registerExamples = (loaded: ReadonlyArray<LoadedSource>): ReadonlyArray<string> => {
  for (const source of loaded)
    for (const entry of source.entries) for (const example of entry.examples) renderers.set(`${entry.id}/${example.id}`, example.render)
  return loaded.flatMap(source => (source.failure === undefined ? [] : [`${source.source}: ${source.failure}`]))
}

export class LoadCatalog extends Command.Service<LoadCatalog>()('ui-kit/LoadCatalog', { args: {}, success: KitMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(kitCatalog, {}).pipe(
          Effect.map(catalog => KitMessage.Loaded({ catalog })),
          Effect.catch(error => Effect.succeed(KitMessage.Failed({ message: `The kit could not be read (${describeError(error)}).` }))),
        )
    }),
  )
}

export class LoadExamples extends Command.Service<LoadExamples>()('ui-kit/LoadExamples', { args: {}, success: KitMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => KitCatalogs.load().pipe(Effect.map(loaded => KitMessage.ExamplesLoaded({ failures: registerExamples(loaded) })))),
  )
}

export class CopySnippet extends Command.Service<CopySnippet>()('ui-kit/CopySnippet', {
  args: { key: Schema.String, text: Schema.String },
  success: KitMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key, text }: { readonly key: string; readonly text: string }) =>
      copyText(text).pipe(
        Effect.map(copied =>
          copied ? KitMessage.Copied({ key }) : KitMessage.Failed({ message: 'Copying is unavailable here: select the code and copy it by hand.' }),
        ),
      ),
    ),
  )
}

const KitModel = Schema.Struct({
  catalog: Schema.NullOr(KitCatalog),
  examplesReady: Schema.Boolean,
  exampleFailures: Schema.Array(Schema.String),
  error: Schema.String,
  query: Schema.String,
  item: Schema.String,
  scheme: Scheme,
  theme: Schema.String,
  width: Width,
  codeShown: Schema.Array(Schema.String),
  copied: Schema.String,
  actions: Schema.Array(Schema.String),
})
type KitModel = typeof KitModel.Type

const actionsKept = 6

const styles = {
  root: css.class({
    boxSizing: 'border-box',
    display: 'grid',
    gridTemplateColumns: '232px minmax(0, 1fr)',
    height: '100%',
    minHeight: 0,
    color: 'fg',
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  /** The sidebar is a column that scrolls: its search keeps its 32 px (44 on a phone) instead of shrinking to fit the list. */
  search: css.class({ flex: 'none' }),
  sidebar: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minHeight: 0,
    overflowY: 'auto',
    paddingBlock: 2,
    paddingInline: 1.5,
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: 'border',
    // The page's own ground (flat-UI council, round 1): a tinted index inside a panel read as a second sidebar.
    backgroundColor: 'bg',
    phone: { borderRightWidth: 0, '[data-kit-selected="true"] > &': { display: 'none' } },
  }),
  main: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2.5,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    paddingBlock: 2.5,
    paddingInline: 3,
    phone: { paddingInline: 1.5, '[data-kit-selected="false"] > &': { display: 'none' } },
  }),
  sectionTitle: css.class({ margin: 0, marginTop: 1.5, paddingInline: 1, fontSize: '2xs', fontWeight: 'medium', color: 'fg-subtle' }),
  navList: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  navItem: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '28px',
    paddingInline: 1,
    border: 'none',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    '&[aria-current="true"]': { backgroundColor: 'bg-active', color: 'fg', fontWeight: 'medium' },
    phone: { minHeight: '44px' },
  }),
  navCount: css.class({ marginInlineStart: 'auto', fontSize: '2xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  back: css.class({ display: 'none', phone: { display: 'inline-flex', alignSelf: 'flex-start' } }),
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, rowGap: 1 }),
  heading: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  title: css.class({ margin: 0, fontSize: 'xl', fontWeight: 'semibold', letterSpacing: 'display' }),
  description: css.class({ margin: 0, maxWidth: '72ch', color: 'fg-muted', fontSize: 'base', lineHeight: 'base' }),
  codeRow: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }),
  code: css.class({
    flex: 1,
    minWidth: 0,
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    overflowX: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'code',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  example: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  exampleHead: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  exampleLabel: css.class({ flex: '1 1 200px', minWidth: 0, margin: 0, fontSize: 'sm', fontWeight: 'medium', phone: { flexBasis: '100%' } }),
  stage: css.class({
    display: 'flex',
    justifyContent: 'center',
    padding: 3,
    borderBottomLeftRadius: 'lg',
    borderBottomRightRadius: 'lg',
    phone: { padding: 1.5 },
  }),
  canvas: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    minWidth: 0,
    minHeight: '72px',
    padding: 2,
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    '&[data-kit-width="phone"]': { maxWidth: '390px', borderWidth: '1px', borderStyle: 'dashed', borderColor: 'border-strong' },
  }),
  exampleCode: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    overflowX: 'auto',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    borderBottomLeftRadius: 'lg',
    borderBottomRightRadius: 'lg',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'code',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  quiet: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: '2xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  block: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  blockTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  table: css.class({ width: '100%', borderCollapse: 'collapse', fontSize: 'sm' }),
  cell: css.class({
    paddingBlock: 0.75,
    paddingInline: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    textAlign: 'start',
    verticalAlign: 'top',
    overflowWrap: 'anywhere',
  }),
  headCell: css.class({ fontWeight: 'medium', color: 'fg-muted', fontSize: '2xs' }),
  mono: css.class({ fontFamily: 'mono', fontSize: '2xs' }),
  grow: css.class({ flex: 1, minWidth: 0 }),
  tokenGrid: css.class({ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 1.5 }),
  tokenCard: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }),
  swatches: css.class({ display: 'flex', gap: 0.5 }),
  swatch: css.class({
    position: 'relative',
    flex: 1,
    height: '48px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  swatchLabel: css.class({
    position: 'absolute',
    insetInlineStart: 0,
    insetBlockStart: 0,
    paddingInline: 0.5,
    borderBottomRightRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: '3xs',
  }),
  tokenName: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  tokenMeta: css.class({ margin: 0, color: 'fg-muted', fontFamily: 'mono', fontSize: '3xs', overflowWrap: 'anywhere' }),
  variable: css.class({
    alignSelf: 'flex-start',
    maxWidth: '100%',
    padding: 0,
    border: 'none',
    borderRadius: 'xs',
    backgroundColor: 'transparent',
    color: 'accent-ink',
    fontFamily: 'mono',
    fontSize: '2xs',
    textAlign: 'start',
    overflowWrap: 'anywhere',
    cursor: 'copy',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px' },
  }),
  radius: css.class({ width: '64px', height: '64px', borderWidth: '2px', borderStyle: 'solid', borderColor: 'accent', backgroundColor: 'accent-subtle' }),
  bar: css.class({ height: '12px', minWidth: '1px', borderRadius: 'xs', backgroundColor: 'accent' }),
  sample: css.class({ margin: 0, color: 'fg', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  shadow: css.class({ height: '64px', borderRadius: 'lg', backgroundColor: 'bg-raised' }),
  overview: css.class({ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', columnGap: 3, rowGap: 0 }),
  overviewCard: css.class({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1,
    minHeight: '36px',
    paddingBlock: 1,
    paddingInline: 0.5,
    // A row of the index, not a tile (DESIGN.md principle 15): one line, the count muted at its end, a hairline under
    // it, as DSH's Capabilities table and jj panel draw their rows; the hover fill marks it.
    border: 'none',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    borderRadius: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px' },
  }),
  overviewTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  overviewText: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  actions: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: '2xs',
    color: 'fg-muted',
  }),
}

/** `c:<component>` or `t:<token group>`; `''` is the overview. */
const componentItem = (id: string) => `c:${id}`
const tokenItem = (id: string) => `t:${id}`

/** The custom properties a preview repaints with in the scheme and theme picked; none follows the page. */
const paintOf = (catalog: KitCatalog, scheme: KitModel['scheme'], theme: string): Html.Style => {
  if (scheme === 'page') return {}
  const variables: Record<`--${string}`, string> = {}
  for (const group of catalog.tokens)
    for (const token of group.tokens) {
      const paint = token.paints.find(entry => entry.theme === theme) ?? token.paints[0]
      if (paint !== undefined) variables[`--${token.variable.replace(/^--/u, '')}`] = paint[scheme]
    }
  return { colorScheme: scheme, ...variables }
}

const KitDef = Html.component({ name: 'UiKit', model: KitModel, message: KitMessage, events: IslandEvents })
type H = Html.H<KitMessage>

const copyButton = (h: H, model: KitModel, key: string, text: string, label = 'Copy') =>
  h.button
    .attr('type', 'button')
    .attr('data-kit-copy', key)
    .attr('aria-label', `${label}: ${key}`)
    .class(styles.quiet)
    .on('click', KitMessage.ClickedCopy({ key, text }))
    .children(model.copied === key ? 'Copied' : label)

const navButton = (h: H, model: KitModel, item: string, label: string, count?: number) =>
  h.li.key(item).children(
    h.button
      .attr('type', 'button')
      .attr('data-kit-item', item)
      .attr('aria-current', model.item === item ? 'true' : undefined)
      .class(styles.navItem)
      .on('click', KitMessage.Selected({ item }))
      .children(h.span.class(truncate).children(label), count !== undefined && h.span.class(styles.navCount).children(String(count))),
  )

const groupsOf = (components: ReadonlyArray<KitComponent>) => [...new Set(components.map(component => component.group))]

const sidebar = (h: H, model: KitModel, shown: KitCatalog) =>
  h.nav
    .attr('aria-label', 'UI kit')
    .attr('data-kit-sidebar', '')
    .class(styles.sidebar)
    .children(
      h.input
        .attr('type', 'search')
        .attr('id', 'ui-kit-search')
        .attr('aria-label', 'Search components and tokens')
        .attr('placeholder', 'Search the kit')
        .attr('autocomplete', 'off')
        .class(classes(panelClasses.input, styles.search))
        .value(model.query)
        .on('input', ({ value }) => KitMessage.Searched({ value })),
      h.ul.class(styles.navList).children(navButton(h, model, '', 'Overview')),
      shown.tokens.length !== 0 && [
        h.h2.class(styles.sectionTitle).children('Tokens'),
        h.ul.class(styles.navList).children(...shown.tokens.map(group => navButton(h, model, tokenItem(group.id), group.title, group.tokens.length))),
      ],
      ...groupsOf(shown.components).map(group => [
        h.h2.key(`group-${group}`).class(styles.sectionTitle).children(group),
        h.ul
          .key(`list-${group}`)
          .class(styles.navList)
          .children(
            ...shown.components
              .filter(component => component.group === group)
              .map(component => navButton(h, model, componentItem(component.id), component.title)),
          ),
      ]),
      shown.components.length === 0 &&
        shown.tokens.length === 0 &&
        h.p.class(styles.overviewText).attr('data-kit-no-match', '').children('No component or token matches.'),
    )

const toolbar = (h: H, model: KitModel, catalog: KitCatalog) =>
  h.div
    .class(styles.toolbar)
    .attr('data-kit-toolbar', '')
    .children(
      h.div.class(panelClasses.filter).children(
        h.span.class(panelClasses.filterLabel).attr('aria-hidden', 'true').children('Scheme'),
        PanelParts.segmented(h, {
          label: 'Scheme',
          value: model.scheme,
          marker: 'data-kit-scheme',
          options: [
            { value: 'page', label: 'Page' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ],
          onPick: value => KitMessage.PickedScheme({ value: value === 'light' || value === 'dark' ? value : 'page' }),
        }),
      ),
      h.div.class(panelClasses.filter).children(
        h.span.class(panelClasses.filterLabel).attr('aria-hidden', 'true').children('Theme'),
        PanelParts.segmented(h, {
          label: 'Theme',
          value: model.theme,
          marker: 'data-kit-theme',
          options: catalog.themes.map(theme => ({ value: theme, label: `${theme[0]?.toUpperCase() ?? ''}${theme.slice(1)}` })),
          onPick: value => KitMessage.PickedTheme({ value }),
        }),
      ),
      h.div.class(panelClasses.filter).children(
        h.span.class(panelClasses.filterLabel).attr('aria-hidden', 'true').children('Width'),
        PanelParts.segmented(h, {
          label: 'Width',
          value: model.width,
          marker: 'data-kit-width',
          options: [
            { value: 'fill', label: 'Fill' },
            { value: 'phone', label: '390 px' },
          ],
          onPick: value => KitMessage.PickedWidth({ value: value === 'phone' ? 'phone' : 'fill' }),
        }),
      ),
    )

const stage = (h: H, model: KitModel, catalog: KitCatalog, ...content: ReadonlyArray<View.Content<KitMessage, KitRequirements>>) =>
  h.div
    .class(styles.stage)
    .attr('data-kit-stage', '')
    .style(paintOf(catalog, model.scheme, model.theme))
    .children(
      h.div
        .class(styles.canvas)
        .attr('data-kit-width', model.width)
        .attr('data-kit-canvas', '')
        .children(...content),
    )

const exampleView = (h: H, model: KitModel, catalog: KitCatalog, component: KitComponent, example: KitComponent['examples'][number]) => {
  const key = `${component.id}/${example.id}`
  const render = renderers.get(key)
  const codeOpen = model.codeShown.includes(key)
  return h.section
    .key(key)
    .attr('data-kit-example', key)
    .attr('aria-label', example.label)
    .class(styles.example)
    .children(
      h.div
        .class(styles.exampleHead)
        .children(
          h.h3.class(styles.exampleLabel).children(example.label),
          h.span.class(panelClasses.chips).children(...example.states.map(state => h.span.key(state).class(panelClasses.chip).children(state))),
          h.button
            .attr('type', 'button')
            .attr('aria-pressed', String(codeOpen))
            .attr('data-kit-code-toggle', key)
            .class(styles.quiet)
            .on('click', KitMessage.ToggledCode({ key }))
            .children('Code'),
          copyButton(h, model, key, example.code),
        ),
      stage(
        h,
        model,
        catalog,
        render === undefined
          ? h.p.class(styles.overviewText).children(model.examplesReady ? 'This example is not in the loaded kit; reload the page.' : 'Loading…')
          : render(h, label => KitMessage.Acted({ label: `${component.title}: ${label}` })),
      ),
      codeOpen && h.pre.class(styles.exampleCode).attr('data-kit-code', key).children(example.code),
    )
}

const componentView = (h: H, model: KitModel, catalog: KitCatalog, component: KitComponent) =>
  h.article
    .attr('data-kit-component', component.id)
    .class(styles.block)
    .children(
      h.div.class(styles.heading).children(h.h2.class(styles.title).children(component.title), h.p.class(styles.description).children(component.description)),
      h.div
        .class(styles.codeRow)
        .children(h.pre.class(styles.code).children(component.source), copyButton(h, model, `${component.id}:import`, component.source)),
      toolbar(h, model, catalog),
      ...component.examples.map(example => exampleView(h, model, catalog, component, example)),
      h.section
        .class(styles.block)
        .attr('aria-label', 'Usage')
        .children(
          h.h3.class(styles.blockTitle).children('Usage'),
          h.div
            .class(styles.codeRow)
            .children(h.pre.class(styles.code).children(component.usage), copyButton(h, model, `${component.id}:usage`, component.usage)),
        ),
      component.props.length !== 0 &&
        h.section
          .class(styles.block)
          .attr('aria-label', 'Props')
          .children(
            h.h3.class(styles.blockTitle).children('Props'),
            h.table
              .class(styles.table)
              .children(
                h.thead.children(
                  h.tr.children(
                    ...['Name', 'Type', 'Default', 'Description'].map(name => h.th.key(name).class(classes(styles.cell, styles.headCell)).children(name)),
                  ),
                ),
                h.tbody.children(
                  ...component.props.map(prop =>
                    h.tr
                      .key(prop.name)
                      .children(
                        h.td.class(classes(styles.cell, styles.mono)).children(prop.name),
                        h.td.class(classes(styles.cell, styles.mono)).children(prop.type),
                        h.td.class(classes(styles.cell, styles.mono)).children(prop.default ?? '—'),
                        h.td.class(styles.cell).children(prop.description),
                      ),
                  ),
                ),
              ),
          ),
    )

/** How one token is shown, by its group: a swatch, a square, a bar, a sample, a raised card, or its value alone. */
const tokenSample = (h: H, model: KitModel, group: KitTokenGroup, token: KitToken) => {
  const variable = `var(${token.variable})`
  if (token.paints.length > 0 && group.id !== 'elevation') {
    const paint = token.paints.find(entry => entry.theme === model.theme) ?? token.paints[0]
    return h.div.class(styles.swatches).children(
      h.div
        .class(styles.swatch)
        .style({ backgroundColor: paint?.light ?? variable })
        .children(h.span.class(styles.swatchLabel).children('light')),
      h.div
        .class(styles.swatch)
        .style({ backgroundColor: paint?.dark ?? variable })
        .children(h.span.class(styles.swatchLabel).children('dark')),
    )
  }
  switch (group.id) {
    case 'colors':
      return h.div.class(styles.swatch).style({ backgroundColor: variable })
    case 'radii':
      return h.div.class(styles.radius).style({ borderRadius: variable })
    case 'spacing':
      return h.div.class(styles.bar).style({ width: variable })
    case 'fontSizes':
      return h.p.class(styles.sample).style({ fontSize: variable }).children('The quick brown fox')
    case 'fontWeights':
      return h.p.class(styles.sample).style({ fontWeight: variable }).children('The quick brown fox')
    case 'lineHeights':
      return h.p.class(styles.sample).style({ lineHeight: variable, whiteSpace: 'normal' }).children('Two lines of text show the leading between them.')
    case 'letterSpacings':
      return h.p.class(styles.sample).style({ letterSpacing: variable }).children('The quick brown fox')
    case 'fonts':
      return h.p.class(styles.sample).style({ fontFamily: variable }).children('The quick brown fox 0123')
    case 'shadows':
    case 'elevation':
      return h.div.class(styles.shadow).style({ boxShadow: variable })
    default:
      return null
  }
}

const tokensView = (h: H, model: KitModel, catalog: KitCatalog, group: KitTokenGroup) =>
  h.article
    .attr('data-kit-tokens', group.id)
    .class(styles.block)
    .children(
      h.div
        .class(styles.heading)
        .children(h.h2.class(styles.title).children(group.title), h.p.class(styles.description).children(`${group.tokens.length} tokens`)),
      group.id === 'elevation' && toolbar(h, model, catalog),
      group.id === 'elevation'
        ? stage(h, model, catalog, h.div.class(styles.tokenGrid).children(...group.tokens.map(token => tokenCard(h, model, group, token))))
        : h.div.class(styles.tokenGrid).children(...group.tokens.map(token => tokenCard(h, model, group, token))),
    )

const tokenCard = (h: H, model: KitModel, group: KitTokenGroup, token: KitToken) =>
  h.div
    .key(token.name)
    .attr('data-kit-token', `${group.id}.${token.name}`)
    .class(styles.tokenCard)
    .children(
      tokenSample(h, model, group, token),
      h.p.class(styles.tokenName).children(token.name),
      h.button
        .attr('type', 'button')
        .attr('data-kit-copy', token.variable)
        .attr('aria-label', `Copy var(${token.variable})`)
        .class(styles.variable)
        .on('click', KitMessage.ClickedCopy({ key: token.variable, text: `var(${token.variable})` }))
        .children(model.copied === token.variable ? 'Copied' : token.variable),
      h.p.class(styles.tokenMeta).children(token.value),
    )

const overviewCard = (h: H, item: string, title: string, text: string) =>
  h.button
    .key(item)
    .attr('type', 'button')
    .attr('data-kit-card', item)
    .class(styles.overviewCard)
    .on('click', KitMessage.Selected({ item }))
    .children(h.p.class(styles.overviewTitle).children(title), h.p.class(styles.overviewText).children(text))

/** shadcn's components index, then Panda Studio's token pages: what a view uses first, what it resolves to after. */
const overview = (h: H, shown: KitCatalog) =>
  h.div
    .class(styles.block)
    .attr('data-kit-overview', '')
    .children(
      h.div.class(styles.heading).children(h.h2.class(styles.title).children('UI kit')),
      ...groupsOf(shown.components).map(group =>
        h.section
          .key(`overview-${group}`)
          .class(styles.block)
          .attr('aria-label', group)
          .children(
            h.h3.class(styles.blockTitle).children(group),
            h.div
              .class(styles.overview)
              .children(
                ...shown.components
                  .filter(component => component.group === group)
                  .map(component =>
                    overviewCard(
                      h,
                      componentItem(component.id),
                      component.title,
                      `${component.examples.length} example${component.examples.length === 1 ? '' : 's'}`,
                    ),
                  ),
              ),
          ),
      ),
      shown.tokens.length !== 0 &&
        h.section
          .class(styles.block)
          .attr('aria-label', 'Tokens')
          .children(
            h.h3.class(styles.blockTitle).children('Tokens'),
            h.div
              .class(styles.overview)
              .children(...shown.tokens.map(group => overviewCard(h, tokenItem(group.id), group.title, `${group.tokens.length} tokens`))),
          ),
    )

const itemView = (h: H, model: KitModel, catalog: KitCatalog, shown: KitCatalog) => {
  if (model.item === '') return overview(h, shown)
  const component = catalog.components.find(entry => componentItem(entry.id) === model.item)
  if (component !== undefined) return componentView(h, model, catalog, component)
  const group = catalog.tokens.find(entry => tokenItem(entry.id) === model.item)
  if (group !== undefined) return tokensView(h, model, catalog, group)
  return PanelParts.empty(h, {
    icon: panelIcons.search,
    title: 'Not in the kit',
    text: `Nothing is called ${model.item.slice(2)}.`,
    action: { label: 'Overview', onPress: KitMessage.Selected({ item: '' }) },
  })
}

const mainView = (h: H, model: KitModel, catalog: KitCatalog, shown: KitCatalog) => [
  model.item === ''
    ? null
    : h.button
        .attr('type', 'button')
        .attr('data-kit-back', '')
        .class(classes(styles.quiet, styles.back))
        .on('click', KitMessage.Selected({ item: '' }))
        .children('← All'),
  itemView(h, model, catalog, shown),
]

export const KitNoDeps = KitDef.make({
  init: $ =>
    $.set({
      catalog: null,
      examplesReady: false,
      exampleFailures: [],
      error: '',
      query: '',
      item: '',
      scheme: 'page',
      theme: 'default',
      width: 'fill',
      codeShown: [],
      copied: '',
      actions: [],
    }).run(
      LoadCatalog.make(),
      LoadExamples.make(),
      kitUrl.load(values => KitMessage.ReadUrl(values)),
    ),
  update: {
    ReadUrl: ($, values) => $.evolve({ query: values.q, item: values.item, scheme: values.scheme, theme: values.theme, width: values.width }),
    Loaded: ($, { catalog }) => $.evolve({ catalog, error: '' }),
    ExamplesLoaded: ($, { failures }) => $.evolve({ examplesReady: true, exampleFailures: [...failures] }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Retried: $ => $.evolve({ error: '' }).run(LoadCatalog.make()),
    Searched: ($, { value }) => $.evolve({ query: value }).run(kitUrl.save({ q: value })),
    Selected: ($, { item }) => $.evolve({ item }).run(kitUrl.save({ item }, 'push')),
    PickedScheme: ($, { value }) => $.evolve({ scheme: value }).run(kitUrl.save({ scheme: value })),
    // A theme repaints a scheme: picked while the page's scheme shows, it starts from light.
    PickedTheme: ($, { value }) => {
      const scheme = $.model.scheme === 'page' ? 'light' : $.model.scheme
      return $.evolve({ theme: value, scheme }).run(kitUrl.save({ theme: value, scheme }))
    },
    PickedWidth: ($, { value }) => $.evolve({ width: value }).run(kitUrl.save({ width: value })),
    ToggledCode: ($, { key }) =>
      $.evolve({ codeShown: $.model.codeShown.includes(key) ? $.model.codeShown.filter(shown => shown !== key) : [...$.model.codeShown, key] }),
    ClickedCopy: ($, { key, text }) => $.run(CopySnippet.make({ key, text })),
    Copied: ($, { key }) => $.evolve({ copied: key }),
    Acted: ($, { label }) => $.evolve({ actions: [label, ...$.model.actions].slice(0, actionsKept) }),
  },
  subscriptions: () => [Subscription.make('kitUrl', kitUrl.changes.pipe(Stream.map(values => KitMessage.ReadUrl(values))))],
  view: (h, model) => {
    const catalog = model.catalog
    if (catalog === null)
      return h.div
        .attr('data-panel-page', '')
        .class(panelClasses.page)
        .children(
          model.error === ''
            ? PanelParts.loading(h, { label: 'Reading the kit' })
            : PanelParts.error(h, {
                message: model.error,
                recovery: 'Turn the UI kit plugin on (notre plugins enable ui-kit), then retry.',
                action: { label: 'Retry', onPress: KitMessage.Retried() },
              }),
        )
    if (catalog.components.length === 0 && catalog.tokens.length === 0)
      return h.div
        .attr('data-panel-page', '')
        .class(panelClasses.page)
        .children(
          PanelParts.empty(h, {
            icon: panelIcons.inbox,
            title: 'The kit is empty',
            text: 'A package lists its components by exporting ./kit-entries; the tokens come from the design preset.',
            marker: 'data-kit-empty',
          }),
        )
    const shown = KitCatalogs.filter(catalog, model.query)
    const failures = [...catalog.failures.map(failure => `${failure.source}: ${failure.message}`), ...model.exampleFailures]
    return h.div
      .attr('data-ui-kit', '')
      .attr('data-kit-selected', String(model.item !== ''))
      .class(styles.root)
      .children(
        sidebar(h, model, shown),
        h.main.class(styles.main).children(
          model.error !== '' && PanelParts.error(h, { message: model.error }),
          failures.length !== 0 &&
            PanelParts.error(h, {
              message: `Not listed: ${failures.join('; ')}`,
              recovery: 'Fix the import of that kit-entries module, then reload the page.',
            }),
          ...mainView(h, model, catalog, shown),
          model.actions.length !== 0 &&
            h.section
              .class(styles.block)
              .attr('aria-label', 'Actions')
              .children(
                h.h3.class(styles.blockTitle).children('Actions'),
                h.ol
                  .class(styles.actions)
                  .attr('aria-live', 'polite')
                  .attr('data-kit-actions', '')
                  .children(...model.actions.map((action, index) => h.li.key(`${index}-${action}`).children(action))),
              ),
        ),
      )
  },
})

/** The panel on Effect UI: the catalog through the page's connection, the examples from the bundled kit sources. */
export const Kit = KitNoDeps.pipe(Component.provide([LoadCatalog.layer, LoadExamples.layer, CopySnippet.layer]))

export default { component: Kit, events: IslandEvents } satisfies IslandModule
