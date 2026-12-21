import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNavigationInputs } from '../../src/renderer/tabs/useNavigationInputs'
import type { HistorySwipe } from '../../src/shared/navigate'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup() {
  const back = vi.fn()
  const forward = vi.fn()
  const props: Parameters<typeof useNavigationInputs>[0] = { back, forward, blocked: false, mouseEnabled: true, trackpadEnabled: true }
  const subscribers = new Set<(direction: HistorySwipe) => void>()
  vi.stubGlobal('orbit', {
    onHistorySwipe(cb: (direction: HistorySwipe) => void) {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
  })
  const swipe = (direction: HistorySwipe): void => subscribers.forEach((cb) => cb(direction))
  const hook = renderHook(useNavigationInputs, { initialProps: props })
  return { ...hook, props, back, forward, swipe }
}

function press(button: number): boolean[] {
  return ['mousedown', 'mouseup', 'auxclick'].map((type) =>
    document.body.dispatchEvent(new MouseEvent(type, { button, bubbles: true, cancelable: true })),
  )
}

it('takes one step per side press, leaves ordinary buttons alone and cleans up', () => {
  const { back, forward, unmount, swipe } = setup()
  for (const button of [0, 1, 2]) expect(press(button)).toEqual([true, true, true])
  expect(press(3)).toEqual([false, false, false])
  press(3)
  press(4)
  unmount()
  expect(press(4)).toEqual([true, true, true])
  swipe('right')
  expect(back).toHaveBeenCalledTimes(2)
  expect(forward).toHaveBeenCalledTimes(1)
})

it('guards empty history and dialogs, including a dialog closing on press', () => {
  const { props, back, forward, rerender, swipe } = setup()
  rerender({ ...props, back: null, forward: null })
  expect(press(3)).toEqual([false, false, false])
  press(4)
  swipe('left')
  rerender({ ...props, blocked: true })
  swipe('right')
  press(4)
  window.dispatchEvent(new MouseEvent('mousedown', { button: 3 }))
  rerender(props)
  window.dispatchEvent(new MouseEvent('mouseup', { button: 3 }))
  expect(back).not.toHaveBeenCalled()
  expect(forward).not.toHaveBeenCalled()
})

it('checks dialogs at event time and lets the first eligible swipe through immediately', () => {
  const { props, back, forward, rerender, swipe } = setup()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  document.body.append(dialog)
  try {
    press(3)
    swipe('left')
    expect(back).not.toHaveBeenCalled()
    expect(forward).not.toHaveBeenCalled()
  } finally {
    dialog.remove()
  }
  swipe('left')
  expect(forward).toHaveBeenCalledTimes(1)
  rerender({ ...props, trackpadEnabled: false })
  swipe('right')
  rerender(props)
  swipe('right')
  expect(back).toHaveBeenCalledTimes(1)
})

it('keeps the preferences independent and never converts wheel scrolling into steps', () => {
  const { props, back, forward, rerender, swipe } = setup()
  expect(window.dispatchEvent(new WheelEvent('wheel', { deltaX: 500, cancelable: true }))).toBe(true)
  rerender({ ...props, mouseEnabled: false })
  press(4)
  swipe('right')
  rerender({ ...props, trackpadEnabled: false })
  press(4)
  swipe('left')
  expect(back).toHaveBeenCalledTimes(1)
  expect(forward).toHaveBeenCalledTimes(1)
})

it('deduplicates swipes across renders while allowing reversals and later gestures', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(100)
  const { props, back, forward, swipe, rerender } = setup()
  swipe('right')
  const next = vi.fn()
  rerender({ ...props, back: next })
  swipe('right')
  expect(next).not.toHaveBeenCalled()
  now.mockReturnValue(500)
  swipe('right')
  swipe('left')
  expect(back).toHaveBeenCalledTimes(1)
  expect(next).toHaveBeenCalledTimes(1)
  expect(forward).toHaveBeenCalledTimes(1)
})
