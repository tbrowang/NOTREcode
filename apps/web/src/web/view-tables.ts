import type { IslandModule } from '@notrecode/web-plugin'
import type { ShellBodyRequirements } from './shell/shell-layout.ts'

/**
 * The page's view table, the only way its views load (`view-manifest.ts`): the plugins' (`plugin-islands.gen.ts`). At
 * first the page's own, named by the page's build; once a newer build is served and its shell is the page's own,
 * `adopt` points it at that build's table, so the next load of a view fetches its new chunk (`build-skew.ts` swaps
 * the drawn ones). Each view also says here which layout keys draw it, so a swap knows which bodies to load again.
 */

export type PluginTable = Readonly<Record<string, () => Promise<{ readonly default: IslandModule<unknown, ShellBodyRequirements> }>>>
export interface Tables {
  readonly plugins: () => Promise<PluginTable>
}

/** The build this page was served with; a page from a dev server has none. */
export const pageBuild = (): string | undefined => document.querySelector('meta[name="notrecode-build"]')?.getAttribute('content') ?? undefined

/**
 * A served build's table: the fixed name, with the build's id in the query. The name alone never changes, so a host that
 * sends no `Cache-Control` (a static page for paired phones) lets a browser answer it from its cache for hours: the page of
 * a new build then drew the old build's views, their contracts were refused, and every reload asked for another one.
 * The same source built again, so the same shape; checked by the export the page calls, never assumed.
 */
export const servedPlugins = (build: string): Promise<PluginTable> =>
  import(/* @vite-ignore */ `/views/plugin-islands.js?build=${encodeURIComponent(build)}`).then((module: { readonly pluginIslands?: PluginTable }) => {
    if (module.pluginIslands === undefined) throw new Error('the served plugin table has no pluginIslands')
    return module.pluginIslands
  })

let current: Tables = {
  plugins: () => {
    const build = pageBuild()
    // The import by module is the dev server's, and what makes a build write the table.
    return build === undefined ? import('./plugin-islands.gen.ts').then(module => module.pluginIslands) : servedPlugins(build)
  },
}

/** Manifest key (`plugin:<module>`) → the layout keys that drew it on this page. */
const drawn = new Map<string, Set<string>>()

export const ViewTables = {
  plugins: (): Promise<PluginTable> => current.plugins(),
  adopt: (tables: Tables): void => {
    current = tables
  },
  /** A plugin island drawn as a panel (its id) or a slot item (`slot:<slot>/<id>`, the layout's slot key). */
  drewPlugin: (entry: { readonly id: string; readonly module: string; readonly slot?: string | undefined }): void =>
    record(`plugin:${entry.module}`, entry.slot === undefined ? entry.id : `slot:${entry.slot}/${entry.id}`),
  /** The layout keys that drew the view under a manifest key. */
  drawnBy: (key: string): ReadonlyArray<string> => [...(drawn.get(key) ?? [])],
}

const record = (key: string, layoutKey: string) => {
  const keys = drawn.get(key) ?? new Set<string>()
  keys.add(layoutKey)
  drawn.set(key, keys)
}
