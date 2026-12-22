import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectRows, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { msFromIso } from '../../shared/dates'
import type { ChangeEvent, OrbitBridge } from '../../shared/types'
import { useDrafts } from '../composer/drafts'
import { useDocumentVisible } from './attended'
import { useBridgeRead } from './useBridgeRead'

type ClaudeProjectsBridge = Pick<OrbitBridge, 'claudeProjects' | 'onChange'>

const changed = (e: ChangeEvent) => e.kind === 'claudeProjects' || (e.kind === 'settings' && e.key === CLAUDE_PROJECTS_ENABLED_KEY)

/** Two reads say the same: a poll that changed nothing keeps the last, so the board stays. */
const sameRead = (a: ClaudeProjectsStatus, b: ClaudeProjectsStatus): boolean => JSON.stringify(a) === JSON.stringify(b)

const unavailable: ClaudeProjectsStatus = { state: 'error', projects: [], threads: [], error: 'Could not load Projects.' }

/**
 * Claude Projects as the board's rows (claudeProjectRows) and where they stand. While `shown` (the board or a conversation
 * is in view) and the window can be seen, this window watches them, so main reads them again every minute; it stops when
 * either ends. markSeen(id, upTo) says a row's conversation showed in Orbit, read at `upTo`: its card reads as seen while
 * its activity is no newer, as opening it on claude.ai would have marked it (kept in this window only).
 */
export function useClaudeProjects(
  bridge: ClaudeProjectsBridge,
  shown: boolean,
) {
  const refreshRef = useRef<() => Promise<void>>(null)
  const readStatus = useCallback((): Promise<ClaudeProjectsStatus> => bridge.claudeProjects?.status() ?? Promise.resolve({ state: 'off' }), [bridge])
  const status = useBridgeRead(bridge.onChange, readStatus, changed, { same: sameRead, retryFallback: unavailable, refreshRef })
  const retry = useCallback(async () => {
    await bridge.claudeProjects?.refresh()
    await refreshRef.current?.()
  }, [bridge])
  const drafts = useDrafts()
  useEffect(() => {
    if (status?.state === 'off') drafts.clear()
  }, [status, drafts])
  const visible = useDocumentVisible()
  const watching = shown && visible
  useEffect(() => {
    const api = bridge.claudeProjects
    if (!watching || !api) return
    void api.watch().catch(() => {})
    return () => void api.unwatch().catch(() => {})
  }, [bridge, watching])
  const read = useMemo(() => (status ? claudeProjectRows(status) : []), [status])
  // Each row read in Orbit, and when (ms) its newest read was sent.
  const [seen, setSeen] = useState<ReadonlyMap<string, number>>(new Map())
  const markSeen = useCallback((id: string, upTo: string) => {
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
  return { status, rows, markSeen, retry, drafts }
}
