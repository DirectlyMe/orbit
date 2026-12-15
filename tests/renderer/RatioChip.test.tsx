import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SessionComposer } from '../../src/renderer/composer/SessionComposer'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { UsageCorner } from '../../src/renderer/usage/UsageCorner'
import { UsageProvider } from '../../src/renderer/usage/useUsage'
import { WeekHoursProvider } from '../../src/renderer/usage/useWeekHours'
import { capacityKey, type WeekHours } from '../../src/shared/schedule'
import type { FixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { pollUntil, tooltipOf } from './tooltip'

const HOUR = 3_600_000
const WEEK_START = Date.parse('2026-11-30T05:00:00Z')
const HOURS: WeekHours = { weekStart: WEEK_START, agentMs: 61 * HOUR, humanMs: 24 * HOUR, ratio: 61 / 24, previousRatio: 1.8 }
const REPLY = { kind: 'reply', model: null, provider: 'claude', folder: '/w', onReply: async () => {} } as const

function renderChip(hours: WeekHours, composers?: ReactNode) {
  const bridge = createFixtureBridge({ hours })
  render(
    <WeekHoursProvider bridge={bridge}>
      <UsageProvider bridge={bridge}>
        {composers}
        <UsageCorner />
      </UsageProvider>
    </WeekHoursProvider>,
  )
  return bridge
}

const chip = () => screen.getByRole('group', { name: /weekly capacity/ })

describe('RatioChip', () => {
  it('shows the ratio to two decimals, and agents and your hours since the week began on hover', async () => {
    renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('2.54×'))
    expect(chip()).toHaveAccessibleName('Agents worked 2.54× of weekly capacity so far. Agents 61h · Capacity 24h')
    const tip = tooltipOf(chip())!
    expect(tip).toContain('This week 2.54× · Last week 1.80×')
    expect(tip).toContain(`Agents 61h · Capacity 24h`)
    expect(tip).toContain('Each weekday counts from midnight Eastern.')
  })

  it('marks partial coverage on the bar and explains it on hover', async () => {
    renderChip({ ...HOURS, partial: true, previousRatio: null })
    await pollUntil(() => expect(chip()).toHaveTextContent('2.54×*'))
    expect(tooltipOf(chip())).toContain('Some execution records are incomplete.')
  })

  it('shows n/a with no eligible capacity, and agent hours still', async () => {
    renderChip({ weekStart: WEEK_START, agentMs: 3 * HOUR, humanMs: 0, ratio: null, previousRatio: null })
    await pollUntil(() => expect(chip()).toHaveTextContent('n/a'))
    expect(chip()).toHaveAccessibleName('No weekly capacity. Agents 3h · Capacity 0m')
    const tip = tooltipOf(chip())!
    expect(tip).toContain('This week n/a · Last week n/a')
    expect(tip).toContain(`Agents 3h · Capacity 0m`)
    expect(tip).toContain('No eligible hours after planned leave.')
  })

  it('keeps a zero last-week ratio visible when this week has no capacity', async () => {
    renderChip({ ...HOURS, humanMs: 0, ratio: null, previousRatio: 0 })
    await pollUntil(() => expect(tooltipOf(chip())).toContain('This week n/a · Last week 0.00×'))
  })

  it('updates the preview on the first refresh after midnight Eastern', async () => {
    const tuesday = Date.parse('2026-12-01T05:00:00Z')
    using clock = vi.spyOn(Date, 'now').mockReturnValue(tuesday - 1)
    const bridge = createFixtureBridge({ hours: HOURS }, { simulate: true })
    expect((await bridge.hours.get()).humanMs).toBe(8 * HOUR)
    clock.mockReturnValue(tuesday)
    expect((await bridge.hours.get()).humanMs).toBe(16 * HOUR)
  })

  it('reads the hours again on capacity changes only, and every minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bridge: FixtureBridge = renderChip(HOURS)
      const get = vi.fn(async () => HOURS)
      bridge.hours.get = get
      await pollUntil(() => expect(chip()).toHaveTextContent('2.54×'))
      act(() => bridge.setUsage({}))
      expect(get).not.toHaveBeenCalled()
      await act(() => bridge.settings.set(capacityKey(WEEK_START), '{}'))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(1))
      // Unrelated settings have no effect.
      await act(() => bridge.settings.set('ui.layout', 'left'))
      await act(async () => vi.advanceTimersByTime(60_000))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it('appears once in Usage even with no provider readings and both composers present', async () => {
    const settings = createFixtureBridge().settings
    renderChip(
      HOURS,
      <>
        <SessionComposer mode={{ kind: 'start', onStart: async () => {}, folders: async () => ['/w'], chooseFolder: async () => null, settings }} />
        <SessionComposer mode={REPLY} />
      </>,
    )
    const ratio = await screen.findByRole('group', { name: /weekly capacity/ })
    expect(screen.getByRole('group', { name: 'Usage' })).toContainElement(ratio)
    expect(ratio.querySelector('svg')).toBeInTheDocument()
  })

  it('shows fresh readings without disturbing a draft', async () => {
    const bridge = renderChip(HOURS, <SessionComposer mode={REPLY} />)
    await pollUntil(() => expect(chip()).toHaveTextContent('2.54×'))
    const box = screen.getByRole('combobox', { name: 'Message' })
    fireEvent.change(box, { target: { value: 'Fix the build' } })
    bridge.hours.get = async () => ({ ...HOURS, humanMs: 30 * HOUR, ratio: 61 / 30 })
    await act(() => bridge.settings.set(capacityKey(WEEK_START), '{}'))
    await pollUntil(() => expect(chip()).toHaveTextContent('2.03×'))
    expect(box).toHaveValue('Fix the build')
  })
})
