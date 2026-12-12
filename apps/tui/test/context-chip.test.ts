/**
 * The status line's context chip rounds its shares to a whole percent. A decimal used to cost two columns, and at 80
 * columns the footer dropped the chip instead of the keys: `ctx 1.1%` became `ctx 1%`, `ctx 9.6%` became `ctx 10%`.
 */
import { describe, expect, it } from '@effect/vitest'
import { contextChipText, formatPercent } from '../src/app/context-chip.ts'

describe('formatPercent', () => {
  it('rounds one decimal to the nearest whole percent', () => {
    expect(formatPercent(1.1)).toBe('1%')
    expect(formatPercent(9.6)).toBe('10%')
  })

  it('leaves whole percent alone', () => {
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(100)).toBe('100%')
  })
})

describe('contextChipText', () => {
  it('drops the decimal that cost the chip its room at 80 columns', () => {
    expect(contextChipText({ percent: 1.1, hitPercent: null })).toBe(' ctx 1% ')
  })

  it('rounds the cache share too, when the provider reported one', () => {
    expect(contextChipText({ percent: 9.6, hitPercent: 42.4 })).toBe(' ctx 10% · cache 42% ')
  })

  it('draws no chip when the window share rounds to nothing', () => {
    expect(contextChipText({ percent: 0.1, hitPercent: null })).toBeNull()
    expect(contextChipText({ percent: 0, hitPercent: null })).toBeNull()
  })

  it('keeps the chip when only the cache has a number worth showing', () => {
    expect(contextChipText({ percent: 0.1, hitPercent: 42.4 })).toBe(' ctx 0% · cache 42% ')
  })
})
