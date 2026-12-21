import { useLayoutEffect, useRef } from 'react'
import type { HistorySwipe } from '../../shared/navigate'

const SWIPE_REPEAT_MS = 250
const mouseEvents = ['mousedown', 'mouseup', 'auxclick'] as const

interface NavigationInputs {
  back: (() => void) | null
  forward: (() => void) | null
  blocked: boolean
  mouseEnabled: boolean
  trackpadEnabled: boolean
}

export function useNavigationInputs({ back, forward, blocked, mouseEnabled, trackpadEnabled }: NavigationInputs): void {
  const lastSwipe = useRef<{ direction: HistorySwipe; time: number } | null>(null)

  useLayoutEffect(() => {
    const isBlocked = () => blocked || document.querySelector('[role="dialog"], dialog[open]')

    // macOS delivers side buttons through Chromium. Consume the whole sequence, including when
    // history is empty or a dialog owns input, so the browser can't navigate the document.
    function mouse(event: MouseEvent): void {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'mousedown' || !mouseEnabled || isBlocked()) return
      const action = event.button === 3 ? back : forward
      action?.()
    }

    for (const name of mouseEvents) window.addEventListener(name, mouse, true)
    const unsubscribe = window.orbit?.onHistorySwipe?.((direction) => {
      const action = direction === 'right' ? back : forward
      if (!trackpadEnabled || !action || isBlocked()) return
      // Ignore a burst of identical native notifications even across a history update.
      const time = performance.now()
      const previous = lastSwipe.current
      if (previous?.direction === direction && time - previous.time < SWIPE_REPEAT_MS) return
      lastSwipe.current = { direction, time }
      action()
    })
    return () => {
      for (const name of mouseEvents) window.removeEventListener(name, mouse, true)
      unsubscribe?.()
    }
  }, [back, forward, blocked, mouseEnabled, trackpadEnabled])
}
