import { useCallback, useEffect, useMemo, useState } from 'react'
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectRows, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { msFromIso } from '../../shared/dates'
import type { ChangeEvent, OrbitBridge, OutsideRow } from '../../shared/types'
import { useDocumentVisible } from './attended'
import { useBridgeRead } from './useBridgeRead'

type ClaudeProjectsBridge = Pick<OrbitBridge, 'claudeProjects' | 'onChange'>

const changed = (e: ChangeEvent) => e.kind === 'claudeProjects' || (e.kind === 'settings' && e.key === CLAUDE_PROJECTS_ENABLED_KEY)

/** Two reads say the same: a poll that changed nothing keeps the last, so the board stays. */
const sameRead = (a: ClaudeProjectsStatus, b: ClaudeProjectsStatus): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Where Claude Projects stand, kept current by their change events (and their setting's); null until first read. */
export function useClaudeProjectsStatus(bridge: ClaudeProjectsBridge): ClaudeProjectsStatus | null {
  const read = useCallback(() => bridge.claudeProjects.status(), [bridge])
  return useBridgeRead(bridge.onChange, read, changed, { same: sameRead })
}

/**
 * Claude Projects as the board's rows (claudeProjectRows) and where they stand. While `shown` (the board or a conversation
 * is in view) and the window can be seen, this window watches them, so main reads them again every minute; it stops when
 * either ends. markSeen(id, upTo) says a row's conversation showed in Orbit up to a time: its card reads as seen while its
 * activity is no newer, as opening it on claude.ai would have marked it (kept in this window only). A project's card
 * counts its threads' activity too, so its chat alone clears it only when nothing newer happened in a thread.
 */
export function useClaudeProjects(
  bridge: ClaudeProjectsBridge,
  shown: boolean,
): { status: ClaudeProjectsStatus | null; rows: OutsideRow[]; markSeen(id: string, upTo: string | null): void } {
  const status = useClaudeProjectsStatus(bridge)
  const visible = useDocumentVisible()
  const watching = shown && visible
  useEffect(() => {
    if (!watching) return
    void bridge.claudeProjects.watch().catch(() => {})
    return () => void bridge.claudeProjects.unwatch().catch(() => {})
  }, [bridge, watching])
  const read = useMemo(() => (status ? claudeProjectRows(status) : []), [status])
  // Each row read in Orbit, and the time (ms) of the newest message it showed.
  const [seen, setSeen] = useState<ReadonlyMap<string, number>>(new Map())
  const markSeen = useCallback((id: string, upTo: string | null) => {
    const ms = msFromIso(upTo)
    if (ms !== null) setSeen((s) => ((s.get(id) ?? -Infinity) >= ms ? s : new Map(s).set(id, ms)))
  }, [])
  const rows = useMemo(
    () =>
      read.map((r) => {
        const upTo = seen.get(r.id)
        const at = msFromIso(r.lastActivityAt)
        return r.seenAt === null && upTo !== undefined && at !== null && upTo >= at ? { ...r, seenAt: r.lastActivityAt } : r
      }),
    [read, seen],
  )
  return { status, rows, markSeen }
}
