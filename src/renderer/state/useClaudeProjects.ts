import { useCallback, useEffect, useMemo, useState } from 'react'
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectRows, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import type { ChangeEvent, OrbitBridge, OutsideRow } from '../../shared/types'
import { useBridgeRead } from './useBridgeRead'

type ClaudeProjectsBridge = Pick<OrbitBridge, 'claudeProjects' | 'onChange'>

const changed = (e: ChangeEvent) => e.kind === 'claudeProjects' || (e.kind === 'settings' && e.key === CLAUDE_PROJECTS_ENABLED_KEY)

/** Two reads say the same but for when they were read: a poll that changed nothing keeps the last, so the board stays. */
const sameRead = (a: ClaudeProjectsStatus, b: ClaudeProjectsStatus): boolean =>
  JSON.stringify({ ...a, readAt: 0 }) === JSON.stringify({ ...b, readAt: 0 })

/** Where Claude Projects stand, kept current by their change events (and their setting's); null until first read. */
export function useClaudeProjectsStatus(bridge: ClaudeProjectsBridge): ClaudeProjectsStatus | null {
  const read = useCallback(() => bridge.claudeProjects.status(), [bridge])
  return useBridgeRead(bridge.onChange, read, changed, { same: sameRead })
}

/** Whether the window can be seen (not minimized, hidden or on another Space), re-checked as that changes. */
function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

/**
 * Claude Projects as the board's rows (claudeProjectRows) and where they stand. While `shown` (the board is in view) and
 * the window can be seen, this window watches them, so main reads them again every minute; it stops when either ends.
 */
export function useClaudeProjects(bridge: ClaudeProjectsBridge, shown: boolean): { status: ClaudeProjectsStatus | null; rows: OutsideRow[] } {
  const status = useClaudeProjectsStatus(bridge)
  const visible = useDocumentVisible()
  const watching = shown && visible
  useEffect(() => {
    if (!watching) return
    void bridge.claudeProjects.watch().catch(() => {})
    return () => void bridge.claudeProjects.unwatch().catch(() => {})
  }, [bridge, watching])
  const rows = useMemo(() => (status ? claudeProjectRows(status) : []), [status])
  return { status, rows }
}
