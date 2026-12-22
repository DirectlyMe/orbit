import { useLayoutEffect, useRef } from 'react'
import type { HistorySwipe } from '../../shared/navigate'

const SWIPE_REPEAT_MS = 250
// Chromium reports two-finger swipes as pixel scrolling, including the momentum tail.
const GESTURE_GAP_MS = 65
const SWIPE_DISTANCE = 100

function scrollsHorizontally(event: WheelEvent): boolean {
  return event.composedPath().some(node => node instanceof HTMLElement &&
    node.scrollWidth > node.clientWidth && /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowX))
}

export const navigationBlocker = 'dialog[open], [role="dialog"], [role="alertdialog"], [data-record-shortcut]'
export const navigationCovered = () => document.querySelector(navigationBlocker) !== null

const mouseEvents = ['mousedown', 'mouseup', 'auxclick'] as const

interface NavigationInputs {
  back: (() => void) | null
  forward: (() => void) | null
  blocked: boolean
  mouseEnabled: boolean
  trackpadEnabled: boolean
}

export function useNavigationInputs({ back, forward, blocked, mouseEnabled, trackpadEnabled }: NavigationInputs): void {
  const lastSwipe = useRef<{ direction: HistorySwipe; time: number; native: boolean } | null>(null)

  // Keep the gesture latched when navigating changes the available commands.
  const gesture = useRef({ last: -Infinity, started: 0, momentumEndedContact: false, x: 0, y: 0, done: false })

  useLayoutEffect(() => {
    const isBlocked = () => blocked || navigationCovered()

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
    function swipe(direction: HistorySwipe, native = true): void {
      const action = direction === 'right' ? back : forward
      if (!trackpadEnabled || !action || isBlocked()) return
      // Ignore a burst of identical native notifications even across a history update.
      const time = performance.now()
      const previous = lastSwipe.current
      const sameDirection = previous?.direction === direction
      if (native && sameDirection && time - previous.time < SWIPE_REPEAT_MS) return
      const g = gesture.current
      // Pair a native-first notification with its wheel burst. A fresh contact after
      // momentum can still begin immediately and take another step in the same direction.
      if (!native && sameDirection && previous.native && previous.time >= g.started) return
      lastSwipe.current = { direction, time, native }
      action()
    }

    function wheel(event: WheelEvent): void {
      const g = gesture.current
      // Electron exposes inertial scrolling separately. The next contact can start
      // immediately, even if the previous swipe was still coasting.
      const momentum = (event as WheelEvent & { momentum?: boolean }).momentum
      if (momentum) {
        g.last = -Infinity
        g.momentumEndedContact = true
        return
      }
      if (!event.deltaX && !event.deltaY) return
      const gap = momentum === undefined ? 180 : GESTURE_GAP_MS
      const first = event.timeStamp - g.last >= gap
      g.last = event.timeStamp
      if (first) {
        g.started = performance.now() - (g.momentumEndedContact ? 0 : GESTURE_GAP_MS)
        g.momentumEndedContact = false
        g.x = g.y = 0
        g.done = !trackpadEnabled || !event.deltaX || isBlocked() || scrollsHorizontally(event)
      }
      if (g.done) return
      if (event.defaultPrevented || event.deltaMode !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
          !trackpadEnabled || isBlocked() || g.x * event.deltaX < 0) {
        g.done = true
        return
      }
      g.x += event.deltaX
      g.y += Math.abs(event.deltaY)
      if (g.y * 2 > Math.abs(g.x)) g.done = true
      // A single wheel tick is not a swipe. Never turn momentum into a second visit.
      if (first || g.done || Math.abs(g.x) < SWIPE_DISTANCE) return
      g.done = true
      if (!scrollsHorizontally(event)) swipe(g.x < 0 ? 'right' : 'left', false)
    }

    const unsubscribe = window.orbit?.onHistorySwipe?.(swipe)
    window.addEventListener('wheel', wheel, { passive: true })
    return () => {
      window.removeEventListener('wheel', wheel)
      for (const name of mouseEvents) window.removeEventListener(name, mouse, true)
      unsubscribe?.()
    }
  }, [back, forward, blocked, mouseEnabled, trackpadEnabled])
}
