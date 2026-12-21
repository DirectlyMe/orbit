import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { Visit } from '../state/history'

export const BoardVisit = createContext<Visit | undefined>(undefined)

/** Only save UI choices, never the rows themselves. Removed rows are ignored on return. */
export function useExpansion(key: string, initial: boolean) {
  const visit = useContext(BoardVisit)
  const read = () => visit?.expansions?.get(key) ?? initial
  const [value, setValue] = useState(read)
  const [shown, setShown] = useState(visit)
  // A menu jump between two Home entries can reuse the same mounted card.
  if (shown !== visit) {
    setShown(visit)
    setValue(read())
  }
  useLayoutEffect(() => {
    if (!visit) return
    if (value === initial) visit.expansions?.delete(key)
    else (visit.expansions ??= new Map()).set(key, value)
  }, [visit, key, initial, value])
  return [value, setValue] as const
}
