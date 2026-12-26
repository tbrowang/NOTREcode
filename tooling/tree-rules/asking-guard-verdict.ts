import { Effect } from 'effect'
import { askingGuards, type AskingFact } from './rules/asking-guards.ts'
import type { TreeVerdict } from './verdict.ts'

/** The files that ask, or write a settings file themselves, and need no mark: each with why. */
const settled: ReadonlyMap<string, string> = new Map([
  ['packages/runtime/src/plugin-switch.ts', 'compares the marked settings before it writes'],
  ['packages/runtime/src/sharing.ts', 'writes what it recognised about the database, no setting'],
  ['plugins/plugin-manager/src/manager.ts', 'compares the marked settings before it writes (`admitPerson`)'],
  ['plugins/plugin-manager/src/pack-engine.ts', 'writes the record of an installed pack; its settings go through the manager'],
  ['plugins/plugin-manager/src/whats-new.ts', 'writes what a person has read, no setting'],
  ['plugins/portals/src/plugin.ts', 'asks about its own operations alone, which are gone when it is off'],
  ['plugins/triggers/src/arming.ts', 'asks about its own operations alone, which are gone when it is off'],
  ['plugins/web-auth/src/plugin.ts', 'asks about its own operation alone, which is gone when it is off'],
])

const verdictFile = 'tooling/tree-rules/asking-guard-verdict.ts'
const pluginOf = (file: string) => file.split('/', 2).join('/')

/** What asks or writes settings with neither the mark nor a reason, and the reasons that are no longer needed. */
export const judgeAskingGuards = (found: ReadonlyMap<string, AskingFact>, reasons: ReadonlyMap<string, string> = settled) => {
  const marked = new Set([...found].filter(([, fact]) => fact === 'marked').map(([file]) => pluginOf(file)))
  const open = [...found].filter(([file, fact]) => fact === 'writes settings' || (fact === 'asks' && !marked.has(pluginOf(file))))

  return [
    ...open
      .filter(([file]) => !reasons.has(file))
      .map(([file, fact]) => ({
        file,
        message:
          fact === 'asks'
            ? `${file} asks a person before a call, and an agent could switch it off: set personSettings: ['enabled'] in ${pluginOf(file)}/src/builtin.ts, or list the file in ${verdictFile} with why not`
            : `${file} writes a JSON file itself: write settings through ConfigStore, which refuses an agent the ones a person sets, or list the file in ${verdictFile} with what it writes`,
      })),
    ...[...reasons.keys()]
      .filter(file => !open.some(([name]) => name === file))
      .map(file => ({ file: verdictFile, message: `stale entry: ${file} needs no reason any more; delete it` })),
  ]
}

export const askingGuardVerdict: TreeVerdict = {
  id: askingGuards.id,
  title: 'a guard that asks a person is switched off by a person alone, and settings are written where that is checked',
  judge: ({ tree }) => Effect.sync(() => judgeAskingGuards(tree.factsOf(askingGuards))),
}
