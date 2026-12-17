import { useCallback, useEffect, useRef } from 'react'
import { CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_RETRY_MS } from '../../shared/claudeProjects'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

/**
 * Runs `read` while the view can be seen (not covered by Settings, the window not hidden): at once, then
 * CLAUDE_PROJECTS_POLL_MS after each read settles, or CLAUDE_PROJECTS_RETRY_MS after one that rejected. Measured from
 * when a read settles, so a read that hangs until it times out is not followed straight away by another; and seen
 * again, a view reads only when a read is due, so hiding and showing it sends nothing extra. One read runs at a time.
 * Returns a read now (a Try again), which moves the next one on. `read` should be stable: a new one starts over.
 */
export function usePollWhileShown(read: () => Promise<void>): () => Promise<void> {
  const settledAt = useRef(-Infinity)
  const failed = useRef(false)
  const pending = useRef<Promise<void> | null>(null)
  const readNow = useCallback((): Promise<void> => {
    pending.current ??= read().then(
      () => void (failed.current = false),
      () => void (failed.current = true),
    ).finally(() => {
      settledAt.current = Date.now()
      pending.current = null
    })
    return pending.current
  }, [read])

  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = () => {
      if (!live) return
      if (pending.current) return void pending.current.then(next)
      const due = settledAt.current + (failed.current ? CLAUDE_PROJECTS_RETRY_MS : CLAUDE_PROJECTS_POLL_MS) - Date.now()
      if (due > 0) timer = setTimeout(next, due)
      else void readNow().then(next)
    }
    next()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [readNow, shown])
  return readNow
}
