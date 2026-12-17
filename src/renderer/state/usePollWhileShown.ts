import { useEffect } from 'react'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

/**
 * Runs `poll` while the view can be seen (not covered by Settings, the window not hidden): at once when `untilDue()`
 * (the ms until the next read is due, from the last one and how it ended) has run out, else when it does, and after
 * each read settles, again when `untilDue()` next says. So a failed read retries as soon as its caller says, and hiding
 * and showing a view sends no extra reads. `poll` should be stable: a new one starts over.
 */
export function usePollWhileShown(poll: () => Promise<unknown>, untilDue: () => number): void {
  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // Reads when due, else waits until it is and checks again: a read made meanwhile (a Try again) moves it on.
    const next = () => {
      if (!live) return
      const due = untilDue()
      if (due > 0) timer = setTimeout(next, due)
      else void poll().finally(next)
    }
    next()
    return () => {
      live = false
      clearTimeout(timer)
    }
    // untilDue is read at each step, so a new one need not start over.
  }, [poll, shown])
}
