#!/usr/bin/env bash
# capture-hold.sh — may a landing line pass the capture-freshness hold that land-line.sh enforces (rc=3 "STALE captures")?
#
# The check compares every committed capture with the UI it shows; when main's captures are stale, EVERY line is held,
# including the one whose own change retakes them. That deadlocks the queue: no line can refresh the captures because the
# hold refuses the refresh too (2026-12-12: the burst held every line, the capture refresh among them).
#
# A capture-repair line is one whose own change refreshes or repairs the captures. It passes the hold; every other line is
# still refused while the captures are stale, so a UI fix never lands over pictures that no longer show it.
#
# usage: capture-hold.sh <bookmark>             (the line's changed paths against main@origin, on stdin)
# exit 0: a capture-repair line, may pass the hold.  1: the hold applies.
set -uo pipefail
bookmark=${1:-}
files=$(cat)
# 1. Named as a repair: a bookmark that says captures (`l-captures-retake`, `l-guard-captures`, …). Whoever names a line
#    that way is saying what it does, and the bookmark is the one label every lander, queue row and log line shows.
case $bookmark in *capture*) exit 0 ;; esac
# 2. Changes the pictures or the stamps that make them fresh, or the runner/checker that writes them: retaking a group
#    commits `apps/web/artifacts/…`, fixing the check touches `tooling/capture-freshness/`, the generator
#    `verification/src/proofs/` or the scene runner `apps/web/test/scene-captures.system.test.ts`.
printf '%s\n' "$files" | grep -qE '^(apps/web/artifacts/|tooling/capture-freshness/|verification/src/proofs/|apps/web/test/scene-captures\.system\.test\.ts$)' && exit 0
exit 1
