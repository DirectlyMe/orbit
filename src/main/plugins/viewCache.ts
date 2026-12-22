import { isRecord } from '../../shared/guards'
import type { Identity } from './cards'
import type { Provider } from './connections'

export const VIEW_CACHE_MAX_BYTES = 8 * 1024 * 1024
export const VIEW_CACHE_MAX_ENTRIES = 256
export const VIEW_CACHE_TTL_MS = 15 * 60_000

type Revision = { approvalRevision: string; connectionRevision: string | undefined }
export type ViewCacheScope = Revision & Identity & { connectionRevision: string; provider: Provider }
type Entry = { source: string; scope: ViewCacheScope; key: string; value: string; bytes: number; expires: number }

function sameRevision(a: Revision, b: Revision) {
  return a.approvalRevision === b.approvalRevision && a.connectionRevision === b.connectionRevision
}

function sameScope(a: ViewCacheScope, b: ViewCacheScope) {
  return sameRevision(a, b) && a.provider === b.provider && a.workspaceId === b.workspaceId &&
    a.userId === b.userId && a.workspaceSlug === b.workspaceSlug
}

/** One process-wide budget. Only verified Projects activations can supply scopes. */
export function createViewCache(now = Date.now) {
  const entries = new Map<string, Entry>()
  let bytes = 0

  function remove(id: string) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    bytes -= entry.bytes
  }

  function clear(source: string, revision?: Revision) {
    for (const [id, entry] of entries) {
      if (entry.source === source && (!revision || sameRevision(entry.scope, revision))) remove(id)
    }
  }

  function connect(source: string, scope: ViewCacheScope, tab: boolean): Record<string, string> | undefined {
    const snapshot = tab ? {} as Record<string, string> : undefined
    const time = now()
    for (const [id, entry] of entries) {
      if (entry.expires <= time || (entry.source === source && !sameScope(entry.scope, scope))) remove(id)
      else if (snapshot && entry.source === source) snapshot[entry.key] = entry.value
    }
    return snapshot
  }

  function write(source: string, scope: ViewCacheScope, input: unknown): boolean {
    if (!isRecord(input) || !Object.hasOwn(input, 'key') || !Object.hasOwn(input, 'value')) return false
    const { key, value } = input
    if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9:_-]{0,127}$/i.test(key) ||
        key === 'prototype' || Object.hasOwn(Object.prototype, key) ||
        (value !== null && typeof value !== 'string')) return false
    const id = source + '/' + key
    if (value === null) {
      remove(id)
      return true
    }
    if (value.length > VIEW_CACHE_MAX_BYTES) return false
    const size = Buffer.byteLength(key) + Buffer.byteLength(value)
    if (size > VIEW_CACHE_MAX_BYTES) return false
    const time = now()
    remove(id)
    entries.set(id, { source, scope, key, value, bytes: size, expires: time + VIEW_CACHE_TTL_MS })
    bytes += size
    for (const [oldest, entry] of entries) {
      if (bytes <= VIEW_CACHE_MAX_BYTES && entries.size <= VIEW_CACHE_MAX_ENTRIES && entry.expires > time) break
      remove(oldest)
    }
    return true
  }

  return { clear, connect, write }
}

export type ViewCache = ReturnType<typeof createViewCache>
