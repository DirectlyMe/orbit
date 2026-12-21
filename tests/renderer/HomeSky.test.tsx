import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useHomeSky } from '../../src/renderer/board/HomeSky'
import * as scene from '../../src/renderer/board/sky/scene'
import { Covered } from '../../src/renderer/state/covered'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps one sky clock, suspends it under cover or hidden, and paints a still frame for reduced motion', () => {
  vi.useFakeTimers()
  const reduced = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => reduced)
  const pending = new Map<number, IdleRequestCallback>()
  let id = 0
  vi.stubGlobal('requestIdleCallback', (fn: IdleRequestCallback) => {
    pending.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelIdleCallback', (key: number) => pending.delete(key))
  const frame = () => {
    expect(pending.size).toBe(1)
    const callback = pending.get(id)!
    pending.clear()
    callback({ didTimeout: false, timeRemaining: () => 10 })
  }
  const draw = vi.fn<(time: number) => void>()
  const prepare = vi.spyOn(scene, 'prepareSky').mockImplementation(function* () {
    yield
    while (true) yield draw
  })
  function Shell({ home, enabled }: { home: boolean; enabled: boolean }) {
    const backdrop = useHomeSky(enabled)
    return home ? backdrop : null
  }
  const sky = (covered: boolean, home = true, enabled = true) => (
    <Covered.Provider value={covered}>
      <Shell home={home} enabled={enabled} />
    </Covered.Provider>
  )
  const { rerender, unmount } = render(sky(true))
  expect(prepare).not.toHaveBeenCalled()
  rerender(sky(false))
  frame()
  rerender(sky(false))
  act(() => vi.runOnlyPendingTimers())
  frame()
  expect(draw).toHaveBeenCalledTimes(2)
  rerender(sky(true))
  expect(vi.getTimerCount()).toBe(0)
  rerender(sky(false))
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  expect(pending.size).toBe(0)
  visibility.mockRestore()
  fireEvent(document, new Event('visibilitychange'))
  frame()
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(draw).toHaveBeenCalledTimes(3)
  reduced.matches = true
  reduced.dispatchEvent(new Event('change'))
  frame()
  expect(draw).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
  expect(pending.size).toBe(0)
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  frame()
  expect(draw).toHaveBeenCalledTimes(5)
  rerender(sky(false, false))
  expect(vi.getTimerCount()).toBe(0)
  rerender(sky(false))
  frame()
  expect(prepare).toHaveBeenCalledTimes(1)
  rerender(sky(false, true, false))
  expect(vi.getTimerCount()).toBe(0)
  rerender(sky(false))
  frame()
  expect(prepare).toHaveBeenCalledTimes(2)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(pending.size).toBe(0)
})

it('clears the visible layer once per frame and reuses the star field, surfaces and corona', () => {
  const brush = () => ({
    canvas: document.createElement('canvas'),
    clearRect: vi.fn(),
    arc: vi.fn(),
    putImageData: vi.fn(),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4) }),
    createRadialGradient: () => ({ addColorStop() {} }),
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    drawImage() {},
    ellipse() {},
    moveTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    fillRect() {},
  })
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
    },
  )
  const field = brush(),
    system = brush(),
    sprites = brush()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return (this === field.canvas ? field : this === system.canvas ? system : sprites) as unknown as CanvasRenderingContext2D
  })
  const art = scene.prepareSky(field.canvas, system.canvas, false)
  let step = art.next()
  while (!step.done && !step.value) step = art.next()
  if (!step.value) throw new Error('Missing sky painter')
  const draw = step.value
  draw(0)
  const stars = field.arc.mock.calls.length
  const surfaces = sprites.putImageData.mock.calls.length
  const clears = sprites.clearRect.mock.calls.length
  expect(stars).toBeGreaterThan(0)
  expect(surfaces).toBeGreaterThan(0)
  draw(0.2)
  expect(sprites.putImageData).toHaveBeenCalledTimes(surfaces)
  expect(sprites.clearRect).toHaveBeenCalledTimes(clears)
  draw(2)
  expect(sprites.putImageData.mock.calls.length).toBeGreaterThan(surfaces)
  expect(sprites.clearRect).toHaveBeenCalledTimes(clears + 1)
  expect(field.arc).toHaveBeenCalledTimes(stars)
  expect(system.clearRect).toHaveBeenCalledTimes(3)
})
