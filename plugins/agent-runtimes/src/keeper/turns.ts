/**
 * The CLI turns this process follows through a keeper, by keeper, and whether this process handed them over. One registry
 * per process, shared by every runtime of this package: a server that hands its port to a successor marks them all
 * (`agent.external.handover`), and each turn's scope then detaches from its keeper instead of stopping its CLI. A warm
 * session's keeper is named after the session, not the run: the run is kept beside it, since the draining server waits
 * on runs. A plain stop marks the warm sessions only (`warmOnly`): they keep working under their keepers, a `serve` stop
 * then stops them and the next server adopts them (owner, 2026-12-11), while a turn's own keeper still stops its CLI.
 */
const turns = new Map<string, { readonly runId: string; readonly session: boolean; handedOver: boolean }>()

export const KeeperTurns = {
  hold: (turn: { readonly keeperId: string; readonly runId: string; readonly session?: boolean }) =>
    void turns.set(turn.keeperId, { runId: turn.runId, session: turn.session === true, handedOver: false }),
  release: (keeperId: string) => void turns.delete(keeperId),
  handedOver: (keeperId: string) => turns.get(keeperId)?.handedOver === true,
  /**
   * Marks every followed turn as handed over and names their runs, so the draining server stops waiting for them. With
   * `warmOnly`, only a warm session's turn is marked (a plain stop: its keeper keeps the CLI, a turn's own keeper stops
   * its CLI when the server leaves as before).
   */
  handOver: (options: { readonly warmOnly?: boolean } = {}): ReadonlyArray<string> => {
    const marked = [...turns.values()].filter(turn => options.warmOnly !== true || turn.session)
    for (const turn of marked) turn.handedOver = true
    return marked.map(turn => turn.runId).sort()
  },
} as const
