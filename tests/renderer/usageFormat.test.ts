import { describe, expect, it } from 'vitest'
import { hoursSummary, windowLine, windowParts } from '../../src/renderer/usage/format'
import type { UsageWindow } from '../../src/shared/usage'

const HOUR = 3_600_000
const NOW = Date.now()

/** Three days on at 4:00 PM, named by its weekday. */
const reset = new Date(NOW)
reset.setDate(reset.getDate() + 3)
reset.setHours(16, 0, 0, 0)
const WEEKDAY = reset.toLocaleDateString('en-US', { weekday: 'short' })

const window = (resetsAt: string | null): UsageWindow => ({ label: 'Weekly', kind: 'weekly', percentUsed: 64.4, resetsAt })

describe('usage format', () => {
  it('windowParts gives the label, the rounded percent used, and the reset', () => {
    expect(windowParts(window(reset.toISOString()), NOW)).toEqual({ label: 'Weekly', used: '64% used', reset: `resets ${WEEKDAY} 4:00 PM` })
  })

  it('windowParts has no reset when none is known or the one given does not parse', () => {
    expect(windowParts(window(null), NOW).reset).toBeNull()
    expect(windowParts(window('soon'), NOW).reset).toBeNull()
  })

  it('windowLine joins the parts, leaving out a missing reset', () => {
    expect(windowLine(window(reset.toISOString()), NOW)).toBe(`Weekly · 64% used · resets ${WEEKDAY} 4:00 PM`)
    expect(windowLine(window('soon'), NOW)).toBe('Weekly · 64% used')
  })

  it('uses scheduled hours for ratios and compares ratios across unequal periods', () => {
    expect(hoursSummary({ agentMs: 40 * HOUR, previousAgentMs: 0, humanMs: 20 * HOUR, previousHumanMs: 40 * HOUR }).current).toBe('2.00×')
    expect(hoursSummary({ agentMs: HOUR, previousAgentMs: HOUR / 2, humanMs: 20 * HOUR, previousHumanMs: 40 * HOUR }).detail).toBe('+300.0% vs last week')
    expect(hoursSummary({ agentMs: 0, previousAgentMs: HOUR, humanMs: 20 * HOUR, previousHumanMs: 40 * HOUR }).detail).toBe('-100.0% vs last week')
  })

  it('shows a recorded zero for the previous period without dividing by zero', () => {
    const summary = hoursSummary({ agentMs: HOUR, previousAgentMs: 0, humanMs: 20 * HOUR, previousHumanMs: 40 * HOUR })
    expect(summary.periods).toContain('Last week 0.00×')
    expect(summary.detail).toBeNull()
    const missing = hoursSummary({ agentMs: HOUR, previousAgentMs: 0, previousPartial: true, humanMs: 20 * HOUR, previousHumanMs: 40 * HOUR })
    expect(missing.periods).toBe('This week 0.05× · Last week n/a')
    expect(missing.detail).toBeNull()
    expect(hoursSummary({ agentMs: HOUR, previousAgentMs: 0, partial: true, humanMs: 0, previousHumanMs: 40 * HOUR }).current).toBe('—')
  })
})
