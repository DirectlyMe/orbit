import { createContext, createElement, useCallback, useContext } from 'react'
import type { ReactNode } from 'react'
import { CAPACITY_PREFIX, type WeekHours } from '../../shared/schedule'
import type { ChangeEvent, OrbitBridge } from '../../shared/types'
import { useBridgeRead } from '../state/useBridgeRead'

/** How often the hours are read again with nothing else changing, so the week's time moves on. */
const REREAD_MS = 60_000

const changesHours = (e: ChangeEvent): boolean => e.kind === 'settings' && e.key.startsWith(CAPACITY_PREFIX)

/** Whether two reads say the same, so a minute's read that changed nothing re-renders nothing. */
const sameHours = (a: WeekHours, b: WeekHours): boolean =>
  a.weekStart === b.weekStart && a.agentMs === b.agentMs && a.humanMs === b.humanMs && a.ratio === b.ratio && a.previousRatio === b.previousRatio && a.partial === b.partial

/** Undefined outside a WeekHoursProvider; null inside one until its first read answers. */
const WeekHoursContext = createContext<WeekHours | null | undefined>(undefined)

/** Refresh every visible minute and after a capacity adjustment. */
export function WeekHoursProvider({ bridge, children }: { bridge: Pick<OrbitBridge, 'hours' | 'onChange'>; children: ReactNode }) {
  const read = useCallback(() => bridge.hours.get(), [bridge])
  const hours = useBridgeRead(bridge.onChange, read, changesHours, { intervalMs: REREAD_MS, same: sameHours })
  return createElement(WeekHoursContext.Provider, { value: hours }, children)
}

/** This week's hours from the nearest WeekHoursProvider: null before its first read answers, undefined outside one. */
export function useWeekHours(): WeekHours | null | undefined {
  return useContext(WeekHoursContext)
}
