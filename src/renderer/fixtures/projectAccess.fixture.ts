/** Synthetic identity only. A fixture can delay access checks without handling any credentials. */
export interface FixtureProjectAccess {
  current(): { accountId: string; organizationId: string } | null
  check(signal: AbortSignal): Promise<'ready' | 401>
  renew(signal: AbortSignal): Promise<boolean>
}

export function projectAccess(source: FixtureProjectAccess | undefined, onLost: () => void) {
  const identity = () => {
    if (!source) return 'fixture'
    const current = source.current()
    return current?.accountId && current.organizationId ? JSON.stringify([current.accountId, current.organizationId]) : null
  }
  let owner = identity()
  let period = new AbortController()

  function reset() {
    period.abort()
    period = new AbortController()
    owner = identity()
  }

  function expire(signal: AbortSignal) {
    if (signal.aborted) return
    period.abort()
    onLost()
  }

  function valid(signal = period.signal) {
    if (signal.aborted) return false
    if (owner && owner === identity()) return true
    expire(signal)
    return false
  }

  /** Renewal happens before dispatch. A write is never repeated, even if its result is lost. */
  async function write<T>(dispatch: () => Promise<T>, refused: T): Promise<T> {
    const { signal } = period
    if (!valid(signal)) return refused
    if (source) {
      try {
        const status = await source.check(signal)
        if (!valid(signal)) return refused
        if (status === 401) {
          if (!await source.renew(signal)) expire(signal)
          if (!valid(signal)) return refused
        }
      } catch {
        expire(signal)
        return refused
      }
    }
    const result = await dispatch()
    return valid(signal) ? result : refused
  }

  return { reset, valid, write }
}
