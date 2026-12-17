import { useEffect } from 'react'
import { CLAUDE_PROJECTS_POLL_MS } from '../../shared/claudeProjects'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

/**
 * Runs `poll` every CLAUDE_PROJECTS_POLL_MS while the view can be seen (not covered by Settings, the window not hidden).
 * Seen again, it polls at once only when `untilDue()` (the ms until the next poll is due, measured from the last one)
 * has run out, so hiding and showing a view sends no extra reads. `poll` should be stable: a new one starts over.
 */
export function usePollWhileShown(poll: () => void, untilDue: () => number): void {
  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    let timer: ReturnType<typeof setInterval> | undefined
    const start = () => {
      poll()
      timer = setInterval(poll, CLAUDE_PROJECTS_POLL_MS)
    }
    const due = untilDue()
    const wait = due > 0 ? setTimeout(start, due) : undefined
    if (due <= 0) start()
    return () => {
      clearTimeout(wait)
      clearInterval(timer)
    }
    // untilDue is read once per showing, so a new one need not start over.
  }, [poll, shown])
}
