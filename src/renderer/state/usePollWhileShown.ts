import { useCallback, useEffect, useMemo } from 'react'
import { CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_RETRY_MS } from '../../shared/claudeProjects'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

/**
 * Runs `read` while the view can be seen (not covered by Settings, the window not hidden): at once, then
 * CLAUDE_PROJECTS_POLL_MS after each read settles, or CLAUDE_PROJECTS_RETRY_MS after one that rejected. Measured from
 * when a read settles, so a read that hangs until it times out is not followed straight away by another; and seen
 * again, a view reads only when a read is due, so hiding and showing it sends nothing extra. The poll waits for a read
 * under way. Returns a read now (a Try again): it starts at once, even while one is under way, and only the last one
 * started sets when the next is due. `read` should be stable: a new one starts over.
 */
export function usePollWhileShown(read: () => Promise<void>): () => Promise<void> {
  // A new read starts over: nothing of the last one's timing or answer carries to it.
  const state = useMemo(() => ({ settledAt: -Infinity, failed: false, pending: null as Promise<void> | null }), [read])
  const readNow = useCallback((): Promise<void> => {
    const mine: Promise<void> = read().then(
      () => void (state.pending === mine && (state.failed = false)),
      () => void (state.pending === mine && (state.failed = true)),
    ).finally(() => {
      if (state.pending !== mine) return
      state.settledAt = Date.now()
      state.pending = null
    })
    state.pending = mine
    return mine
  }, [read, state])

  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = () => {
      if (!live) return
      if (state.pending) return void state.pending.then(next)
      const due = state.settledAt + (state.failed ? CLAUDE_PROJECTS_RETRY_MS : CLAUDE_PROJECTS_POLL_MS) - Date.now()
      if (due > 0) timer = setTimeout(next, due)
      else void readNow().then(next)
    }
    next()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [readNow, shown, state])
  return readNow
}
