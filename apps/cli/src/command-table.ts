/* oxlint-disable antislop/no-export-bag -- this module is the one command table: help, completion, docs, the alias build and their tests read the entries, the groups and the groups’ letters from it. */
import { contributedEntries } from './contributed-index.ts'

/**
 * The command table: every `notre` command, what it calls and what `--json` prints. Help text, slash commands in the REPL,
 * shell completion (`notre __complete`), `notre guide commands` and the invariant tests all read this one list, so they
 * cannot disagree. Plain data: importing it costs nothing at startup.
 */

/** What a command calls. A command that changes or reads domain state names its operations; anything else is a documented local action. */
export type CommandTarget =
  | { readonly kind: 'operations'; readonly operations: ReadonlyArray<string> }
  /** `ops run` / `ops watch`: whichever operation the caller names. */
  | { readonly kind: 'any-operation' }
  | { readonly kind: 'local'; readonly action: string }

/**
 * Live candidates for the first positional argument, resolved by `notre __complete`. `{ list }`: the ids an exposed list
 * operation returns (generated commands).
 */
export type ArgumentCompletion = 'operation' | 'thread' | 'run' | 'agent' | 'shell' | 'chapter' | 'group' | { readonly list: string; readonly rows?: string }

export interface CommandEntry {
  /** Words after `notre`, space-separated (`threads list`). The root command is the empty path. */
  readonly path: string
  readonly summary: string
  readonly target: CommandTarget
  /** What stdout holds with `--json` (shape only; `notre ops describe <id>` has the exact schema). */
  readonly json: string
  readonly complete?: ArgumentCompletion | undefined
  /** Parsed but never listed (help, completion, guide). */
  readonly hidden?: boolean
  /** Long-running or process-owning commands cannot run as a REPL slash command. */
  readonly repl?: false | undefined
  /**
   * Exposed operations this hand-written command stands in for at another path, so no `notre <group> <verb>` is generated
   * for them (`wake` replaces `wake.me`). A hand-written command at the generated path overrides it without this.
   */
  readonly replaces?: ReadonlyArray<string> | undefined
  /** Generated from an exposed operation (`exposed/plan.ts`), never written in this file. */
  readonly generated?: true
  /** The plugin owning this static command contribution. */
  /**
   * An interactive surface no plugin owns (`repl`, `tui`): the pre-boot off-plugin lookup and the cached manifest are
   * skipped for it, because nothing it opens with depends on which plugins this installation has on.
   */
  readonly interactive?: true
  /**
   * Its positionals are arguments and no generated verb is ever placed below it (`completions zsh`): the CLI never boots
   * a runtime to refresh the command table for it, which a starting server would hold up.
   */
  readonly verbless?: true
  readonly plugin?: string
  /**
   * How this command reaches another installation, or why it cannot leave this process. A command that calls operations
   * without a field is a known gap, listed in `apps/cli/test/remote-coverage.test.ts`.
   */ readonly remote?:
    | /** `--url`: it calls a server that runs elsewhere for good (`notre fleet enroll`). */
      { readonly via: 'url' }
    /** Takes `--remote` / `--remote-url` like generated commands: this local command can make its calls on the server. */
    | { readonly via: 'remote' }
    /** Stays in this process, for this reason (a boot-time-only action, this machine's own identity, …). */
    | { readonly localOnly: string }
  /**
   * One of the everyday commands `notre --help` lists: declared beside the command, so the CLI holds no list of them. A
   * plugin's command declares it on its own manifest row or exposure instead (`PluginCliCommand.featured`).
   */
  readonly featured?: true
  /**
   * The one-letter shorthand this command also answers to (`notre t l` is `notre threads list`), declared here beside the
   * command and never computed from the tree: `command-aliases.ts` builds the one table these declarations add up to and
   * refuses two commands at one level that claim the same letter. A plugin declares its own on its manifest row
   * (`PluginCliCommand.alias`), and a group in `commandGroupAliases` below.
   */
  readonly alias?: string | undefined
}

const ops = (...operations: ReadonlyArray<string>): CommandTarget => ({ kind: 'operations', operations })
const local = (action: string): CommandTarget => ({ kind: 'local', action })

/** Group nodes have no handler of their own (except `ops`, whose bare form lists the registry). */
interface CommandGroupDescriptions {
  readonly [group: string]: string
}

export const commandGroups: CommandGroupDescriptions = {
  threads: 'Threads and their messages.',
  'threads remote': 'Threads another installation shared with a participant whose key lives here.',
  agents: 'Agents: the configured presets with their model, approval mode and tools.',
  models: 'Language models the installed providers offer.',
  runs: 'Durable runs: list, show, timeline, watch, follow, stop, approve, reject, cancel, pause, resume, retry. For runs inspect, enable tracing: notre plugins enable tracing.',
  server: 'The shared terminal server: one daemon per home, build and secret set, hosting one runtime per project. It starts on demand.',
  triggers: 'Triggers: what wakes an agent or starts work (timers, runs, threads, processes, tests, events, webhooks, polls, scripts, PRs) and why each fired.',
  review: 'Review gates: agent work held for your decision (diff, commands, summary); accept, request changes with line comments, or reject.',
  envelopes: 'Approval envelopes: approve a scope once for a thread or run; asking calls inside it run, the rest still ask.',
  plugins: 'Plugins: list, inspect, install (directory, git, npm), update, sync, remove, enable, disable, configure; hot plugin versions.',
  packs: 'Packs: plugins and config presets, agents, skills, triggers, MCP servers and prompts installed (and removed) in one step; Claude Code plugins too.',
  presets: 'Presets: browse, preview and apply named plugin and configuration recipes.',
  skills: 'Skills: SKILL.md folders installed by packs or kept in the project (.agents/skills), read on demand.',
  workspaces: "One JJ workspace per thread: create, inspect, snapshot, integrate a thread's work onto its base, remove.",
  vcs: 'Version control history of a jj or git repository: the revision graph, one revision, fetch, push and undo.',
  vision: 'Images for models that cannot read them: `notre vision look <image>` has a model with vision describe it or answer a question.',
  memory: 'Durable notes and ranked search.',
  drafts: 'Shared drafts: several people and agents co-edit one document with a CRDT, with a resumable live feed.',
  drop: 'Drop: send one text, file or sealed secret to a paired device, a person in a thread or another installation.',
  spaces:
    'Spaces: a titled tree of Markdown pages a thread, a project or the team shares; people and agents edit a page at the same time, with a history and a rewind.',
  'spaces page': 'The pages of a space: create, read, write, append, patch, move, rename, remove, history, restore.',
  invites: 'Invitations into a thread: a browser link for one person or anyone, as a viewer or a member; list who joined and revoke access.',
  layout: "The web panel layout: this device's arrangement, reset to the default, named presets.",
  ui: 'The UI plugins contribute: panel kinds and slot items, with their order and where their code loads from.',
  config: 'Settings: what differs from the defaults and where each value comes from; set, unset, search, export, import, edit.',
  secrets:
    'Stored keys: put a pasted credential on this machine behind a backend (OS keyring, plain 0600 file, a vault), delete one, and see every store with the one command that makes it usable.',
  servers: 'Servers this CLI can reach: pair a remote `notre serve` with a one-time code so `--server <name>` sends its calls there with that server’s token.',
  checkpoints: 'Rewind points taken at every agent turn start: list them, see what changed, rewind files and conversation.',
  portals: 'A thread’s local dev server, opened to the people who may read the thread: list, open, close, extend, link, ticket, attach.',
  processes: 'Long-running processes (dev servers, watchers) under a supervisor that survives restarts.',
  replay: 'Record a session to a .notrereplay and play one back offline, with no kernel, socket or file reached.',
  code: 'Code intelligence: language-server diagnostics.',
  mcp: 'MCP: serve the exposed tools to MCP clients, and use MCP servers as operations.',
  tools: 'Tools exposed to agents and MCP clients: list, search, describe or call one.',
  page: 'An open NOTREcode web page: list and call the WebMCP tools it registered, through the Chrome DevTools protocol.',
  fleet: "This installation's fleet coordinator (`notre config set fleet.enabled true`, hosted by `notre serve`).",
  worker: 'Fleet workers: dial out to a coordinator and serve its work.',
  'worker cache':
    'The blobs a worker downloaded and the snapshots it materialized: the disk a machine holds after it drains, cleared by the machine that served it.',
  compute: 'On-demand workers (fleet.compute): provision a machine with a provider (local, ssh, docker), list, show, release.',
  tests: 'Run test files through the fleet: planned here or sharded across workers.',
  federation: 'Share individual threads with another installation (`notre config set federation.enabled true`).',
  discovery: 'Public discovery over federation: opt-in signed entries for agents, skills, packs and compute offers; search peers.',
  devices: 'Phones and other devices paired through the relay: list them, confirm one by its match code, revoke one.',
  relay: 'The end-to-end encrypted relay this installation is reachable through.',
  accounts: 'Provider accounts used through their official CLIs: list, add, sign in, enable or disable them, and provision one onto another machine.',
  'accounts provision': 'Hand one account to another enrolled machine: plan it, approve the plan, send it, list and revoke what was sent.',
  artifacts: 'Stored files and images: attachments, tool screenshots; put, get, list, remove and prune them.',
  watchtower: 'Watch related harnesses (t3code, OpenCode, DSH, pi, Claude Code, Codex, dshfiles) and keep the comparison current.',
  sessions: 'Search archive of Claude Code, Codex, opencode, pi and DSH sessions and notrecode threads: local, read only, redacted.',
  lkg: 'Last known good build: a pinned, health-gated copy of the CLI that `notre-lkg` runs when the main build is broken.',
  compositions: 'Compositions: how operations compose, as versioned data; history, diff, rollback, proposals a person approves, building blocks.',
  hooks: 'Claude Code / Codex hooks (hooks.json, .claude/settings.json) running as contributions: list, approve, revoke, history.',
  backup: 'Back up the whole installation to one archive (database, config, plugins, lockfile, trust) and restore it into this or a fresh home.',
  traces: 'Traces the tracing plugin kept locally: list them, open one as a span tree; `notre traces list --run-id <run>` joins them with a run.',
  health: 'Background failures that would otherwise only be logged, each with a recovery hint; dismiss one once fixed.',
}

/**
 * The one-letter alias of each group that has one, declared beside the group's summary because that is where the group
 * itself is declared (`threads` → `notre t`). A plugin's own group is declared here too when core names its summary, which
 * is where a built-in plugin's group summary already lives; a group a third-party plugin invents takes no alias (its
 * command rows do: `PluginCliCommand.alias`).
 *
 * The rule the table enforces (`command-aliases.ts`): a letter abbreviates at most one word at its level, and never a
 * word that is a command of its own there. Two groups claiming `t` is a build failure, not a winner.
 */
const groupAliases = {
  threads: 't',
  runs: 'r',
  plugins: 'p',
  // `op` (two letters, `Command.withAlias` in `cli.ts`) stays the spelling scripts know; `o` is the one the table names.
  ops: 'o',
  agents: 'a',
  models: 'm',
  config: 'c',
  workspaces: 'w',
  drop: 'd',
}

/** The letter a group declares beside its summary, when it declares one: `threads` → `t` (absent: none). */
export const commandGroupAlias = (path: string): string | undefined => Object.entries(groupAliases).find(([group]) => group === path)?.[1]

/**
 * The hand-written groups `notre --help` lists among the everyday commands. A group is declared here, beside its summary,
 * because this table is where a hand-written group is declared: a plugin's group is everyday when the plugin marks one
 * of its own commands (`PluginCliCommand.featured`, `cli.featured` on an exposure), so no list of plugin groups lives in
 * core. Every group not named here is one entry in the help's GROUPS block.
 */
export const everydayGroups: ReadonlyArray<string> = ['threads', 'plugins']

const turnOperations = [
  'threads.create',
  'threads.get',
  'threads.list',
  'messages.send',
  'agent.run',
  'agent.events',
  'runs.watch',
  'runs.get',
  'runs.approve',
  'runs.reject',
]

const coreCommandTable: ReadonlyArray<CommandEntry> = [
  {
    path: '',
    summary: 'On a terminal: the interactive REPL. With -p/--print: one headless turn (prompt from the argument or stdin). Otherwise: this help.',
    target: ops(...turnOperations, 'runs.cancel', 'usage.report', 'approvals.setMode', 'agent.interrupt'),
    json: '-p --output-format json: {type:"result", subtype, is_error, result, session_id, threadId, runId, state, num_turns, usage, total_cost_usd, duration_ms, structured_output?}; stream-json: JSONL events (`notre guide headless`)',
    repl: false,
    remote: { localOnly: "the REPL and a headless turn drive this machine's own agent loop" },
  },
  {
    path: 'repl',
    featured: true,
    interactive: true,
    summary: 'Open the interactive REPL even when stdin is not a terminal (line mode).',
    target: ops(...turnOperations, 'agent.interrupt', 'context.compact', 'agents.list', 'models.list', 'runtime.info'),
    json: 'not applicable (interactive)',
    repl: false,
    remote: { localOnly: "the REPL is this machine's editor over its own runtime" },
  },
  {
    path: 'replay',
    summary:
      'Record a session and play one back offline: `replay record` runs the full-screen TUI and writes a scrubbed `.notrereplay`, `replay play` opens one in the player (play/pause, step, jump).',
    target: local('replay record/play: the TUI recorder and the offline player'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'replay record',
    summary: 'Run the full-screen TUI with the session recorded: every call, answer, input and frame, scrubbed by the projectors.',
    target: local('TUI recording (a .notrereplay file)'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'replay play',
    summary: 'Open a .notrereplay in the TUI player: the recorded frames, drawn offline, with play/pause, step and jump.',
    target: local('TUI replay player (no kernel, no socket)'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'tui',
    featured: true,
    interactive: true,
    summary:
      'The full-screen terminal UI: threads, the timeline, approvals, the palette of every exposed operation. `cli.defaultInterface: tui` makes bare `notre` open it.',
    target: local('Full-screen terminal UI over the kernel operations'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'status',
    alias: 's',
    featured: true,
    summary:
      "What the runtime booted: mode, home, participant, project, database, plugins, approvals, trust, inbox counts, what runs here, the plugins' status items, and the places elsewhere. `--probe` asks those places what they run now.",
    target: ops('runtime.info', 'inbox.counts'),
    replaces: ['runtime.info'],
    json: 'RuntimeInfo & {inbox: InboxCounts|null, model: string|null, running: RunningHere, elsewhere: ElsewhereReport|null, statusItems: [{id, text, tone}]|null}: {mode, home, project, participant, sqlite, plugins, approvals, trust, bootMillis, server, inbox, model, running, elsewhere, statusItems}',
    remote: { via: 'remote' },
  },
  {
    path: 'ops',
    summary: 'List the operations the CLI can call (same as `ops list`).',
    target: local('registry listing (contracts only, no runtime boot)'),
    json: '[{id, kind, description}]',
  },
  {
    path: 'ops list',
    alias: 'l',
    summary: 'List operation contracts; filter by kind.',
    target: local('registry listing (contracts only, no runtime boot)'),
    json: '[{id, kind, description}]',
  },
  {
    path: 'ops describe',
    alias: 'd',
    summary: 'One operation: kind, version, description and the JSON Schema of its input, output and error.',
    target: local('registry + Schema.toJsonSchemaDocument'),
    json: '{id, kind, version, description, streaming, resumable, input, output, error}',
    complete: 'operation',
  },
  {
    path: 'ops run',
    alias: 'r',
    summary: 'Invoke a unary operation with JSON input (argument, --input, or `-` for stdin) and print its encoded output.',
    target: { kind: 'any-operation' },
    json: "the operation's encoded output",
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'ops watch',
    alias: 'w',
    summary: 'Follow a streaming operation, one JSON element per line.',
    target: { kind: 'any-operation' },
    json: "JSONL: the operation's encoded elements",
    complete: 'operation',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'ops explain',
    alias: 'e',
    summary: 'The plan an operation resolves to: winning implementation, shadowed ones, guards and decorators in order, and why.',
    target: ops('operations.explain'),
    json: 'PlanExplanation: {operationId, generation, planHash, direct, steps[], impl{winner, shadowed[]}, skipped[]}',
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'ops exposed',
    alias: 'x',
    summary:
      'The exposed operations `notre` turns into `<group> <verb>` commands, from the cached manifest; --refresh boots the runtime and rewrites it (after editing a plugin in a checkout).',
    target: ops('tools.list'),
    json: '{file, fresh, commands: [{path, operation, destructive, flags}], overridden: [{operation, by}]}',
    remote: { localOnly: 'lists the commands this CLI generates from its own cached manifest' },
  },
  {
    path: 'chat',
    featured: true,
    summary: 'Send a message and run one agent turn, streaming its text; asks before tool calls. --remote runs the turn on a server.',
    target: ops(...turnOperations),
    json: 'RunSummary of the settled turn',
    complete: 'thread',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'server run',
    summary: 'The shared terminal server daemon: one per home, build and secret set, started on demand by the first terminal.',
    target: local('shared server daemon (long-running): one runtime per project, started on first attach'),
    json: 'nothing on success: it runs until it is idle, its home is gone, or another daemon owns its slot',
    hidden: true,
    repl: false,
  },
  {
    path: 'server status',
    summary:
      'The shared server of this home: pid, build, uptime, whether it drains, and every project it hosts with its sessions, connections, driving runs, generation and pending restart.',
    target: local('reads the slot files and asks the shared server for server.info at its own address'),
    json: '{home, servers: [{pid, build, url, startedAt, uptimeMs, draining, reachable, log, projects: [{project, connections, sessions, driving, generation, pendingRestart, loadedAt, changedConfig, lastUsedAt}]}]}',
    repl: false,
  },
  {
    path: 'server stop',
    summary:
      'Drain the shared server of this home: it takes no new session and exits once idle. --now interrupts the turns it runs, asking first (--yes answers).',
    target: local('drains the running daemon and, with --now, signals only its own pid: SIGTERM, then SIGKILL ten seconds later'),
    json: 'not applicable (prints each daemon it drained or stopped)',
    repl: false,
  },
  {
    path: 'server restart',
    summary: 'Drain the shared server of this home, wait for it to exit, then start one from this shell.',
    target: local('drains the running daemon, waits for its slot to free, and starts a new one'),
    json: 'not applicable (prints the new pid and url)',
    repl: false,
  },
  {
    path: 'server reload',
    summary:
      "Reload one project's runtime from the configuration on disk (default: this project): it waits until that project is idle unless --now, which interrupts its runs (asks first, --yes answers).",
    target: local('asks the shared server to close and boot one project runtime again'),
    json: 'not applicable (prints the project and the pid that reloaded it)',
    repl: false,
  },
  {
    path: 'server unload',
    summary: 'Close one project runtime the shared server hosts; it boots again on the next attach, and the daemon keeps running.',
    target: local('asks the shared server to close one project runtime'),
    json: 'not applicable (prints the project and the pid that unloaded it)',
    repl: false,
  },
  {
    path: 'serve',
    featured: true,
    summary:
      'Serve the transport (WebSocket + HTTP) and print its URL and the web login link. With no server.tokens, a loopback or tailnet bind mints the owner token itself; a public bind refuses with the one-line fix. When this home already serves this build, it prints that address and a one-use login link and exits 0; any other build is taken over without interrupting a turn (the new server boots, takes the port, the old one finishes its turns), and it prints the version change and a link. --restart takes over this build too (a wedged server), and --open opens the link in your browser.',
    target: local('runtime server profile (long-running), or a takeover it waits for'),
    json: '{url, wsUrl} once bound; {url, alreadyRunning: true, link|null} when this home already serves this build; {previousPid, nextPid, url, log, previousVersion, nextVersion} after a takeover',
    replaces: ['serve.restart'],
    repl: false,
  },
  {
    path: 'serve stop',
    summary:
      "Drain this home's `notre serve` and exit. A plain stop leaves its warm Claude sessions working under their keepers: the next server adopts them and posts what they produced meanwhile. --keepers also stops them, closing each CLI's stdin and printing how many stopped.",
    target: local("drains the home's `notre serve` (SIGTERM, then up to 20 s) and, with --keepers, reaps every warm session keeper of the home"),
    json: 'not applicable (prints the stopped server and, with --keepers, how many warm sessions stopped)',
    repl: false,
  },
  {
    path: 'serve install',
    summary:
      'Install `notre serve` as a systemd user unit (a launchd agent on macOS) that runs this binary on the current host and port. --now enables and starts it, --remove disables and deletes it and stops the process supervisor, --dir writes the unit beside you instead of into the service directory. Prints whether linger is on and the one command to turn it on.',
    target: local('writes and (with --now) enables a user-level service unit on this machine'),
    json: 'not applicable (prints the unit path, the ExecStart line, linger and what it enabled or removed)',
    repl: false,
  },
  {
    path: 'plugins revert',
    summary: 'Serve a previous plugin version again.',
    target: ops('plugins.revert'),
    json: 'RevertOutcome',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins forget',
    summary: 'Forget the plugin versions that never served, so a failed load stops failing `notre doctor`.',
    target: ops('plugins.forget'),
    json: '{forgotten, kept}',
    remote: { via: 'remote' },
  },
  {
    path: 'setup',
    featured: true,
    summary:
      "Guided setup: trust, a model account, a first thread and each plugin's onboarding; a pipe prints the one step that blocks and its action, --json prints every step as data, and either exits non-zero while the installation is incomplete; --web opens the same steps on the web UI's setup page (<server>/?setup) with a one-use login link, starting `notre serve` when none runs.",
    target: ops('onboarding.status'),
    json: 'OnboardingReport {complete, steps: [{plugin, id, title, status, optional, hint, command, action}]}',
    remote: { localOnly: "writes this machine's home" },
  },
  {
    path: 'trust',
    summary: 'Trust this project so its .notrecode/ config, plugins and hooks load: shows what would load and asks once (--yes skips).',
    target: ops('trust.status', 'trust.grant'),
    json: 'TrustReport {project, status, source, fingerprint, trustedFingerprint, reaskOnChange, loads, hint}',
    remote: { via: 'remote' },
  },
  {
    path: 'logs',
    summary: 'Diagnostic logs: this home’s shared server log (redacted), or a process’s output with a name; -f follows, --level drops lines below one.',
    target: ops('processes.logs', 'processes.follow'),
    json: 'not JSON: it prints the log lines themselves',
    remote: { via: 'remote' },
  },
  {
    path: 'tool',
    summary: 'Call an exposed tool: key=value and key:=<json> pairs from its input schema, or one JSON object (- for stdin).',
    target: { kind: 'any-operation' },
    json: "the tool operation's encoded output",
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'guide',
    alias: 'g',
    summary: 'Concepts, one chapter at a time; `guide commands [group] [--json]` lists every command.',
    target: local('static documentation'),
    json: 'guide commands --json: CommandEntry[]',
    complete: 'chapter',
  },
  {
    path: 'completions',
    summary: 'Print a shell completion script (bash, zsh, fish) that asks `notre __complete` for live candidates.',
    target: local('completion script text'),
    json: 'not applicable (script text)',
    complete: 'shell',
    repl: false,
    verbless: true,
  },
  {
    path: 'lkg status',
    summary: 'The current last known good build: version, source revision, gate checks, whether the data is newer, launcher and fallback.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{root, current: LkgManifest | null, data: {database, migrations, newer} | null, settings, shim: {path, installed}, versions}',
  },
  {
    path: 'lkg list',
    summary: 'Every stored build, newest promotion first; * marks the one `notre-lkg` runs.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '(LkgManifest & {current})[]',
  },
  {
    path: 'lkg promote',
    summary: 'Build the checkout (or take --from <dist>), run the health gate on it, and only if it passes make it the last known good build.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{promoted, current: LkgManifest, previous, pruned}',
    repl: false,
  },
  {
    path: 'lkg rollback',
    summary: 'Point `notre-lkg` at the build promoted before the current one, or at <id>; refused when the data is newer than it unless --force.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{current: LkgManifest, previous, changed}',
  },
  {
    path: 'lkg install-shim',
    summary: 'Write the `notre-lkg` launcher into the store and into --dir (default ~/.local/bin); it runs the pinned build without the checkout.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{written: string[], onPath}',
  },
  {
    path: 'lkg config',
    summary: 'Show or change the LKG settings: --auto-fallback on|off (re-run the LKG when notre crashes before a command), --keep N, --gate-tests a,b.',
    target: local('LKG store under $NOTRECODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{autoFallback, keep, gateTests}',
  },
  {
    path: 'upgrade',
    summary:
      'How this notre was installed (source checkout, npm, Bun binary, nix) and the command that updates it; from a checkout or --from <dist>, preview the migrations the new build applies, refuse a downgrade and promote it through the LKG gate. --check changes nothing; --run prints the update command of this install (npm, pnpm, nix, binary rebuild) and --run --yes runs it.',
    target: local('Install-kind detection, a build of the checkout and the LKG gate (CLI-local: it acts on the running binary, not on installation state)'),
    json: '--check: {installation: {kind, evidence, update, builds}, current, candidate: {version, dist, pending, unknown}|null, downgrade, applied}; --run: {installation, current, command, ran, exitCode, output}; otherwise the `lkg promote` result',
    repl: false,
  },
  {
    path: '__complete',
    summary: 'Completion candidates for the words after `notre`, one per line (used by the completion scripts).',
    target: local('candidate listing from this table, the registry and live ids'),
    json: 'string[]',
    hidden: true,
    repl: false,
  },
]

/**
 * REPL slash commands beyond the table. Each names the operations it calls; any other `/<command …>` runs the table
 * entry with that path (`/runs list`, `/ops describe threads.list`), in the REPL's own runtime.
 */
export const replCommands: ReadonlyArray<{ readonly name: string; readonly usage: string; readonly summary: string; readonly target: CommandTarget }> = [
  {
    name: 'new',
    usage: '/new [title]',
    summary: 'Start a new thread (created with your next message unless a title is given).',
    target: ops('threads.create'),
  },
  { name: 'threads', usage: '/threads', summary: 'Threads in this project, newest first.', target: ops('threads.list') },
  { name: 'switch', usage: '/switch <threadId>', summary: 'Continue another thread.', target: ops('threads.get', 'messages.list') },
  { name: 'model', usage: '/model [id]', summary: 'Show the models, or use one for the next turns.', target: ops('models.list') },
  { name: 'agent', usage: '/agent [id]', summary: 'Show the agents, or use one for the next turns.', target: ops('agents.list') },
  { name: 'approve', usage: '/approve', summary: 'Approve the call the current run waits for.', target: ops('runs.get', 'runs.approve') },
  { name: 'reject', usage: '/reject [reason]', summary: 'Reject the call the current run waits for.', target: ops('runs.get', 'runs.reject') },
  { name: 'stop', usage: '/stop', summary: 'Stop the running turn (Ctrl-C does the same).', target: ops('agent.interrupt') },
  {
    name: 'steer',
    usage: '/steer [--now] <message>',
    summary: 'Steer the current turn: read at its next step, or with --now interrupt the step in flight. Typing while a turn runs does the same.',
    target: ops('agent.steer'),
  },
  { name: 'now', usage: '/now <message>', summary: 'Interrupt the step in flight and continue with this message.', target: ops('agent.steer') },
  { name: 'tree', usage: '/tree', summary: "This thread's branches: forks, imports, subagents and handoffs as one tree.", target: ops('threads.tree') },
  {
    name: 'diff',
    usage: '/diff [otherThreadId]',
    summary: 'What this branch and its parent (or another thread) each have after the fork point.',
    target: ops('threads.diff'),
  },
  {
    name: 'plan',
    usage: '/plan [off|approve]',
    summary: 'Plan mode: the agent only reads and answers with a plan; /plan approve switches back to build and runs it, /plan off just switches back.',
    target: ops('agent.mode', 'agent.plan.approve'),
  },
  {
    name: 'context',
    usage: '/context',
    summary: "Where this thread's prompt tokens go: sections, window, cache hit rate, what compaction would drop.",
    target: ops('agent.context'),
  },
  { name: 'status', usage: '/status', summary: 'Runtime, thread, run, model and agent of this session.', target: ops('runtime.info') },
  {
    name: 'project',
    usage: '/project [path]',
    summary: 'The projects the shared server hosts, or switch this REPL to one (a thin terminal only).',
    target: local('switch the session’s project on the shared server'),
  },
  {
    name: 'detach',
    usage: '/detach',
    summary: 'Leave and keep the runs this terminal started running (`notre runs watch <id>` follows one).',
    target: local('leave the REPL, keeping its runs'),
  },
  { name: 'help', usage: '/help', summary: 'This list, then every command you can run as /<command>.', target: local('command table') },
  {
    name: 'exit',
    usage: '/exit (or /quit, Ctrl-D)',
    summary: 'Leave. A running turn stays durable: `notre runs list` shows it.',
    target: local('leave the REPL'),
  },
  { name: 'quit', usage: '/quit', summary: 'Same as /exit.', target: local('leave the REPL') },
]

export const commandTable: ReadonlyArray<CommandEntry> = [...coreCommandTable, ...contributedEntries]

export const visibleCommands = commandTable.filter(entry => entry.hidden !== true)

export const commandEntry = (path: string): CommandEntry | undefined => commandTable.find(entry => entry.path === path)

/** The text effect/cli shows for a command: its summary, then the `--json` shape (BB pattern). */
export const describeCommand = (path: string): string => {
  const entry = commandEntry(path)
  if (entry === undefined) return commandGroups[path] ?? ''
  return `${entry.summary}\n\n--json: ${entry.json}`
}
