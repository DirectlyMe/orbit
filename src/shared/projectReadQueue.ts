import { isRecord } from './guards'

const FIRST_COOLDOWN_MS = 15_000
const MAX_COOLDOWN_MS = 120_000

interface Cooldown {
  delayMs: number
  retryAt: number
  message: string
  statusCode?: number
}

interface PendingRead {
  promise: Promise<unknown>
  start: () => Promise<void>
  reject: (error: Error) => void
}

function cooldownError({ message, statusCode }: Cooldown, retryAfterMs: number) {
  return Object.assign(new Error(message), {
    ...(statusCode !== undefined && { statusCode }),
    retryAfterMs,
  })
}

/** Shares pending reads by key. Use a consistent result type for each key. */
export function createProjectReadQueue(limit = 4) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Project read limit must be a positive integer')

  const pending = new Map<string, PendingRead>()
  const waiting = new Set<PendingRead>()
  const cooldowns = new Map<string, Cooldown>()
  let active = 0

  function drain() {
    for (const entry of waiting) {
      if (active >= limit) break
      waiting.delete(entry)
      active++
      void Promise.resolve().then(entry.start)
    }
  }

  function run<T>(key: string, read: () => Promise<T>): Promise<T> {
    const existing = pending.get(key)
    if (existing) return existing.promise as Promise<T>

    const previous = cooldowns.get(key)
    if (previous) {
      const remaining = previous.retryAt - Date.now()
      if (remaining > 0) return Promise.reject(cooldownError(previous, remaining))
    }

    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    const entry: PendingRead = {
      promise,
      reject,
      async start() {
        if (pending.get(key) !== entry) return
        try {
          const value = await read()
          if (pending.get(key) !== entry) return
          cooldowns.delete(key)
          resolve(value)
        } catch (error) {
          if (pending.get(key) !== entry) return
          const details = isRecord(error) ? error : undefined
          const message = typeof details?.message === 'string' ? details.message
            : typeof error === 'string' ? error : 'Project read failed'
          const statusCode = typeof details?.statusCode === 'number' ? details.statusCode : undefined
          const delayMs = previous ? Math.min(previous.delayMs * 2, MAX_COOLDOWN_MS) : FIRST_COOLDOWN_MS
          const retryAfter = details?.retryAfterMs
          const retryAfterMs = statusCode === 429 && typeof retryAfter === 'number' && Number.isFinite(retryAfter)
            ? Math.max(delayMs, retryAfter) : delayMs
          const cooldown = { delayMs, retryAt: Date.now() + retryAfterMs, message, statusCode }
          cooldowns.set(key, cooldown)
          reject(cooldownError(cooldown, retryAfterMs))
        } finally {
          if (pending.get(key) === entry) {
            pending.delete(key)
            active--
            drain()
          }
        }
      },
    }
    pending.set(key, entry)
    waiting.add(entry)
    drain()
    return promise
  }

  function reset(keepCooldowns = false) {
    const error = new Error('Project read queue reset')
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
    waiting.clear()
    if (!keepCooldowns) cooldowns.clear()
    // Reads already started can still settle, but their entries no longer own a slot.
    active = 0
  }

  return { run, reset }
}
