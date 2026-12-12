#!/usr/bin/env bash
# land-line.sh <tip-commit-id> <bookmark> [--forget-workspace <name>]
# Rebase one landing line onto main@origin, take main's side of generated files and size budgets, set
# every size budget from the build measured on the integrated tree, refuse stale captures, then push the line as
# <bookmark> and hand it to the fleet lander. See README.md for the environment it reads.
set -u
# Every jj call is scripted: never a pager, never color. Reads whose answer an unrecorded edit cannot change add
# --ignore-working-copy through `jjr`, so the lander's own working copy is not snapshotted by each of them.
jj() { command jj --no-pager --color=never "$@"; }
jjr() { command jj --no-pager --color=never --ignore-working-copy "$@"; }
usage() { echo "usage: land-line.sh <tip-commit-id> <bookmark> [--forget-workspace <name>]" >&2; exit 64; }
[ $# -ge 2 ] || usage
T0=$1; B=$2; shift 2
FORGET=""
while [ $# -gt 0 ]; do case $1 in --forget-workspace) FORGET=${2:?}; shift 2 ;; *) usage ;; esac; done
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=${LAND_LINE_REPO:-$(jj workspace root 2>/dev/null)}
FLEET=${NOTRECODE_FLEET_DIR:?set NOTRECODE_FLEET_DIR to the folder holding landq.sh and landq/}
cd "$REPO" || exit 1
jj git fetch >/dev/null 2>&1

# Land from commit ids: a bookmark moves under you (editor extensions, other workspaces, a fixer's push).
if [ -n "$(jjr bookmark list "$T0" 2>/dev/null)" ]; then echo "$B: '$T0' is a bookmark; name the tip by its commit id"; exit 1; fi
# A concurrent ref writer can briefly hide a queued commit. Never retry a successful read.
for attempt in 1 2 3; do
  [ -n "$(jjr log -r "$T0" --no-graph -T 'commit_id.short(12)' 2>/dev/null)" ] && break
  [ "$attempt" = 3 ] && { echo "$B: no revision $T0"; exit 1; }
  sleep 20
done
# The tip is followed by a private bookmark, which only this script's own rewrites move. Never by change id: a fixer's
# git rebase keeps jj's change-id header, so its copy of the line shares the line's change ids, and on import jj took
# that copy for the line's newest version (2026-12-06, l-r38-share landed from a fixer's old copy).
TB="land-line-$B"
jj bookmark set "$TB" -r "$T0" --allow-backwards >/dev/null 2>&1 || { echo "$B: cannot pin $T0"; exit 1; }
trap 'jj bookmark delete "$TB" >/dev/null 2>&1' EXIT

# Forget the helper's workspace only on request, only when it is empty, and only when no process still runs in it: a
# helper that may be resumed writes into nothing once its folder is gone (plan-and-delegate §10.3).
if [ -n "$FORGET" ]; then
  dir=$(dirname "$REPO")/$FORGET
  if [ ! -d "$dir" ]; then echo "$B: no workspace folder $dir"
  elif lsof -a -d cwd -Fn 2>/dev/null | grep -qE "^n$dir(/|$)"; then echo "$B: workspace $FORGET kept: a process runs in it"
  elif [ "$(jj log -r "$FORGET@" --no-graph -T empty 2>/dev/null)" != "true" ]; then echo "$B: workspace $FORGET kept: its @ is not empty"
  else
    E=$(jj log -r "$FORGET@" --no-graph -T 'commit_id.short(12)')
    jj workspace forget "$FORGET" && rm -rf "${dir:?}" && jj abandon "$E" >/dev/null 2>&1 && echo "$B: forgot workspace $FORGET"
  fi
fi

tip() { jjr log -r "$TB" --no-graph -T 'commit_id.short(12)' 2>/dev/null; }
first_conflict() { jjr log -r "main@origin::$(tip) & conflicts()" --reversed --no-graph -T 'commit_id.short(12)++"\n"' | head -1; }
for r in $(jjr log -r "roots(main@origin..$(tip))" --no-graph -T 'commit_id.short(12)++" "'); do jj rebase -s "$r" -d main@origin >/dev/null 2>&1; done

# The budget files and pictures take main's side (budgets are set from the measured build below, and a stale picture is
# caught by captures:check); generated files take main's copy and are regenerated. A plan or doc both sides only added
# to keeps both additions, and the flat stamps file merges key by key (resolve.sh). A CLI render-parity recording or a TUI
# frame takes the line's side: the gate's tests re-run it on the integrated tree and judge it. Anything else is a real
# conflict.
for _ in $(seq 1 12); do
  r=$(first_conflict); [ -z "$r" ] && break
  files=$(jjr resolve --list -r "$r" 2>/dev/null | awk '{print $1}'); [ -z "$files" ] && continue
  jj new "$r" >/dev/null 2>&1
  for f in $files; do
    # One list for every resolver: classify.sh, shared with the lander (tooling/land-queue/land-git.sh).
    case $(bash "$HERE/classify.sh" "$f") in
      main | main-regen) jj restore --from main@origin "$f" >/dev/null 2>&1 ;;
      line) jj resolve -r "$r" --tool :theirs "$f" >/dev/null 2>&1 ;;
      merge) bash "$HERE/resolve.sh" "$f" || { echo "$B: UNHANDLED $f in $r (a side changes lines, not only adds)"; jj new main@origin >/dev/null 2>&1; exit 2; } ;;
      *) echo "$B: UNHANDLED $f in $r"; jj new main@origin >/dev/null 2>&1; exit 2 ;;
    esac
  done
  jj squash --into "$r" -m "$(jjr log -r "$r" --no-graph -T description)" >/dev/null 2>&1
done
C=$(jjr log -r "main@origin::$(tip) & conflicts()" --no-graph -T 'change_id.short()')
[ -n "$C" ] && { echo "$B: CONFLICTS left [$C]"; exit 2; }
T=$(tip)

jj new "$T" >/dev/null 2>&1
# land-git.sh checks and repairs derived files on the staged batch. Only refresh dependencies for the local
# budget build when the line changed them, not once per conflict and again on every line.
deps=$(jjr diff --from main@origin --to "$T" --name-only pnpm-lock.yaml pnpm-workspace.yaml) || exit 1
if [ -n "$deps" ] || [ ! -d node_modules ]; then
  pnpm install --offline --frozen-lockfile || exit 1
fi
# Size budgets: helpers never edit them; the measured build on the integrated tree decides (set-budgets.sh, which the
# lander also runs once per batch when stacked lines both moved a budget).
RAISES=$(bash "$HERE/set-budgets.sh" 2>/dev/null)
if [ -n "$RAISES" ]; then
  jj describe -m "build: size budgets for $B on today's main

$RAISES

Changelog: none" >/dev/null
  T=$(jj log -r @ --no-graph -T 'commit_id.short(12)'); jj new >/dev/null 2>&1
fi
# A capture main left stale under the line is retaken here, one group at a time, and committed on the line; a group with
# no known retake, or one still stale after its retake, refuses the line as before.
retake_stale() {
  local out groups g
  out=$(timeout 900 node --run captures:check 2>&1)
  case "$out" in *"every committed capture"*) return 0 ;; esac
  groups=$(echo "$out" | sed -nE 's/^✗ ((panel|scene):[A-Za-z0-9._-]+):.*/\1/p')
  [ -n "$groups" ] || return 1
  for g in $groups; do
    case $g in
      panel:*) NOTRECODE_SCREENSHOTS=1 timeout 900 node --run proofs:generate -- --group "$g" >/dev/null 2>&1 ;;
      scene:*)
        NOTRECODE_SCREENSHOTS=1 NOTRECODE_SCENE_PLUGINS="${g#scene:}" timeout 900 \
          pnpm exec vitest run --project system apps/web/test/scene-captures.system.test.ts -t 'opens every scene' >/dev/null 2>&1 ;;
    esac || return 1
  done
  echo $groups
}
RETAKEN=$(retake_stale)
if [ -n "$RETAKEN" ] && [ -n "$(jj diff --name-only 2>/dev/null)" ]; then
  jj describe -m "test(web): retake $RETAKEN on today's main

Changelog: none" >/dev/null
  T=$(jj log -r @ --no-graph -T 'commit_id.short(12)'); jj new >/dev/null 2>&1
  echo "$B: retook $RETAKEN"
fi
CC=$(timeout 900 node --run captures:check 2>&1 | tail -3); echo "$B: captures: $(echo "$CC" | tail -1)"
# Every revision decides its changelog line at landing (WH29): `Changelog: <sentence>` or `Changelog: none`. Warned,
# not refused, while the habit forms; plans:check names each revision that decided nothing.
MISSING=$(node tooling/plans-check/main.ts --revset "main@origin..$T" 2>&1 | grep -c 'missing-changelog' || true)
[ "${MISSING:-0}" != 0 ] && echo "$B: WARNING $MISSING revision(s) without a Changelog: line (node tooling/plans-check/main.ts --revset 'main@origin..$T' lists them)"
jj new main@origin >/dev/null 2>&1
# A capture-repair line passes the hold (`capture-hold.sh` holds the one rule): the line whose own change retakes or
# repairs the captures must never be held by the staleness it exists to end. Without that, main's stale captures hold
# every line, the repair line among them, and nothing can refresh them (2026-12-12: the burst deadlocked that way). Any
# other line is refused as before while main's captures are stale.
CAPTURE_REPAIR="$HERE/capture-hold.sh"
case "$CC" in
  *"every committed capture"*) ;;
  *)
    if [ -f "$CAPTURE_REPAIR" ] && jj diff --name-only "main@origin..$T" 2>/dev/null | bash "$CAPTURE_REPAIR" "$B"; then
      echo "$B: STALE captures, but this line repairs them (bookmark or changed files): passing the hold"
    else
      echo "$B: STALE captures, not landing"; echo "$CC"; exit 3
    fi ;;
esac

jj bookmark set "$B" -r "$T" --allow-backwards >/dev/null 2>&1
jj git push -b "$B" >/dev/null 2>&1 || { echo "$B: push refused"; exit 4; }
# Enqueue, never wait on the lander (2026-12-06: this script ran land-remote.sh, which exited at once while another
# drainer held its lock, and two such loops waited on each other for two hours). The queue's one consumer lands it; a
# detached follower runs the after-land or refusal hook when the entry ends. LAND_LINE_WAIT=1 blocks until then.
LANDQ=${LAND_LINE_QUEUE:-$FLEET/landq.sh}
Q=$(bash "$LANDQ" enqueue "$B" --by land-line) || { echo "$B: could not enqueue: $Q"; exit 4; }
echo "$B: $Q"
SEQ=$(echo "$Q" | awk '/^QUEUED/{print $2; exit}')
follow() {
  local V; V=$(bash "$LANDQ" wait "$SEQ")
  echo "$V"
  case "$V" in
    *"	pushed	"*) [ -n "${LAND_LINE_AFTER_LAND:-}" ] && bash -c "$LAND_LINE_AFTER_LAND"; return 0 ;;
  esac
  # The lander writes main's known reds after every gate run: say which failures were main's, not this line's.
  [ -f "$FLEET/known-reds.txt" ] && echo "$B: known reds for $(head -1 "$FLEET/known-reds.txt"): $(grep -c '^red ' "$FLEET/known-reds.txt")"
  [ -n "${LAND_LINE_ON_REFUSAL:-}" ] && B=$B bash -c "$LAND_LINE_ON_REFUSAL"
  return 5
}
if [ "${LAND_LINE_WAIT:-0}" = 1 ]; then follow; exit $?; fi
trap - EXIT; jj bookmark delete "$TB" >/dev/null 2>&1
(follow >>"$FLEET/landq/follow-$SEQ-$B.log" 2>&1 &)
echo "$B: queued as $SEQ; \`bash $LANDQ status\` shows it, $FLEET/landq/follow-$SEQ-$B.log gets its verdict"
