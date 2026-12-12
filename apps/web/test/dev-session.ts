import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, firefox, type Locator, type Page, webkit } from '@playwright/test'
import { Console, Effect, Fiber, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { stopSupervisorOnClose } from './scratch-supervisor.ts'
import { writeScreenshotReported } from './screenshot-write.ts'

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String, home: Schema.String }))

export const platform = NodeServices.layer

/**
 * The engine every browser test launches: `NOTRECODE_BROWSER=chromium|webkit|firefox`, Chromium when it is unset, so one
 * suite runs on the other two without a test choosing (plans/17 AT4, RL3, SR2 —
 * `verification/src/checks/browser-engines.ts`). A value none of the three names is an error, not a silent Chromium run.
 */
const engineOf = (name: string) => (name === 'chromium' ? chromium : name === 'webkit' ? webkit : name === 'firefox' ? firefox : undefined)

const requestedEngine = globalThis.process?.env.NOTRECODE_BROWSER ?? 'chromium'

const chosenEngine = engineOf(requestedEngine)

if (chosenEngine === undefined) throw new Error(`NOTRECODE_BROWSER=${requestedEngine} is not one of chromium, webkit, firefox`)

/** The engine's name and the Playwright type it launches: a test that must know reads the name, never the env var. */
export const engine = { name: requestedEngine, type: chosenEngine }

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const layout = Effect.map(Path.Path, path => {
  const root = path.resolve(import.meta.dirname, '..')
  const artifacts = path.join(root, 'artifacts')
  return {
    root,
    dev: path.join(root, 'src', 'dev.ts'),
    artifacts,
    // The artifacts are committed reference screenshots: a test run must not rewrite them. Refresh them on purpose with
    // `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/web.system.test.ts`.
    shoot: (page: Page, name: string) =>
      screenshots
        ? Effect.gen(function* () {
            const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
            yield* writeScreenshotReported({ file: path.join(artifacts, name), bytes })
          })
        : Effect.void,
  }
})
type Layout = Effect.Success<typeof layout>

/**
 * Each session's own prebundled dependencies, inside its temp directory: two dev servers sharing one cache directory
 * both optimize a cold cache at once and the second moves the first one's directory away while it still serves from it.
 * A per-worker directory was not enough: workers on two checkouts or two Vitest runs still met. The temp directory goes
 * with the session, so nothing is left behind.
 */
export const sessionViteCacheDir = (options: { readonly path: Path.Path; readonly scratch: string }) => options.path.resolve(options.scratch, 'vite-cache')

const devTailLines = 40

/** The real dev entry in a child process, so Vite and the runtime run exactly as `pnpm run dev` runs them. */
const startDev = (options: {
  readonly paths: Layout
  readonly home: string
  readonly scriptFile: string
  readonly viteCacheDir: string
  readonly args: ReadonlyArray<string>
  /** A variable set to `undefined` is removed from the child's environment, as `ChildProcess` does. */
  readonly env: Readonly<Record<string, string | undefined>>
}) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(process.execPath, [options.paths.dev, '--port', '0', '--home', options.home, ...options.args], {
      cwd: options.paths.root,
      // A test that wants no model at all (a live install with no account) passes `NOTRECODE_SCRIPTED_MODEL: undefined`.
      env: { NOTRECODE_SCRIPTED_MODEL: options.scriptFile, ...options.env, NOTRECODE_OPEN: '0', NOTRECODE_WEB_VITE_CACHE_DIR: options.viteCacheDir },
      extendEnv: true,
    })
    // The child's last output lines, so a server that dies before READY names its cause in the test's own error.
    const tail: Array<string> = []
    const remember = (stream: string) => (text: string) =>
      Effect.sync(() => {
        tail.push(`${stream}: ${text}`)
        if (tail.length > devTailLines) tail.shift()
      })
    const stderr = yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(text => remember('stderr')(text).pipe(Effect.andThen(Console.error(text)))),
      Effect.forkScoped,
    )
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.tap(remember('stdout')),
      Stream.filter(candidate => candidate.startsWith('READY ')),
      Stream.runHead,
    )
    if (Option.isNone(line)) {
      const code = yield* child.exitCode
      // The pipe closes with the process; a grandchild still holding it must not hang the report.
      yield* Fiber.join(stderr).pipe(Effect.timeoutOption('5 seconds'))
      return yield* Effect.die(new Error(`the dev server exited with ${code} before READY; its last output:\n${tail.join('\n')}`))
    }
    return yield* Schema.decodeUnknownEffect(Ready)(line.value.slice('READY '.length))
  })

/**
 * What points a process at the machine's own data: each official CLI's profile home, notrecode's live home and every
 * provider key the plugins read. The lander runs with `CODEX_HOME` set and signed-in `~/.claude` and `~/.codex`
 * (2026-12-05): a dev server that inherits them adopts real accounts (golden rule 18).
 */
const liveVariables = [
  'NOTRECODE_HOME',
  'NOTRECODE_TOKEN',
  'DSH_HOME',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'COPILOT_HOME',
  'VIBE_HOME',
  'MSB_HOME',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'CODEX_API_KEY',
  'COMMANDCODE_API_KEY',
  'COMMAND_CODE_API_KEY',
  'MISTRAL_API_KEY',
  'OPENAI_API_KEY',
  'OPENCODE_GO_API_KEY',
  'MSB_API_KEY',
  'HCLOUD_TOKEN',
  'OP_SERVICE_ACCOUNT_TOKEN',
]

const livePrefixes = ['XDG_', 'NOTRECODE_SECRET_']

/**
 * The directory holding the browsers Playwright installed (`chromium-NNNN`, `chromium_headless_shell-NNNN`), read from
 * the Chromium this process launches. Playwright looks for them under `HOME`, which the seal replaces, so a plugin that
 * starts its own browser (agent-browser's sidecar) would find none; a test never downloads one.
 */
const installedBrowsers = (() => {
  const parts = chromium.executablePath().split(/[\\/]/u)
  const at = parts.findIndex(part => part.startsWith('chromium-'))
  return at > 0 ? parts.slice(0, at).join('/') : undefined
})()

/**
 * The dev server's environment seal: `HOME` is the session's own scratch directory and every live variable above is
 * removed. A test reaches an account only by naming its variable in `openSession`'s `env`, which wins over the seal.
 */
const sealedEnv = (home: string) => ({
  PLAYWRIGHT_BROWSERS_PATH: globalThis.process.env.PLAYWRIGHT_BROWSERS_PATH ?? installedBrowsers,
  ...Object.fromEntries(
    [...liveVariables, ...Object.keys(globalThis.process.env).filter(name => livePrefixes.some(prefix => name.startsWith(prefix)))].map(name => [
      name,
      undefined,
    ]),
  ),
  HOME: home,
})

export interface Viewport {
  readonly name: string
  readonly width: number
  readonly height: number
  /** The page's `prefers-color-scheme`; omitted means Chromium's default (light). */
  readonly colorScheme?: 'light' | 'dark'
  /** A phone's touch screen: touch events and `(hover: none)`, so a tap is not a hover. */
  readonly touch?: boolean
}

interface DevServerOptions {
  readonly devArgs?: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string | undefined>>
}

/**
 * The dev process alone, sealed (`sealedEnv`): a fresh installation home, a scripted model script, a scratch `HOME` and
 * no account of the machine in reach. `scratch` is the session's temp directory, gone with the scope, as is the process.
 * A test that drives its own browser (no Playwright) starts only this.
 */
export const devServer = (script: string, options: DevServerOptions = {}) =>
  Effect.gen(function* () {
    const paths = yield* layout
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-' })
    const home = path.join(scratch, 'home')
    const scriptFile = path.join(scratch, 'turns.json')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* stopSupervisorOnClose({ home })
    yield* fs.writeFileString(scriptFile, script)
    if (screenshots) yield* fs.makeDirectory(paths.artifacts, { recursive: true })
    // The suites written against the Settings dialog keep it; a test of the default passes `NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab'`.
    // A fresh home's first visit would open `?setup` by itself: the suites drive the shell, and the setup test asks for it.
    const userHome = path.join(scratch, 'user-home')
    yield* fs.makeDirectory(userHome, { recursive: true })
    const env = { ...sealedEnv(userHome), NOTRECODE_WEB_SETTINGS_OPENS_IN: 'overlay', NOTRECODE_WEB_SETUP_OPENS: 'never', ...options.env }
    const ready = yield* startDev({ paths, home, scriptFile, viteCacheDir: sessionViteCacheDir({ path, scratch }), args: options.devArgs ?? [], env })
    return { ready, paths, home, scratch }
  })

/**
 * One dev session: the dev process (`devServer`) and the chosen engine booting concurrently. `open` gives a page at a
 * viewport, connected; page errors are collected for the test's final assertion. Closing the scope kills the dev
 * process and the browser.
 */
export const openSession = (
  script: string,
  options: DevServerOptions & {
    /** Chromium flags; `webmcpBrowser` turns on the WebMCP API (`document.modelContext`). */
    readonly browserArgs?: ReadonlyArray<string>
    /**
     * The folder this browser chose last for a new thread (`start-memory.ts`): the page never takes the server's own
     * folder, so a session started with `--project <dir>` is a device that last chose `<dir>`. `''` is a fresh device,
     * whose new threads start as plain chats.
     */
    readonly lastFolder?: string
  } = {},
) =>
  Effect.gen(function* () {
    const launch = Effect.acquireRelease(
      Effect.promise(() => engine.type.launch({ args: [...(options.browserArgs ?? [])] })),
      browser => Effect.promise(() => browser.close()),
    )
    const [{ ready, paths, home }, browser] = yield* Effect.all([devServer(script, options), launch], { concurrency: 'unbounded' })
    const pageErrors: Array<string> = []
    const devArgs = options.devArgs ?? []
    const projectAt = devArgs.indexOf('--project')
    const lastFolder = options.lastFolder ?? (projectAt === -1 ? '' : (devArgs[projectAt + 1] ?? ''))
    // Before the page's own scripts: the start bar reads it on its first draw.
    const remember = (page: Page) =>
      lastFolder === ''
        ? Promise.resolve()
        : page.addInitScript(folder => {
            // Every frame runs it: a sandboxed plugin frame has no storage to read, and keeps none.
            try {
              if (globalThis.localStorage.getItem('notrecode.newThread') === null)
                globalThis.localStorage.setItem('notrecode.newThread', JSON.stringify({ project: folder, host: '' }))
            } catch {
              return
            }
          }, lastFolder)
    /**
     * One page, connected. `as` opens it as another person: the dev entry lists one server token per participant and
     * `?as=<participant>` serves that person's token in the page's meta tags, so the second session is a different identity.
     */
    const open = (viewport: Viewport, options: { readonly as?: string } = {}) =>
      Effect.promise(async () => {
        // Reduced motion settles the drawer and dialog at once, so a screenshot never catches them mid-slide.
        const page = await browser.newPage({
          viewport: { width: viewport.width, height: viewport.height },
          reducedMotion: 'reduce',
          colorScheme: viewport.colorScheme ?? 'light',
          hasTouch: viewport.touch ?? false,
          isMobile: viewport.touch ?? false,
        })
        await remember(page)
        page.on('pageerror', error => pageErrors.push(error.message))
        page.on('console', message => {
          if (message.type() === 'error') pageErrors.push(message.text())
        })
        const failures: Array<string> = []
        page.on('requestfailed', request => failures.push(`${request.failure()?.errorText ?? 'failed'} ${request.url()}`))
        page.on('response', response => {
          if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`)
        })
        pageLogs.set(page, { errors: pageErrors, failures })
        await page.goto(options.as === undefined ? ready.url : `${ready.url}/?as=${encodeURIComponent(options.as)}`)
        return page
      }).pipe(
        Effect.tap(page => waitStep({ page, step: 'the page connects', locator: page.locator('#connection[data-status="connected"]'), state: 'attached' })),
      )
    /**
     * A page at a viewport on any path of the dev server, not waiting for a connection (the pairing page has none).
     * `serviceWorkers: 'block'` keeps the app's offline worker out: a page whose documents a test rewrites through
     * `page.route` needs it, because Playwright never routes a request the worker answers (playwright#1090).
     * `navigationTimeout` raises Playwright's 30 s `goto` budget: the first page of a cold dev server compiles the app
     * in that budget, which a loaded test host (and its own shard) overruns; a test that navigates cold names 90 s.
     */
    const openAt = (viewport: Viewport, path: string, options: { readonly serviceWorkers?: 'allow' | 'block'; readonly navigationTimeout?: number } = {}) =>
      Effect.promise(async () => {
        const page = await browser.newPage({
          viewport: { width: viewport.width, height: viewport.height },
          reducedMotion: 'reduce',
          colorScheme: viewport.colorScheme ?? 'light',
          hasTouch: viewport.touch ?? false,
          isMobile: viewport.touch ?? false,
          serviceWorkers: options.serviceWorkers ?? 'allow',
        })
        await remember(page)
        page.on('pageerror', error => pageErrors.push(error.message))
        await page.goto(`${ready.url}${path}`, options.navigationTimeout === undefined ? {} : { timeout: options.navigationTimeout })
        return page
      })
    return { paths, open, openAt, pageErrors, home }
  })

/**
 * Chromium's WebMCP switch (Blink runtime feature `WebMCP`; `chrome://flags/#enable-webmcp-testing` in a desktop
 * Chrome): the bundled Chromium 159 then has `document.modelContext` with `getTools` and `executeTool`.
 */
export const webmcpBrowser = ['--enable-blink-features=WebMCP'] as const

const pageLogs = new WeakMap<Page, { readonly errors: ReadonlyArray<string>; readonly failures: ReadonlyArray<string> }>()

/**
 * What the page shows when a step gives up: its address, open dialogs, panels still loading and the drawn element ids,
 * with the session's last page errors and the page's failed requests, so a failed wait says where the page stood
 * instead of only which selector never came.
 */
const pageState = (page: Page) =>
  page
    .evaluate(() => ({
      url: location.href,
      dialogs: [...document.querySelectorAll('dialog[open], [role="dialog"]')].map(element => element.id || element.tagName.toLowerCase()),
      loading: document.querySelectorAll('[data-wb-loading]').length,
      drawn: [...document.querySelectorAll('[id]')]
        .filter(element => element.getClientRects().length > 0)
        .map(element => element.id)
        .slice(0, 80),
    }))
    .then(
      state =>
        JSON.stringify({
          url: state.url,
          dialogs: state.dialogs,
          loading: state.loading,
          drawn: state.drawn,
          errors: pageLogs.get(page)?.errors.slice(-10),
          failures: pageLogs.get(page)?.failures.slice(-10),
        }),
      (error: unknown) => `unreadable (${String(error)})`,
    )

/**
 * The longest one step of a browser test waits for its DOM signal. A signal that never comes then fails that step, by
 * name and with the page's state, instead of spending the whole test's budget on a wait nobody can attribute.
 */
const stepTimeout = 45_000

/** Waits for `locator` to reach `state`; past `timeout` it fails naming `step` and dumping the page. */
export const waitStep = (options: {
  readonly page: Page
  readonly step: string
  readonly locator: Locator
  readonly state?: 'attached' | 'detached' | 'visible' | 'hidden'
  readonly timeout?: number
}) =>
  Effect.promise(async () => {
    const state = options.state ?? 'visible'
    const timeout = options.timeout ?? stepTimeout
    try {
      await options.locator.waitFor({ state, timeout })
    } catch (error) {
      throw new Error(`${options.step}: not ${state} after ${timeout} ms; page ${await pageState(options.page)}`, { cause: error })
    }
  })

/** Waits for an element holding `text` to be drawn. */
export const seeText = (page: Page, selector: string, text: string) =>
  waitStep({ page, step: `see "${text}" in ${selector}`, locator: page.locator(selector, { hasText: text }) })

/** Waits for an element to exist, drawn or not (a state carried only by an attribute and screen-reader text). */
export const seeAttached = (page: Page, selector: string) =>
  waitStep({ page, step: `see ${selector} attached`, locator: page.locator(selector), state: 'attached' })

/**
 * Reloads a page the dev server built so it talks to another server (a `notre serve`): only the transport's meta tag
 * changes, so the app under test is the real one. Open the page with `openAt(…, { serviceWorkers: 'block' })`: a
 * worker answers navigations before a Playwright route (playwright#1090).
 */
export const pointAtServer = (page: Page, wsUrl: string) =>
  Effect.gen(function* () {
    const devUrl = page.url()
    yield* Effect.promise(async () => {
      await page.route('**/*', async route => {
        if (route.request().resourceType() !== 'document') return route.continue()
        const response = await route.fetch()
        const body = (await response.text()).replace(/(<meta name="notrecode-ws" content=")[^"]*(")/u, `$1${wsUrl}$2`)
        await route.fulfill({ response, body })
      })
      await page.goto('about:blank')
      await page.goto(devUrl)
    })
    // The wide layout shows the connection dot; a phone hides it until its drawer opens, so wait on presence.
    yield* seeAttached(page, '#connection[data-status="connected"]')
    const served = yield* Effect.promise(() => page.locator('meta[name="notrecode-ws"]').getAttribute('content'))
    if (served !== wsUrl) return yield* Effect.die(new Error(`the page talks to ${String(served)}, not this notre serve at ${wsUrl}`))
  })

/** Waits for every element `selector` matches to leave the page. */
export const seeGone = (page: Page, selector: string) => waitStep({ page, step: `see ${selector} gone`, locator: page.locator(selector), state: 'detached' })

/**
 * Waits for an element to be drawn, visible to the person: an island's host left `hidden` keeps its whole view out of
 * the layout. Bounded, because a view that never appears must name its selector instead of spending the test's budget.
 */
export const seeVisible = (page: Page, selector: string, timeout = 5_000) => Effect.promise(() => page.locator(selector).waitFor({ state: 'visible', timeout }))

/** Fills a field once it is drawn; a field that never comes fails naming it, with the page's state. */
export const fill = (page: Page, selector: string, value: string) =>
  waitStep({ page, step: `fill ${selector}`, locator: page.locator(selector) }).pipe(Effect.andThen(Effect.promise(() => page.fill(selector, value))))

/**
 * The composer's draft, as the page's draft readers see it: the editor's `value` (`composer-editor.ts`), each reference
 * as its token. A contenteditable field has no `inputValue`.
 */
export const composerValue = (locator: Locator): Promise<string> => locator.evaluate(node => ('value' in node ? String(node.value) : ''))

export const click = (page: Page, role: 'button' | 'tab', name: string) => Effect.promise(() => page.getByRole(role, { name, exact: true }).click())

export const press = (page: Page, selector: string, key: string) => Effect.promise(() => page.press(selector, key))

/** A key pressed at the page level, where the shell answers shortcuts. */
export const pressKey = (page: Page, key: string) => Effect.promise(() => page.keyboard.press(key))

export const count = (page: Page, selector: string, text: string) => Effect.promise(() => page.locator(selector, { hasText: text }).count())

export const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())

/** The layout's main-area groups: each side dock is a group too, with its own menu, body and a rail of tabs. */
export const centerGroup = '[data-wb-center] [data-wb-group]'

/** The layout's phone breakpoint (`phoneQuery` in packages/docklayout): one panel at a time behind the switcher. */
const isPhone = (viewport: Viewport) => viewport.width < 768

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/**
 * `notre` on a session's own home, as the CLI beside the running server: for the operations a page may not call (a
 * plugin's own writes, `threads.link`). Anything but exit 0 is the environment, not the behaviour under test.
 */
export const notreCli = (home: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...args], {
            cwd: home,
            env: { HOME: home, NOTRECODE_HOME: home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, output] = yield* Effect.all([handle.exitCode, handle.all.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
        if (Number(code) !== 0) return yield* Effect.die(new Error(`notre ${args.join(' ')} exited ${code}: ${output}`))
        return output
      }),
    )
  })

/**
 * Picks an entry of the thread list's filters popover (DSH's "All threads ▾"), as a person does: `filter:archived`,
 * `sort:title`, `group:project` or `select`. An order or a grouping keeps the popover open, so it is closed after.
 */
export const listOption = (page: Page, value: string) =>
  Effect.promise(async () => {
    await page.locator('#thread-filters').click()
    await page.locator(`[data-list-option="${value}"]`).click()
    if (await page.locator('#thread-filters-menu').isVisible()) await page.keyboard.press('Escape')
    await page.locator('#thread-filters-menu').waitFor({ state: 'hidden', timeout: 5_000 })
  })

/** Picks `value` in the SelectField whose trigger is `#id`, as a person does: open it, click the option, see it close. */
export const pickOption = (page: Page, id: string, value: string): Effect.Effect<void> =>
  Effect.promise(async () => {
    await page.locator(`#${id}`).click()
    const option = page.locator(`[data-select-option="${id}"][data-value="${value}"]`)
    await option.click()
    await option.waitFor({ state: 'hidden', timeout: 5_000 })
  })

/** The thread list: a phone shows it from the switcher's Threads tab; a wide screen docks it on the left already. */
export const openThreads = (page: Page, viewport: Viewport) =>
  isPhone(viewport) ? Effect.promise(() => page.locator('[data-wb-switch]', { hasText: /^Threads$/u }).click()) : Effect.void

/** The app's controls (Board, Settings, theme): a phone's Menu drawer, a wide screen's rail foot (nothing to open). */
export const openMenu = (page: Page, viewport: Viewport) => (isPhone(viewport) ? click(page, 'button', 'Menu') : Effect.void)

/** True once `locator` is attached within `timeout`; a late one answers false instead of failing. */
const attachedWithin = (locator: Locator, timeout: number) =>
  Effect.promise(() =>
    locator.waitFor({ state: 'attached', timeout }).then(
      () => true,
      () => false,
    ),
  )

/**
 * The Settings dialog, from the app's controls. The strip those controls live in re-renders as the plugin list and the
 * install prompt arrive (`Board`, `Install`, `Notifications`, `Pair WebMCP` appear and push `Settings` sideways), so a
 * click meant for `Settings` can land on the control next door and open nothing. The control itself says whether the
 * press reached the shell: `aria-busy` while the dialog's code loads on its first open, `aria-expanded` once it is open.
 * Only a press the control never saw is repeated; a reached one waits for the dialog, however long its code takes.
 */
export const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    // The session asks for the dialog (`NOTRECODE_WEB_SETTINGS_OPENS_IN=overlay`); a press before the page read it opens a tab.
    yield* waitStep({ page, step: 'Settings opens as a dialog', locator: page.locator('#open-settings[data-opens-in="overlay"]').first(), state: 'attached' })
    const pressed = page.locator('#open-settings[aria-busy="true"], #open-settings[aria-expanded="true"]').first()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // A press that missed may have closed the phone's menu: open it again, never toggle it shut.
      if (isPhone(viewport) && (yield* Effect.promise(() => page.locator('#open-settings:visible').count())) === 0) yield* openMenu(page, viewport)
      yield* Effect.promise(() =>
        page
          .locator('#open-settings:visible')
          .click({ timeout: 5_000 })
          .catch(() => undefined),
      )
      if (yield* attachedWithin(pressed, 5_000)) break
    }
    yield* waitStep({ page, step: 'the Settings dialog draws', locator: page.getByRole('dialog') })
  })

/** A Settings section, scoped to the dialog: `Usage` and `Traces` also name the rail's tabs behind it. */
export const settingsTab = (page: Page, name: string) =>
  Effect.promise(async () => {
    const dialog = page.getByRole('dialog')
    // A phone shows the list and the section one at a time: Back returns to the list before the next section is chosen.
    // The pushed state says so, not a glance at Back: a section on the shared panel page (ed2b57d75) redraws its Back
    // row as it loads, and a glance in that moment skipped it and waited on a list row behind the section.
    if ((await dialog.locator('#settings-sections-island[data-pushed="true"]').count()) > 0) await dialog.locator('#settings-section-back').click()
    // The list grows as each plugin island and plugin section arrives: click once the row is drawn, not before.
    const row = dialog.getByRole('tab', { name, exact: true })
    await row.waitFor({ state: 'visible', timeout: 30_000 })
    await row.click()
  })
