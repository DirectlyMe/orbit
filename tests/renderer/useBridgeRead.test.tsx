import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '../deferred'
import { latestRead, useBridgeRead } from '../../src/renderer/state/useBridgeRead'
import { WeekHoursProvider, useWeekHours } from '../../src/renderer/usage/useWeekHours'
import { defaultSchedule, SCHEDULE_KEY, type WeekHours } from '../../src/shared/schedule'
import { AGENT_PREFERRED_KEY, HIDDEN_KEY } from '../../src/shared/agents'
import type { ChangeEvent, OrbitBridge } from '../../src/shared/types'

/** A bridge's change channel the test drives by hand. */
function channel() {
  const listeners = new Set<(e: ChangeEvent) => void>()
  const onChange: OrbitBridge['onChange'] = (fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  return { onChange, emit: (e: ChangeEvent) => act(() => listeners.forEach((fn) => fn(e))) }
}

const isUsage = (e: ChangeEvent) => e.kind === 'usage'

/** Shows what the hook holds, and keeps each value it rendered with in `seen`. */
function Probe({ hook, seen }: { hook: () => unknown; seen?: unknown[] }) {
  const value = hook()
  seen?.push(value)
  return <output aria-label="value">{JSON.stringify(value)}</output>
}
const shown = () => screen.getByRole('status', { name: 'value' }).textContent

const flush = () => act(async () => {})

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  vi.useRealTimers()
  // Back to jsdom's own (visible).
  delete (document as { hidden?: boolean }).hidden
})

describe('useBridgeRead', () => {
  it('returns only the accepted value when a broadcast overtakes a verification read', async () => {
    const slow = deferred<number>()
    const accept = vi.fn()
    const reads = latestRead(vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(2), accept)
    const checking = reads.readBack()
    await reads.reread()
    expect(await checking).toBe(2)
    slow.resolve(1)
    await slow.promise
    expect(accept.mock.calls).toEqual([[2]])
  })

  it('does not confirm with a stale value after disposal or a superseding manual read', async () => {
    const pending = deferred<number>()
    const accept = vi.fn()
    const reads = latestRead(() => pending.promise, accept)
    const first = reads.readBack()
    const second = reads.readBack()
    expect(await first).toBeUndefined()
    reads.dispose()
    expect(await second).toBeUndefined()
    pending.resolve(3)
    await pending.promise
    expect(accept).not.toHaveBeenCalled()
  })

  it('reads at once and on each picked change; only the newest read lands, and a failed read keeps what showed', async () => {
    const { onChange, emit } = channel()
    const answers: { resolve: (v: number) => void; reject: (e: Error) => void }[] = []
    const read = vi.fn(() => new Promise<number>((resolve, reject) => answers.push({ resolve, reject })))
    render(<Probe hook={() => useBridgeRead(onChange, read, isUsage)} />)
    expect(shown()).toBe('null')
    emit({ kind: 'sessions' })
    expect(read).toHaveBeenCalledTimes(1)
    emit({ kind: 'usage' })
    expect(read).toHaveBeenCalledTimes(2)
    // The newer read answers first; the older one, answering late, is dropped.
    answers[1]!.resolve(2)
    await flush()
    answers[0]!.resolve(1)
    await flush()
    expect(shown()).toBe('2')
    emit({ kind: 'usage' })
    answers[2]!.reject(new Error('gone'))
    await flush()
    expect(shown()).toBe('2')
  })

  it('a read that answers the same as what shows keeps what shows, so nothing reading it changes', async () => {
    const { onChange, emit } = channel()
    const seen: unknown[] = []
    const read = vi.fn(async () => ({ a: 1 }))
    const same = (x: { a: number }, y: { a: number }) => x.a === y.a
    render(<Probe hook={() => useBridgeRead(onChange, read, isUsage, { same })} seen={seen} />)
    await flush()
    const first = seen.at(-1)
    expect(first).toEqual({ a: 1 })
    emit({ kind: 'usage' })
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    expect(seen.at(-1)).toBe(first)
  })

  it('reads on its interval while the window shows, pauses while hidden, and reads once on showing again', async () => {
    vi.useFakeTimers()
    const { onChange } = channel()
    const read = vi.fn(async () => 1)
    render(<Probe hook={() => useBridgeRead(onChange, read, isUsage, { intervalMs: 60_000 })} />)
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(read).toHaveBeenCalledTimes(2)
    act(() => setHidden(true))
    await act(async () => vi.advanceTimersByTime(5 * 60_000))
    expect(read).toHaveBeenCalledTimes(2)
    act(() => setHidden(false))
    expect(read).toHaveBeenCalledTimes(3)
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(read).toHaveBeenCalledTimes(4)
  })
})

describe('WeekHoursProvider', () => {
  const HOURS: WeekHours = { asOf: new Date(2026, 11, 12, 12).getTime(), timeZone: defaultSchedule().timeZone, agentMs: 1, previousAgentMs: 0 }

  it('keeps weekly hours independent of usage, old capacity overrides and shifts', async () => {
    const { onChange, emit } = channel()
    const get = vi.fn(async () => HOURS)
    const settings = { get: vi.fn(async () => JSON.stringify(defaultSchedule())), set: vi.fn() }
    render(
      <WeekHoursProvider bridge={{ hours: { get }, settings, onChange }}>
        <Probe hook={useWeekHours} />
      </WeekHoursProvider>,
    )
    await flush()
    expect(JSON.parse(shown()!)).toEqual({ agentMs: 1, previousAgentMs: 0, humanMs: 40 * 3_600_000, previousHumanMs: 40 * 3_600_000 })
    expect(get).toHaveBeenCalledTimes(1)
    emit({ kind: 'sessions' })
    emit({ kind: 'settings', key: 'ui.layout' })
    expect(get).toHaveBeenCalledTimes(1)
    emit({ kind: 'usage' })
    expect(settings.get).toHaveBeenCalledTimes(1)
    emit({ kind: 'settings', key: SCHEDULE_KEY })
    expect(settings.get).toHaveBeenCalledTimes(2)
    act(() => setHidden(true))
    emit({ kind: 'settings', key: SCHEDULE_KEY })
    emit({ kind: 'settings', key: SCHEDULE_KEY })
    expect(settings.get).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(1)
    emit({ kind: 'settings', key: 'hours.capacity.0' })
    expect(get).toHaveBeenCalledTimes(1)
    act(() => setHidden(false))
    await flush()
    expect(settings.get).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('clears stale ratios on schedule read failures and retries once on return', async () => {
    const { onChange, emit } = channel()
    const get = vi.fn(async () => HOURS)
    const settings = { get: vi.fn(async () => JSON.stringify(defaultSchedule())), set: vi.fn() }
    settings.get.mockRejectedValueOnce(new Error('unavailable'))
    function useReading() {
      const week = useWeekHours()
      return week && week !== 'unset' && 'retry' in week ? 'unavailable' : week
    }
    render(
      <WeekHoursProvider bridge={{ hours: { get }, settings, onChange }}>
        <Probe hook={useReading} />
      </WeekHoursProvider>,
    )
    await flush()
    const showAgain = async () => {
      act(() => setHidden(true))
      act(() => setHidden(false))
      await flush()
    }
    expect(shown()).toBe('"unavailable"')
    await showAgain()
    expect(JSON.parse(shown()!)).toHaveProperty('humanMs', 40 * 3_600_000)
    settings.get.mockRejectedValueOnce(new Error('unavailable'))
    emit({ kind: 'settings', key: SCHEDULE_KEY })
    await flush()
    expect(shown()).toBe('"unavailable"')
    expect(get).toHaveBeenCalledTimes(2)
    await showAgain()
    expect(JSON.parse(shown()!)).toHaveProperty('humanMs', 40 * 3_600_000)
    await showAgain()
    expect(settings.get).toHaveBeenCalledTimes(4)
  })

  it('keeps the reporting week independent of provider preferences', async () => {
    const { onChange, emit } = channel()
    const get = vi.fn(async () => HOURS)
    const settings = { get: vi.fn(async () => JSON.stringify(defaultSchedule())), set: vi.fn() }
    render(
      <WeekHoursProvider bridge={{ hours: { get }, settings, onChange }}>
        <Probe hook={useWeekHours} />
      </WeekHoursProvider>,
    )
    await flush()
    emit({ kind: 'settings', key: AGENT_PREFERRED_KEY })
    emit({ kind: 'settings', key: HIDDEN_KEY })
    expect(get).toHaveBeenCalledTimes(1)
  })
})
