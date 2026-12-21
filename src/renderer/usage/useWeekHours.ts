import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { configuredSchedule, scheduledHours, SCHEDULE_KEY, type WeekHours, type WorkSchedule } from '../../shared/schedule'
import type { ChangeEvent, OrbitBridge } from '../../shared/types'
import { useBridgeRead } from '../state/useBridgeRead'

const REREAD_MS = 60_000
const scheduleChanged = (e: ChangeEvent) => e.kind === 'settings' && e.key === SCHEDULE_KEY
const noEvents = () => false

export type ScheduledHours = Omit<WeekHours, 'timeZone' | 'asOf'> & ReturnType<typeof scheduledHours>
type Schedule = WorkSchedule | 'unset' | 'unavailable'
const WeekHoursContext = createContext<ScheduledHours | 'unset' | { retry(): void } | null | undefined>(undefined)

/** Count both sides up to the same instant. A time zone edit can move the Monday boundary. */
export function WeekHoursProvider({ bridge, children }: { bridge: Pick<OrbitBridge, 'hours' | 'settings' | 'onChange'>; children: ReactNode }) {
  const read = useCallback(() => bridge.hours.get(), [bridge])
  const refreshHours = useRef<() => Promise<void>>(null)
  const hours = useBridgeRead(bridge.onChange, read, noEvents, { intervalMs: REREAD_MS, refreshRef: refreshHours })
  const readSchedule = useCallback(async (): Promise<Schedule> => configuredSchedule(await bridge.settings.get(SCHEDULE_KEY)) ?? 'unset', [bridge])
  const refreshSchedule = useRef<() => Promise<void>>(null)
  const schedule = useBridgeRead<Schedule>(bridge.onChange, readSchedule, scheduleChanged, {
    retryFallback: 'unavailable', refreshRef: refreshSchedule,
  })
  const zone = typeof schedule === 'object' ? schedule?.timeZone : undefined
  const measuredZone = hours?.timeZone
  useEffect(() => {
    if (zone && measuredZone && measuredZone !== zone && !document.hidden) void refreshHours.current?.().catch(() => {})
  }, [zone, measuredZone])

  const { agentMs, previousAgentMs, partial, previousPartial } = hours ?? {}
  const { humanMs, previousHumanMs } = hours && schedule && typeof schedule === 'object' && hours.timeZone === zone
    ? scheduledHours(schedule, hours.asOf) : {}
  // Outside working hours, a new timestamp alone need not render the corner.
  const value = useMemo(() => {
    if (schedule === 'unavailable') return { retry: () => void refreshSchedule.current?.() }
    if (schedule === 'unset') return 'unset'
    if (humanMs === undefined || previousHumanMs === undefined || agentMs === undefined || previousAgentMs === undefined) return null
    return { agentMs, previousAgentMs, partial, previousPartial, humanMs, previousHumanMs }
  }, [schedule, agentMs, previousAgentMs, partial, previousPartial, humanMs, previousHumanMs])
  return createElement(WeekHoursContext.Provider, { value }, children)
}

export function useWeekHours() {
  return useContext(WeekHoursContext)
}
