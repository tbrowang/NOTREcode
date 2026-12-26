# Dogfood: the web-ux lead's helpers as notrecode threads, one at a time beside DSH

Lead and owner, 2026-12-06: the web-ux lead runs its helpers (r38 … r42) as DSH subagents in their own jj workspaces.
Run them as notrecode threads instead, one helper at a time, while DSH keeps the lead, so every friction lands in
notrecode's own plans. The earlier attempt to drive the overnight executor fleet with notrecode (`xutowtswlomr`,
`plans/work/dogfood-notre-fleet-2026-12-01.md` before the 2026-12-04 plan cleanup `lvlsqxzuvqyp`; read it with
`jj file show -r xutowtswlomr plans/work/dogfood-notre-fleet-2026-12-01.md`) landed one order end to end and failed on
remote turns killed after 2 minutes and a cold 130 MB sync. This plan is the local, single-helper version: no fleet, no
worker, the same repository. Status tags as in [plans/README.md](../README.md).

Status: `DECIDED` (lead for the owner, 2026-12-06): the fleet moves onto notrecode one helper at a time beside DSH,
starting with the web-ux lead's helpers.

## 1. The run

1. A scratch `NOTRECODE_HOME` (golden rule 18), `notre serve --port 0`, the CLI built with
   `node apps/cli/build.ts --no-binaries` (the bundled path, AGENTS.md toolchain rule 10).
2. One helper brief at a time (`thread-410c9f/.tmp/owner-ux-2026-12-02/briefs/*.md`), the same rules file, its own jj
   workspace on `main@origin` through `workspace`.
3. The model through an official CLI account (golden rule 7): Opus through Claude, Sol through Codex.
4. The DSH lead reads the thread's result and lands it exactly as a DSH helper's.

## 2. DF-a run, 2026-12-06 (evidence)

One real helper task ran end to end as a notrecode thread: row U6 of [web-ui-quality](web-ui-quality.md) (the DESIGN.md
Tooltip row), its diff was correct, but main had fixed the same row in a review meanwhile, so the thread's revision was dropped.

1. **Where**: cachyos, own scratch instance (`~/fleet/scratch-r43-dogfood`: a `git clone` of origin/main 72401703 built with
   `node apps/cli/build.ts --no-binaries`, a `jj git clone` as the project, scratch `NOTRECODE_HOME`, `notre serve --host
   127.0.0.1 --port 0`), removed afterwards. notre-live was read only: its one account (`vibe-cachy`) is off, and adopting the
   host's logins there would have changed its config.
2. **Accounts** (`notre accounts adopt --kinds …`, the CLIs' own profiles, no token read): Claude `team` plan spent for the
   week, Codex `plus` session spent for ~75 min, OpenCode signed in (free models). The turn ran on
   `opencode/deepseek-v4.1-flash-free` through the `opencode` runtime.
3. **Timings**: thread create 3 s, `workspaces create --base main@origin` 7.9 s, the turn 85 s (12 tool calls: read, grep,
   edit, 5 × shell, including a `pnpm install` of 21.5 s it ran itself), 9 model steps, 35 939 tokens, $0.
4. **Result**: correct diff (the exemption it names matches `apps/web/test/native-title-guard.test.ts:35`), described
   revision as `@`, a SHOWCASE answer. `notre threads digest`, `threads messages` and `threads export` read it back.
5. **Re-run after the fixes below**: one command (§5) created the thread and workspace, set full access, ran a read-only
   question and printed the answer on stdout in 25 s.

## 3. Gaps (each: evidence → what should cover it → size)

| # | Gap | Evidence | Covered by | Size | State |
| - | --- | -------- | ---------- | ---- | ----- |
| G1 | `notre chat` printed only `[tool …]` lines for an external runtime: no answer, no line end | DF-a `chat.log` | agent-runtimes publishes `TextDelta` (stamped with the posted step) and `TurnFinished`; the CLI waits for it for every runtime | S | fixed `ksswrkprmyrr` |
| G2 | Delegating took three calls (`threads new`, `approvals set-mode`, `chat`): only `-p` had `--permission-mode`, and `-p --detach` reaches the shared terminal server, never a `notre serve --port 0` | `--detach needs a running shared server` | `notre chat --permission-mode` | S | fixed `typwxyuunxot` |
| G3 | A thread workspace has no `node_modules`: the helper spent 21.5 s on `pnpm install` because the brief told it to | DF-a seq 13 | a repo `.notrecode/workspace.json` with `setup: ["pnpm install --frozen-lockfile --prefer-offline"]` (workspace recipe; runs only after `notre trust grant`) | S | fixed: `.notrecode/workspace.json` (DF5) |
| G4 | `agent-runtimes` is off on a fresh home; `accounts adopt` does not say so, and `agents list` shows no `opencode` until it is on | `plugins list`: `○ agent-runtimes disabled` | adopt's result (and `notre setup`) names `notre plugins enable agent-runtimes` | S | open |
| G5 | `accounts status` on OpenCode answers `unknown`: `opencode auth list --standalone` took 6.6 s cold against the 5 s `probeTimeoutMs` | status detail "did not answer within 5s" | ai-accounts `probeTimeoutMs` default 15 s, or a cold-start allowance | S | open |
| G6 | `notre usage thread` says `0 turn(s) · cache hit 775%` for an external turn | DF-a | observability `usage.thread`: count external runs as turns, cap the hit rate at reads ÷ input | S | open (`usage-lines.ts` caps at 100%; `usage.thread` still uncapped) |
| G7 | An external CLI runs its own tools: notrecode approvals do not apply, only the thread mode (full-access → `--auto`); a person cannot approve call by call | agent-runtimes README "How one turn works" 4 | a per-call approval bridge per protocol (OpenCode permission events, Claude `--permission-prompt-tool` through `mcpGateway`) | L | open |
| G8 | The external CLI loads the host's own global instructions (`~/.config/opencode/AGENTS.md`): the helper answered in the lead's caveman format | DF-a seq 16 | an agent-runtimes option to run the CLI with a profile that holds only the thread's instructions | M | fixed: `agent-runtimes.globalInstructions` (DF6); Codex has no switch |
| G9 | The result lives in another repository on another host: the lead needs `jj diff --git` + `git apply` and redescribes it | §2.1 | `threads changes --patch` / a `workspaces export` that writes a jj-importable bundle, or run the instance on the lead's own repository | M | open |
| G10 | Nothing tells the lead when the thread ends; `chat` blocks, `threads tail` follows, no notice reaches a DSH session | — | DF3 (dsh-compat or MCP bridge) | M | open |
| G11 | `approvals set-mode --level thread` prints `next: notre config set approvals.mode <mode> keeps it past this run`; a thread mode set in one CLI process is gone in the next | the hint; `chat.test.ts` could not read it back in-process | approvals: persist thread and project modes, or say they last for the server's life | S | ⚠ not traced |
| G12 | Remote test offload, landing and messaging the lead were not exercised (a doc task needs none) | — | rows 6 of the first table; integration-queue is off on a fresh home | — | ⚠ unknown |

## 4. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| DF1 | One helper at a time, beside DSH, on a scratch home; the lead stays in DSH until G9 and G10 work. | `DECIDED` (lead for the owner, 2026-12-06) |
| DF2 | Each friction becomes a row here with the failing command, then a slice in the plan that owns the feature. | `DECIDED` (lead for the owner, 2026-12-06) |
| DF3 | A DSH ↔ notrecode result bridge (G10) through `dsh-compat` or MCP rather than a new channel. | `CANDIDATE` |
| DF4 | Helpers run on cachyos with the OpenCode free models while the Claude and Codex plans are spent; Opus/Sol through the same recipe once a plan has room (`notre accounts quota <id>`). | `PREFERRED` |
| DF5 | The repository declares `pnpm install --frozen-lockfile --prefer-offline` as its thread workspace setup step (`.notrecode/workspace.json`); it runs only in a trusted project. Cloning the project's `node_modules` folders first (macOS, one call per folder) was tried on 2026-12-26 and rejected: 15.4 s with pnpm's check against 10.5 s for pnpm alone (M4, load 9 to 11, one pair), and it carries the project's caches along. Since `f5d2023a1f94` a new workspace is filled once, not twice: about 12 % less until jj's first look is done, at equal load (two pairs). On the live server `workspaces.create` went from a median of 67 s (27 calls, load mostly 20 to 38) to 28 s (10 calls, load 8 to 21); most of that is probably the quieter machine. | `DECIDED` (owner, 2026-12-07) |
| DF6 | An agent-runtimes setting `globalInstructions`, default on, decides whether a local Claude Code or OpenCode turn loads the person's own global instructions; off sets `CLAUDE_CODE_DISABLE_CLAUDE_MDS` (every CLAUDE.md) or an empty `OPENCODE_CONFIG_DIR`. Codex has no switch for `$CODEX_HOME/AGENTS.md`. | `DECIDED` (owner, 2026-12-07) |

## 5. Recipe for the lead (cachyos, one helper)

```sh
ssh astahmer@cachyos-x8664-alex
S=~/fleet/scratch-<name>; mkdir -p $S && cd $S
git clone -q git@github.com-notrecode:astahmer/NOTREcode.git cli && jj git clone git@github.com-notrecode:astahmer/NOTREcode.git proj
(cd cli && pnpm install --frozen-lockfile --prefer-offline && node apps/cli/build.ts --no-binaries)
cat > notre <<EOF
#!/usr/bin/env bash
export PATH=\$HOME/.nix-profile/bin:\$HOME/.local/share/fnm/node-versions/v24.11.1/installation/bin:\$PATH NOTRECODE_HOME=$S/home
exec node $S/cli/apps/cli/dist/notre.mjs "\$@"
EOF
chmod +x notre
cd proj
../notre accounts adopt --kinds claude --kinds codex --kinds opencode
../notre plugins enable agent-runtimes
for a in claude-default codex-default opencode-default; do ../notre accounts quota $a | grep -E 'exhausted"|reason'; done
(setsid nohup ../notre serve --host 127.0.0.1 --port 0 > ../serve.log 2>&1 & echo $! > ../serve.pid)
until grep -q ^http ../serve.log; do sleep 1; done; U=$(grep -m1 ^http ../serve.log)
../notre chat new "$(cat ../brief.md)" --title "<task>" --workspace --permission-mode full-access \
  --agent opencode --model opencode/deepseek-v4.1-flash-free --remote-url $U 2> ../chat.err   # or claude-code / codex
T=$(grep -om1 'thread-[0-9a-f-]*' ../chat.err | cut -d- -f2-)
../notre threads digest $T --remote-url $U; ../notre usage thread $T --remote-url $U
cd ../proj-threads/thread-$T && jj diff -r 'main@origin..@' --git > ../../$T.patch   # G9: bring it home
```

Back on the Mac: `scp` the patch, `jj new -B @ -m "<title>"`, `git apply`, then land as any helper's revision. End:
`kill $(cat $S/serve.pid)`, `rm -rf $S`. A trusted project installs `node_modules` in each new thread workspace (G3).

## 6. Slices

| Slice | What | Fails first | State |
| ----- | ---- | ----------- | ----- |
| DF-a | Run one small docs helper as a notrecode thread; write every friction into §3 | — (a dogfood pass) | done 2026-12-06 |
| DF-b | G1 and G2 | `opencode.system.test.ts` (TextDelta), `chat.test.ts` (`--permission-mode`) | done |
| DF-c | G9 patch export and G10 result bridge | a DSH session receives the thread's final answer and its patch | open |
| DF-d | G3–G6, the small ones | per row | open |

Resume here: DF-a and DF-b done (cachyos, OpenCode free model); next a code helper with remote tests (G12), then DF-c.
