import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { classes, truncate } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Option, Schema } from 'effect'

/**
 * A `package.json` read as a project page, the way VS Code's NPM Scripts view and WebStorm's package.json gutter read it:
 * the name, version and description on top, each script a row with its command and a Run button (VS Code's ▶ beside
 * each script), then the dependencies as name and version tables (GitHub's dependency graph rows). The source stays one
 * press away; a file that does not parse as a manifest is drawn as source only.
 */

const Versions = Schema.optionalKey(Schema.Record(Schema.String, Schema.String))

const PackageManifest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  license: Schema.optionalKey(Schema.String),
  packageManager: Schema.optionalKey(Schema.String),
  scripts: Versions,
  dependencies: Versions,
  devDependencies: Versions,
  peerDependencies: Versions,
  optionalDependencies: Versions,
})
type PackageManifest = typeof PackageManifest.Type

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PackageManifest))

/** The manifest the text holds, or none when it is not JSON or not shaped like one (a draft half-typed, a broken file). */
const manifestOf = (text: string): PackageManifest | undefined => Option.getOrUndefined(decodeManifest(text))

/** The lock files that name a package manager, as VS Code's `npm.packageManager: auto` reads them. */
const lockFiles: ReadonlyArray<readonly [string, string]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
]

const managers = new Set(['pnpm', 'yarn', 'bun', 'npm'])

/** Which package manager runs the scripts: the manifest's `packageManager`, else a lock file beside it, else npm. */
const managerOf = (input: { readonly manifest: PackageManifest; readonly siblings: ReadonlyArray<string> }) => {
  const declared = input.manifest.packageManager?.split('@')[0] ?? ''
  if (managers.has(declared)) return declared
  return lockFiles.find(([file]) => input.siblings.includes(file))?.[1] ?? 'npm'
}

/** A folder as one shell word: quoted only when it holds something a shell would read. */
const shellWord = (word: string) => (/^[\w./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)

/** What Run types into a new terminal: the script, from the manifest's own folder when it is not the workspace root. */
const scriptCommand = (input: { readonly manager: string; readonly folder: string; readonly script: string }) => {
  const run = `${input.manager} run ${shellWord(input.script)}`
  return input.folder === '' ? run : `cd ${shellWord(input.folder)} && ${run}`
}

const section = css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 })
const sectionTitle = css.class({
  display: 'flex',
  alignItems: 'baseline',
  gap: 0.75,
  margin: 0,
  fontSize: 'md',
  fontWeight: 'semibold',
  color: 'fg',
})
const count = css.class({ fontSize: 'xs', fontWeight: 'normal', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' })
const list = css.class({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'md',
  overflow: 'hidden',
})
const rowBase = {
  display: 'flex',
  alignItems: 'center',
  gap: 1.5,
  minHeight: '36px',
  paddingInline: 1.5,
  borderTopWidth: '1px',
  borderTopStyle: 'solid',
  borderTopColor: 'border',
  '&:first-child': { borderTopWidth: 0 },
  phone: { minHeight: '48px' },
} as const

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: '880px', padding: 3, paddingBottom: 4, phone: { padding: 2 } }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75 }),
  titleRow: css.class({ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 1 }),
  name: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  version: css.class({ fontFamily: 'mono', fontSize: 'sm', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  description: css.class({ margin: 0, fontSize: 'base', color: 'fg-muted' }),
  license: css.class({ fontSize: 'xs', color: 'fg-subtle' }),
  section,
  sectionTitle,
  count,
  list,
  script: css.class(rowBase, { _hover: { backgroundColor: 'bg-hover' } }),
  scriptName: css.class({ flex: 'none', minWidth: '96px', maxWidth: '40%', fontFamily: 'mono', fontSize: 'sm', fontWeight: 'medium', color: 'fg' }),
  scriptCommand: css.class({ flex: '1 1 0px', minWidth: 0, fontFamily: 'mono', fontSize: 'sm', color: 'fg-muted' }),
  dependency: css.class(rowBase, { minHeight: '30px', phone: { minHeight: '40px' } }),
  dependencyName: css.class({ flex: '1 1 0px', minWidth: 0, fontFamily: 'mono', fontSize: 'sm', color: 'fg' }),
  dependencyVersion: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'sm', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  run: css.class({ flex: 'none' }),
}

/** The dependency tables, in the order npm documents the fields; an absent or empty one is left out. */
const dependencyFields = [
  ['dependencies', 'Dependencies'],
  ['devDependencies', 'Dev dependencies'],
  ['peerDependencies', 'Peer dependencies'],
  ['optionalDependencies', 'Optional dependencies'],
] as const

const sorted = (record: Readonly<Record<string, string>> | undefined) => Object.entries(record ?? {}).sort(([one], [other]) => one.localeCompare(other))

/**
 * The manifest as a page, or null when `text` is not one (the viewer then draws the source). `run` is the message a
 * script's Run sends with the command to type; the island turns it into the terminal's page command.
 */
const view = <Msg>(
  h: Html.H<Msg>,
  input: { readonly text: string; readonly folder: string; readonly siblings: ReadonlyArray<string>; readonly run: (command: string) => Msg },
): View.Children<Msg>[number] | null => {
  const manifest = manifestOf(input.text)
  if (manifest === undefined) return null
  const manager = managerOf({ manifest, siblings: input.siblings })
  // Scripts keep the manifest's order, as VS Code's NPM Scripts view does: a project lists dev and test first on purpose.
  const scripts = Object.entries(manifest.scripts ?? {})
  return h.div
    .attr('data-files-package', manifest.name ?? '')
    .class(styles.page)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.div
            .class(styles.titleRow)
            .children(
              h.h2.class(styles.name).children(manifest.name ?? 'Unnamed package'),
              manifest.version !== undefined && h.span.attr('data-files-package-version', '').class(styles.version).children(manifest.version),
              manifest.license !== undefined && h.span.class(styles.license).children(manifest.license),
            ),
          manifest.description !== undefined && h.p.class(styles.description).children(manifest.description),
        ),
      scripts.length !== 0 &&
        h.section
          .attr('aria-label', 'Scripts')
          .class(styles.section)
          .children(
            h.h3.class(styles.sectionTitle).children('Scripts', h.span.class(styles.count).children(String(scripts.length))),
            h.ul.class(styles.list).children(
              ...scripts.map(([name, command]) => {
                const typed = scriptCommand({ manager, folder: input.folder, script: name })
                return h.li
                  .key(name)
                  .attr('data-files-script', name)
                  .class(styles.script)
                  .children(
                    h.span.class(classes(styles.scriptName, truncate)).children(name),
                    h.span.attr('data-tip', command).class(classes(styles.scriptCommand, truncate)).children(command),
                    h.button
                      .attr('type', 'button')
                      .attr('data-files-run', name)
                      .attr('aria-label', `Run ${name} in a terminal`)
                      .attr('data-tip', typed)
                      .class(classes(buttonClasses.ghostSm, styles.run))
                      .on('click', input.run(typed))
                      .children(h.span.attr('aria-hidden', 'true').class(iconMasks.play), 'Run'),
                  )
              }),
            ),
          ),
      ...dependencyFields.map(([field, title]) => {
        const rows = sorted(manifest[field])
        if (rows.length === 0) return null
        return h.section
          .key(field)
          .attr('aria-label', title)
          .attr('data-files-dependencies', field)
          .class(styles.section)
          .children(
            h.h3.class(styles.sectionTitle).children(title, h.span.class(styles.count).children(String(rows.length))),
            h.ul.class(styles.list).children(
              ...rows.map(([name, version]) =>
                h.li
                  .key(name)
                  .attr('data-files-dependency', name)
                  .class(styles.dependency)
                  .children(h.span.class(classes(styles.dependencyName, truncate)).children(name), h.span.class(styles.dependencyVersion).children(version)),
              ),
            ),
          )
      }),
    )
}

/** The package.json page: its view, and the pure parts a test reads without a page. */
export class FilesPackage {
  static readonly view = view
  static readonly manifestOf = manifestOf
  static readonly scriptCommand = scriptCommand
}
