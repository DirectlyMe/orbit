import { useLayoutEffect, useMemo, useState } from 'react'
import { activityAt, rowTitle, type SessionFamily } from '../../shared/outside'
import { threadNeighbors, type OpenedOutput } from '../../shared/threadNavigation'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import { sessionView, viewKey, type View } from '../views'

type Direction = 'previous' | 'next'
export interface ThreadDestination {
  title: string
  focus: boolean
  open(keepFocus: boolean): void
}

interface Browse {
  destination: string
  start: string | null
  opened: OpenedOutput
  waiting: boolean
  focus: Direction | null
}

export function useThreadNavigation(
  view: View,
  current: string | null,
  families: SessionFamily[],
  layout: BoardLayout,
  now: number,
  open: (row: OutsideRow) => void,
) {
  const [browse, setBrowse] = useState<Browse | null>(null)
  const key = viewKey(view)
  const active = browse?.destination === key ? browse : null
  const start = active ? active.start : current
  const opened = active?.opened
  const neighbors = useMemo(() => view.kind === 'session' ? threadNeighbors(families, layout, now, current, start, opened) : null,
    [view.kind, families, layout, now, current, start, opened])
  const waiting = neighbors?.waiting.some((row) => row.cardKey === current) ?? false

  useLayoutEffect(() => {
    if (!active) {
      // A tab, deep link, or history visit starts with the current board order again.
      if (browse) setBrowse(null)
      return
    }
    if (active.waiting === waiting && !active.focus) return
    // Only leaving Needs you while on this thread moves the start of the queue. AutoFocus is spent at arrival.
    setBrowse({ ...active, waiting, start: active.waiting && !waiting ? current : active.start, focus: null })
  }, [browse, active, waiting, current])

  const target = (direction: Direction): ThreadDestination | undefined => {
    const row = neighbors?.[direction]
    if (!row) return undefined
    return {
      title: rowTitle(row),
      focus: active?.focus === direction,
      open(keepFocus) {
        const activity = activityAt(row)
        const seen = row.seenAt !== null && Date.parse(row.seenAt) >= Date.parse(activity)
        const output = seen ? opened ?? new Map() : new Map(opened).set(row.cardKey, activity)
        setBrowse({
          destination: viewKey(sessionView({ type: row.kind, id: row.id })),
          start,
          opened: output,
          waiting: neighbors.waiting.includes(row),
          focus: keepFocus ? direction : null,
        })
        open(row)
      },
    }
  }
  return { previous: target('previous'), next: target('next') }
}
