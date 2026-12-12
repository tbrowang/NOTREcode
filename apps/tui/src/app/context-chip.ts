/**
 * The status line's context chip. The window and cache shares arrive with one decimal (`percentOf` in
 * `plugins/agent-loop/src/context-report.ts`), which costs two columns for a number nobody acts on at that precision:
 * at 80 columns the chip dropped from the footer entirely. A whole percent keeps it there, and a share that rounds to
 * nothing no longer draws a chip at all.
 */
export interface ContextChipInput {
  /** Share of the context window in use, in percent. */
  readonly percent: number
  /** Share of this turn's input that came from cache, in percent; null when the provider said nothing. */
  readonly hitPercent: number | null
}

/** A share as the chip spells it: `1.1` → `1%`, `9.6` → `10%`. */
export const formatPercent = (value: number): string => `${Math.round(value)}%`

/**
 * The chip, or null when it has nothing to say. A window share that rounds to 0% is no share at all: a fresh thread's
 * system prompt is a fraction of a percent, and `ctx 0%` on an idle screen reads as a number the user must act on. The
 * provider's cache share is the one thing worth the room at that size, so a reported one keeps the chip.
 */
export const contextChipText = (context: ContextChipInput): string | null => {
  const percent = formatPercent(context.percent)
  if (percent === '0%' && context.hitPercent === null) return null
  return ` ctx ${percent}${context.hitPercent === null ? '' : ` · cache ${formatPercent(context.hitPercent)}`} `
}
