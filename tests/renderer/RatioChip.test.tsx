import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SessionComposer } from '../../src/renderer/composer/SessionComposer'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { UsageCorner } from '../../src/renderer/usage/UsageCorner'
import { UsageProvider } from '../../src/renderer/usage/useUsage'
import { WeekHoursProvider } from '../../src/renderer/usage/useWeekHours'
import { defaultSchedule, SCHEDULE_KEY, type WeekHours } from '../../src/shared/schedule'
import type { FixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { pollUntil, tooltipOf } from './tooltip'

const HOUR = 3_600_000
const HOURS: WeekHours = { asOf: new Date(2026, 11, 12, 12).getTime(), timeZone: defaultSchedule().timeZone, agentMs: 136.8 * HOUR, previousAgentMs: 112.4 * HOUR }
const REPLY = { kind: 'reply', model: null, provider: 'claude', folder: '/w', onReply: async () => {} } as const

function renderChip(hours: WeekHours, composers?: ReactNode) {
  const bridge = createFixtureBridge({ hours, settings: { [SCHEDULE_KEY]: JSON.stringify(defaultSchedule()) } })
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

const chip = () => screen.getByRole('group', { name: /This week/ })

describe('RatioChip', () => {
  it('shows both weekly ratios and their change on hover', async () => {
    renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    expect(chip()).toHaveAccessibleName('This week 3.42× · Last week 2.81×. This week · 136h 48m agent / 40h scheduled. Last week · 112h 24m agent / 40h scheduled. +21.7% vs last week')
    const tip = tooltipOf(chip())!
    expect(tip).toContain('This week 3.42× · Last week 2.81×')
    expect(tip).toContain('This week · 136h 48m agent / 40h scheduled')
    expect(tip).toContain('+21.7% vs last week')
  })

  it('compares elapsed scheduled time with the full prior week and updates on a new reading alone', async () => {
    const bridge = renderChip({ ...HOURS, asOf: new Date(2026, 11, 8, 13).getTime(), agentMs: 24 * HOUR, previousAgentMs: 40 * HOUR })
    await pollUntil(() => expect(chip()).toHaveTextContent('2.00×'))
    expect(tooltipOf(chip())).toContain('+100.0% vs last week')
    bridge.hours.get = async () => ({ ...HOURS, asOf: new Date(2026, 11, 8, 17).getTime(), agentMs: 24 * HOUR, previousAgentMs: 40 * HOUR })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await pollUntil(() => expect(chip()).toHaveTextContent('1.50×'))
  })

  it('shows early agent work before the first scheduled hour without a fictitious ratio', async () => {
    renderChip({ ...HOURS, asOf: new Date(2026, 11, 7, 7).getTime(), agentMs: 3 * HOUR })
    await pollUntil(() => expect(chip()).toHaveTextContent('—'))
    expect(tooltipOf(chip())).toContain('3h agent / 0m scheduled')
    expect(tooltipOf(chip())).not.toContain('%')
    expect(screen.queryByRole('button', { name: /Set your work schedule/ })).toBeNull()
  })

  it('updates both ratios on schedule changes without rescanning and clears them when all days are off', async () => {
    const bridge = renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    const get = vi.spyOn(bridge.hours, 'get')
    const changeDays = (days: number[]) => act(() => bridge.settings.set(SCHEDULE_KEY, JSON.stringify({ ...defaultSchedule(), days })))
    await changeDays([1, 2, 3, 4])
    expect(chip()).toHaveAccessibleName('This week 4.28× · Last week 3.51×. This week · 136h 48m agent / 32h scheduled. Last week · 112h 24m agent / 32h scheduled. +21.7% vs last week')
    await changeDays([])
    expect(screen.getByRole('button', { name: /Set your work schedule/ })).toBeInTheDocument()
    expect(screen.queryByText(/×/)).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('refreshes the week boundary once when the time zone changes', async () => {
    const bridge = renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    const get = vi.spyOn(bridge.hours, 'get')
    const zone = HOURS.timeZone === 'Asia/Tokyo' ? 'UTC' : 'Asia/Tokyo'
    await act(() => bridge.settings.set(SCHEDULE_KEY, JSON.stringify(defaultSchedule(zone))))
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('offers a retry instead of asking to set a saved schedule again when a read fails', async () => {
    const bridge = renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    const get = vi.spyOn(bridge.hours, 'get')
    vi.spyOn(bridge.settings, 'get').mockRejectedValueOnce(new Error('unavailable'))
    await act(() => bridge.settings.set(SCHEDULE_KEY, JSON.stringify({ ...defaultSchedule(), days: [1, 2, 3, 4] })))
    fireEvent.click(screen.getByRole('button', { name: /Work schedule unavailable/ }))
    await pollUntil(() => expect(chip()).toHaveTextContent('4.28×'))
    expect(get).not.toHaveBeenCalled()
  })

  it('marks incomplete current coverage without claiming a percentage change', async () => {
    renderChip({ ...HOURS, partial: true })
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×*'))
    expect(tooltipOf(chip())).toContain('Some execution records are incomplete.')
    expect(tooltipOf(chip())).not.toContain('%')
  })

  it('marks an incomplete previous period separately', async () => {
    renderChip({ ...HOURS, previousPartial: true })
    await pollUntil(() => expect(tooltipOf(chip())).toContain('This week 3.42× · Last week 2.81×*'))
    expect(tooltipOf(chip())).not.toContain('%')
  })

  it('reads the hours every minute independently of settings and usage', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bridge: FixtureBridge = renderChip(HOURS)
      const get = vi.fn(async () => HOURS)
      bridge.hours.get = get
      await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
      act(() => bridge.setUsage({}))
      expect(get).not.toHaveBeenCalled()
      await act(() => bridge.settings.set('ui.layout', 'left'))
      expect(get).not.toHaveBeenCalled()
      await act(async () => vi.advanceTimersByTime(60_000))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(1))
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
    const ratio = await screen.findByRole('group', { name: /This week/ })
    expect(screen.getByRole('group', { name: 'Usage' })).toContainElement(ratio)
    expect(ratio.querySelector('svg')).toBeInTheDocument()
  })

  it('shows fresh readings without disturbing a draft', async () => {
    const bridge = renderChip(HOURS, <SessionComposer mode={REPLY} />)
    await pollUntil(() => expect(chip()).toHaveTextContent('3.42×'))
    const box = screen.getByRole('combobox', { name: 'Message' })
    fireEvent.change(box, { target: { value: 'Fix the build' } })
    bridge.hours.get = async () => ({ ...HOURS, agentMs: 80 * HOUR })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await pollUntil(() => expect(chip()).toHaveTextContent('2.00×'))
    expect(box).toHaveValue('Fix the build')
  })
})
