import { statSync } from 'node:fs'
import { errorMessage } from '../shared/errors'
import { isMissing } from './fsErrors'

export const WATCH_POLL_MS = 250

type Watch = { close(): void }
type Notify = () => void
type Report = (error: unknown) => void

/** A failed native watch is closed once. Ignore notifications queued by it after failure or disposal. */
export function watchOrFallback<Args extends unknown[]>(
  start: (change: (...args: Args) => void, fail: Report) => Watch,
  change: (...args: Args) => void,
  fallback: (change: (...args: Args) => void, error: unknown, wasWatching: boolean) => Watch | void,
): Watch {
  let native: Watch | undefined
  let recovery: Watch | void
  let closed = false
  let failed = false
  const fail: Report = error => {
    if (closed || failed) return
    failed = true
    const wasWatching = native !== undefined
    native?.close()
    native = undefined
    recovery = fallback((...args) => { if (!closed) change(...args) }, error, wasWatching)
  }
  try {
    native = start((...args) => { if (!closed && !failed) change(...args) }, fail)
    // An implementation may report an error before returning its handle.
    if (failed) {
      native.close()
      native = undefined
    }
  } catch (error) {
    fail(error)
  }
  return { close() {
    if (closed) return
    closed = true
    native?.close()
    recovery?.close()
  } }
}

/** Wait between completed reads. A slow read never accumulates ticks or keeps the process alive. */
export function poll(read: () => void | Promise<void>, report: Report, interval = WATCH_POLL_MS): Watch {
  let closed = false
  let lastError: string | undefined
  const tick = async () => {
    try {
      await read()
      lastError = undefined
    } catch (error) {
      const message = errorMessage(error)
      if (!closed && message !== lastError) report(error)
      lastError = message
    } finally {
      if (!closed) arm()
    }
  }
  const arm = () => { timer = setTimeout(tick, interval); timer.unref() }
  let timer: NodeJS.Timeout
  arm()
  return { close() { closed = true; clearTimeout(timer) } }
}

/** Only for explicitly named files or a small, shallow directory. Never read contents or descend. */
export function pollFiles(paths: () => string[], change: Notify, report: Report): Watch {
  const snapshot = () => JSON.stringify(paths().sort().map(path => {
    try {
      const stat = statSync(path)
      return [path, stat.dev, stat.ino, stat.size, stat.mtimeMs]
    } catch (error) {
      if (isMissing(error)) return [path]
      throw error
    }
  }))
  let previous: string | undefined
  try {
    previous = snapshot()
  } catch (error) {
    report(error)
  }
  return poll(() => {
    const next = snapshot()
    if (next === previous) return
    previous = next
    change()
  }, report)
}
