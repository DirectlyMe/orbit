import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { ChangeEvent, OrbitBridge } from '../../shared/types'

/** Keep the newest read. A broadcast can overtake a click, so the winning result also settles
 * the toolbar, even if the original request is still pending. */
export function latestRead<T, A = void>(read: (arg?: A) => Promise<T>, accept: (next: T) => void, failed?: (err: unknown) => void) {
  let latest = 0
  let manual: { resolve(value?: T): void; reject(err: unknown): void } | undefined
  const reread = async (arg?: A) => {
    const seq = ++latest
    try {
      const next = await read(arg)
      if (seq !== latest) return
      accept(next)
      manual?.resolve(next)
    } catch (err) {
      if (seq !== latest) return
      if (failed) {
        failed(err)
        manual?.resolve()
      } else manual?.reject(err)
    }
    manual = undefined
  }
  // Verification must see the same winning response as the UI, even if a broadcast overtakes the request.
  const readBack = () => new Promise<T | undefined>((resolve, reject) => {
    manual?.resolve()
    manual = { resolve, reject }
    void reread()
  })
  return {
    reread,
    readBack,
    refresh: async () => { await readBack() },
    dispose() {
      latest++
      manual?.resolve()
      manual = undefined
    },
  }
}

/**
 * A value main holds, read at once and again on every change event `rereads` picks out, and every `intervalMs` when
 * given (paused while the window is hidden, with one read as it shows again). Null until the first read answers. Only
 * the newest read lands, so a slow read never replaces a newer one; a read that fails keeps what showed, and a read that
 * answers what shows already (`same`) changes nothing. `read` and `rereads` should be stable: each new one reads again.
 */
export function useBridgeRead<T>(
  onChange: OrbitBridge['onChange'],
  read: () => Promise<T>,
  rereads: (e: ChangeEvent) => boolean,
  { intervalMs, same, refreshRef, readBackRef, retryFallback }: {
    /** Replace stale data on failure and retry when the window next shows. */
    retryFallback?: T
    intervalMs?: number
    same?: (a: T, b: T) => boolean
    refreshRef?: Ref<() => Promise<void>>
    /** Returns undefined on disposal, supersession by another manual read or a fallback. */
    readBackRef?: Ref<() => Promise<T | undefined>>
  } = {},
): T | null {
  const [value, setValue] = useState<T | null>(null)
  const manualRead = useRef<() => Promise<T | undefined>>()
  useImperativeHandle(readBackRef, () => async () => manualRead.current?.(), [])
  useImperativeHandle(refreshRef, () => async () => { await manualRead.current?.() }, [])
  useEffect(() => {
    let dirty = false
    const failed = retryFallback === undefined ? undefined : () => {
      dirty = true
      setValue(() => retryFallback)
    }
    const { reread, readBack, dispose } = latestRead(() => read(), (next) => {
      setValue((prev) => (prev !== null && same?.(prev, next) ? prev : next))
    }, failed)
    manualRead.current = readBack
    // Subscribed first, so a change while the first read is on its way is read too.
    const off = onChange((e) => {
      if (!rereads(e)) return
      dirty = document.hidden
      if (!dirty) void reread()
    })
    let timer: ReturnType<typeof setInterval> | undefined
    const tick = () => {
      clearInterval(timer)
      timer = intervalMs === undefined || document.hidden ? undefined : setInterval(() => void reread(), intervalMs)
    }
    const onVisibility = () => {
      if (!document.hidden && (dirty || intervalMs !== undefined)) {
        dirty = false
        void reread()
      }
      tick()
    }
    document.addEventListener('visibilitychange', onVisibility)
    tick()
    void reread()
    return () => {
      dispose()
      manualRead.current = undefined
      off()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [onChange, read, rereads, intervalMs, same, retryFallback])
  return value
}
