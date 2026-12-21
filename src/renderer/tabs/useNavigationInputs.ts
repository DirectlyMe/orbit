import { useLayoutEffect, useRef } from 'react'

interface NavigationInputs {
  back: (() => void) | null
  forward: (() => void) | null
  blocked: boolean
  mouseEnabled: boolean
  trackpadEnabled: boolean
}

export function useNavigationInputs({ back, forward, blocked, mouseEnabled, trackpadEnabled }: NavigationInputs): void {
  const lastSwipe = useRef<{ direction: string; time: number } | null>(null)

  useLayoutEffect(() => {
    // macOS delivers side buttons through Chromium. Consume the whole sequence, including when
    // history is empty or a dialog owns input, so the browser can't navigate the document.
    function mouse(event: MouseEvent): void {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'mousedown' || blocked || !mouseEnabled) return
      const action = event.button === 3 ? back : forward
      action?.()
    }

    const events = ['mousedown', 'mouseup', 'auxclick'] as const
    for (const name of events) window.addEventListener(name, mouse, true)
    const unsubscribe = window.orbit?.onHistorySwipe?.((direction) => {
      // Ignore a burst of identical native notifications even across a history update.
      const time = performance.now()
      const previous = lastSwipe.current
      lastSwipe.current = { direction, time }
      if (blocked || !trackpadEnabled || (previous?.direction === direction && time - previous.time < 250)) return
      const action = direction === 'right' ? back : forward
      action?.()
    })
    return () => {
      for (const name of events) window.removeEventListener(name, mouse, true)
      unsubscribe?.()
    }
  }, [back, forward, blocked, mouseEnabled, trackpadEnabled])
}
