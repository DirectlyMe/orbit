import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { Visit } from '../state/history'

export const BoardVisit = createContext<Visit | undefined>(undefined)

export type SideFilter = 'all' | 'needs_you' | 'working' | 'recent'

/** Only save UI choices, never the rows themselves. Removed rows are ignored on return. */
function useBoardChoice<T>(field: 'expansions' | 'sideFilters', key: string, initial: T, choicesOf: (visit: Visit) => Map<string, T>) {
  const visit = useContext(BoardVisit)
  const read = () => (visit?.[field] ? choicesOf(visit).get(key) : undefined) ?? initial
  const [value, setValue] = useState(read)
  const [shown, setShown] = useState(visit)
  // A menu jump between two Home entries can reuse the same mounted card.
  if (shown !== visit) {
    setShown(visit)
    setValue(read())
  }
  useLayoutEffect(() => {
    if (!visit) return
    if (value === initial) {
      if (visit[field]) choicesOf(visit).delete(key)
    } else {
      choicesOf(visit).set(key, value)
    }
  }, [visit, field, key, initial, value, choicesOf])
  return [value, setValue] as const
}

const expansions = (visit: Visit) => visit.expansions ??= new Map<string, boolean>()
const sideFilters = (visit: Visit) => visit.sideFilters ??= new Map<string, SideFilter | null>()

export const useExpansion = (key: string, initial: boolean) => useBoardChoice('expansions', key, initial, expansions)
export const useSideFilter = (key: string) => useBoardChoice('sideFilters', key, null, sideFilters)
