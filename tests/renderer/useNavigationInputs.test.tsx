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

it.each(['dialog', 'alertdialog'])('checks %s at event time without consuming the next eligible swipe', role => {
  const { props, back, forward, rerender, swipe } = setup()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', role)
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

it('keeps the preferences independent and ignores isolated wheel ticks', () => {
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

function scroll(dx: number, dy = 0, target = document.body, init: WheelEventInit = {}) {
  target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: dx, deltaY: dy, ...init }))
}

it('takes a single step per horizontal gesture across renders and native notifications', () => {
  const { props, back, forward, rerender, swipe } = setup()
  scroll(-50, 2)
  expect(back).not.toHaveBeenCalled()
  scroll(-60)
  const nextBack = vi.fn()
  rerender({ ...props, back: nextBack })
  scroll(-140)
  scroll(-120)
  swipe('right')
  expect(back).toHaveBeenCalledTimes(1)
  expect(forward).not.toHaveBeenCalled()
  expect(nextBack).not.toHaveBeenCalled()
})

it('goes forward after the previous gesture settles', () => {
  const { back, forward } = setup()
  let time = 0
  vi.spyOn(Event.prototype, 'timeStamp', 'get').mockImplementation(() => time)
  scroll(-60)
  scroll(-60)
  time += 300
  scroll(50)
  scroll(70)
  expect(back).toHaveBeenCalledTimes(1)
  expect(forward).toHaveBeenCalledTimes(1)
})

it.each(['modifier', 'vertical', 'scroller', 'disabled', 'blocked', 'line', 'reversal'])('leaves %s gestures alone', kind => {
  const { props, back, forward, rerender } = setup()
  const target = document.createElement('div')
  document.body.append(target)
  if (kind === 'scroller') {
    target.style.overflowX = 'auto'
    Object.defineProperty(target, 'scrollWidth', { value: 400 })
  }
  rerender({ ...props, trackpadEnabled: kind !== 'disabled', blocked: kind === 'blocked' })
  scroll(kind === 'reversal' ? -60 : 60, kind === 'vertical' ? 90 : 0, target,
    { shiftKey: kind === 'modifier', deltaMode: kind === 'line' ? 1 : 0 })
  scroll(120, 0, target)
  scroll(120, 0, target)
  target.remove()
  expect(back).not.toHaveBeenCalled()
  expect(forward).not.toHaveBeenCalled()
})

it('accepts repeated and reversed swipes during momentum without any clicks or focus changes', () => {
  const { back, forward } = setup()
  let time = 0
  function tick(deltaX: number, momentum = false, delay = 12) {
    const event = new WheelEvent('wheel', { deltaX, bubbles: true })
    Object.defineProperties(event, { momentum: { value: momentum }, timeStamp: { value: time += delay } })
    document.body.dispatchEvent(event)
  }
  tick(-60)
  tick(-60)
  tick(-90, true)
  tick(-80, true)
  expect(back).toHaveBeenCalledTimes(1)
  tick(-60)
  tick(-60)
  expect(back).toHaveBeenCalledTimes(2)
  tick(60, false, 75)
  tick(60)
  expect(forward).toHaveBeenCalledTimes(1)
})

it.each([true, false])('does not step twice when the native notification arrives before the wheel threshold (before first tick: %s)', beforeFirstTick => {
  const { back, swipe } = setup()
  if (beforeFirstTick) swipe('right')
  scroll(-60)
  if (!beforeFirstTick) swipe('right')
  scroll(-60)
  expect(back).toHaveBeenCalledOnce()
})

it('leaves a burst alone when the wheel target becomes horizontally scrollable', () => {
  const { forward } = setup()
  const target = document.createElement('div')
  target.style.overflowX = 'auto'
  Object.defineProperty(target, 'scrollWidth', { value: 400 })
  document.body.append(target)
  try {
    scroll(60)
    scroll(60, 0, target)
    scroll(100)
    expect(forward).not.toHaveBeenCalled()
  } finally {
    target.remove()
  }
})
