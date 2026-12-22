import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectRows, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { msFromIso } from '../../shared/dates'
import type { ChangeEvent, OrbitBridge } from '../../shared/types'
import { projectKey, retainOutgoing } from './projectOutgoing'
import { useDrafts } from '../composer/drafts'
import { useDocumentVisible } from './attended'
import { useBridgeRead } from './useBridgeRead'

type ClaudeProjectsBridge = Pick<OrbitBridge, 'claudeProjects' | 'onChange'>

const changed = (e: ChangeEvent) => e.kind === 'claudeProjects' || (e.kind === 'settings' && e.key === CLAUDE_PROJECTS_ENABLED_KEY)

/** Two reads say the same: a poll that changed nothing keeps the last, so the board stays. */
type Snapshot = { generation: number; status: ClaudeProjectsStatus }
const sameRead = (a: Snapshot, b: Snapshot) => a.generation === b.generation && JSON.stringify(a.status) === JSON.stringify(b.status)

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
  const readBackRef = useRef<() => Promise<Snapshot | undefined>>(null)
  const drafts = useDrafts()
  const [seen, setSeen] = useState<ReadonlyMap<string, number>>(new Map())
  // Disable and re-enable can arrive together, with no intervening render of the off state.
  const generation = useRef(0)
  const subscribe = useCallback<OrbitBridge['onChange']>((notify) => bridge.onChange((event) => {
    if (event.kind === 'claudeProjects' && event.accessEnded && bridge.claudeProjects) {
      generation.current++
      retainOutgoing(bridge.claudeProjects, new Set())
      drafts.clear()
      setSeen(new Map())
    }
    notify(event)
  }), [bridge, drafts])
  const readStatus = useCallback(async (): Promise<Snapshot> => {
    const current = generation.current
    const status = await bridge.claudeProjects?.status() ?? { state: 'off' as const }
    return { generation: current, status }
  }, [bridge])
  const fallback = useMemo(() => ({ generation: -1, status: unavailable }), [])
  const snapshot = useBridgeRead(subscribe, readStatus, changed, { same: sameRead, retryFallback: fallback, readBackRef })
  const status = snapshot === fallback || snapshot?.generation === generation.current ? snapshot.status : null
  const readBack = useCallback(async () => {
    const started = generation.current
    const latest = await readBackRef.current?.()
    return started === generation.current && latest?.generation === started ? latest.status : undefined
  }, [])
  const retry = useCallback(async (projectId?: string) => {
    await bridge.claudeProjects?.refresh(projectId)
    await readBackRef.current?.()
  }, [bridge])
  const visible = useDocumentVisible()
  const watching = shown && visible
  useEffect(() => {
    const api = bridge.claudeProjects
    if (!watching || !api) return
    void api.watch().catch(() => {})
    return () => void api.unwatch().catch(() => {})
  }, [bridge, watching])
  const read = useMemo(() => (status ? claudeProjectRows(status) : []), [status])
  useEffect(() => {
    const api = bridge.claudeProjects
    if (!api || !status || status.state === 'loading' || status.state === 'error') return
    const keys = new Set(read.flatMap(({ remote }) => remote ? [projectKey(remote.conversation)] : []))
    retainOutgoing(api, keys)
    for (const key of drafts.keys()) if (!keys.has(key)) drafts.delete(key)
    const ids = new Set(read.map((row) => row.id))
    setSeen((old) => old.size && [...old.keys()].some((id) => !ids.has(id))
      ? new Map([...old].filter(([id]) => ids.has(id)))
      : old)
  }, [bridge, drafts, read, status])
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
  return { status, rows, markSeen, retry, readBack, drafts, generation: generation.current }
}
