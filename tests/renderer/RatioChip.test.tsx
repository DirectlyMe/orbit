import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SessionComposer } from '../../src/renderer/composer/SessionComposer'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { UsageCorner } from '../../src/renderer/usage/UsageCorner'
import { UsageProvider } from '../../src/renderer/usage/useUsage'
import { WeekHoursProvider } from '../../src/renderer/usage/useWeekHours'
import { SCHEDULE_KEY, type WeekHours } from '../../src/shared/schedule'
import type { FixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { pollUntil, tooltipOf } from './tooltip'

const HOUR = 3_600_000
/** Two days ago at 4:00 PM local, as the week's start, named by its weekday. */
const start = new Date()
start.setDate(start.getDate() - 2)
start.setHours(16, 0, 0, 0)
const WEEK_START = start.getTime()
const SINCE = `since ${start.toLocaleDateString('en-US', { weekday: 'short' })} 4:00 PM`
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

const chip = () => screen.getByRole('group', { name: /hours/ })

describe('RatioChip', () => {
  it('shows the ratio to one decimal, and agents and your hours since the week began on hover', async () => {
    renderChip(HOURS)
    await pollUntil(() => expect(chip()).toHaveTextContent('2.5x'))
    expect(chip()).toHaveAccessibleName('Agents worked 2.5x your hours this week')
    const tip = tooltipOf(chip())!
    expect(tip).toContain('This week 2.5x · Last week 1.8x')
    expect(tip).toContain(`Agents 61h · You 24h ${SINCE}`)
    expect(tip).not.toContain('Gemini')
  })

  it('shows n/a before any scheduled time has passed, and agent hours still', async () => {
    renderChip({ weekStart: WEEK_START, agentMs: 3 * HOUR, humanMs: 0, ratio: null, previousRatio: null })
    await pollUntil(() => expect(chip()).toHaveTextContent('n/a'))
    expect(chip()).toHaveAccessibleName('Agents and your hours this week: no ratio yet')
    const tip = tooltipOf(chip())!
    expect(tip).toContain('This week n/a · Last week n/a')
    expect(tip).toContain(`Agents 3h · You 0m ${SINCE}`)
    expect(tip).toContain('None of your scheduled work time has passed yet this week.')
  })

  it('keeps a zero last-week ratio visible before scheduled time starts this week', async () => {
    renderChip({ ...HOURS, humanMs: 0, ratio: null, previousRatio: 0 })
    await pollUntil(() => expect(tooltipOf(chip())).toContain('This week n/a · Last week 0.0x'))
  })

  it('reads the hours again on a usage or schedule change, and every minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bridge: FixtureBridge = renderChip(HOURS)
      const get = vi.fn(async () => HOURS)
      bridge.hours.get = get
      await pollUntil(() => expect(chip()).toHaveTextContent('2.5x'))
      act(() => bridge.setUsage({}))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(1))
      await act(() => bridge.settings.set(SCHEDULE_KEY, '{}'))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(2))
      // Another setting is not the schedule.
      await act(() => bridge.settings.set('ui.layout', 'left'))
      await act(async () => vi.advanceTimersByTime(60_000))
      await pollUntil(() => expect(get).toHaveBeenCalledTimes(3))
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
    const ratio = await screen.findByRole('group', { name: /hours/ })
    expect(screen.getByRole('group', { name: 'Usage' })).toContainElement(ratio)
    expect(ratio.querySelector('svg')).toBeInTheDocument()
  })

  it('shows fresh readings without disturbing a draft', async () => {
    const bridge = renderChip(HOURS, <SessionComposer mode={REPLY} />)
    await pollUntil(() => expect(chip()).toHaveTextContent('2.5x'))
    const box = screen.getByRole('combobox', { name: 'Message' })
    fireEvent.change(box, { target: { value: 'Fix the build' } })
    bridge.hours.get = async () => ({ ...HOURS, humanMs: 30 * HOUR, ratio: 61 / 30 })
    act(() => bridge.setUsage({}))
    await pollUntil(() => expect(chip()).toHaveTextContent('2.0x'))
    expect(box).toHaveValue('Fix the build')
  })
})
