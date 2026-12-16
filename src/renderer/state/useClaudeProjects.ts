import { useCallback, useEffect, useMemo, useState } from 'react'
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectRows, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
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
 * either ends. `viewing` is the row whose conversation is open in Orbit: what it has shown there reads as seen, as
 * opening it on claude.ai would have marked it, until something newer comes (kept in this window only).
 */
export function useClaudeProjects(bridge: ClaudeProjectsBridge, shown: boolean, viewing: string | null = null): { status: ClaudeProjectsStatus | null; rows: OutsideRow[] } {
  const status = useClaudeProjectsStatus(bridge)
  const visible = useDocumentVisible()
  const watching = shown && visible
  useEffect(() => {
    if (!watching) return
    void bridge.claudeProjects.watch().catch(() => {})
    return () => void bridge.claudeProjects.unwatch().catch(() => {})
  }, [bridge, watching])
  const read = useMemo(() => (status ? claudeProjectRows(status) : []), [status])
  // Each row read in Orbit, and the activity it had then.
  const [seen, setSeen] = useState<ReadonlyMap<string, string>>(new Map())
  const viewed = viewing ? read.find((r) => r.id === viewing) : undefined
  useEffect(() => {
    if (viewed && seen.get(viewed.id) !== viewed.lastActivityAt) setSeen((s) => new Map(s).set(viewed.id, viewed.lastActivityAt))
  }, [viewed, seen])
  const rows = useMemo(
    () => read.map((r) => (r.seenAt === null && seen.get(r.id) === r.lastActivityAt ? { ...r, seenAt: r.lastActivityAt } : r)),
    [read, seen],
  )
  return { status, rows }
}
