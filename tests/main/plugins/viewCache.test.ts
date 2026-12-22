// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createViewCache, VIEW_CACHE_MAX_BYTES, VIEW_CACHE_MAX_ENTRIES, VIEW_CACHE_TTL_MS,
  type ViewCacheScope } from '../../../src/main/plugins/viewCache'

const source = '1:2:sample'
const sibling = '1:2:sibling'
const scope: ViewCacheScope = {
  provider: 'codex', approvalRevision: 'approval', connectionRevision: 'route',
  workspaceId: 'workspace', userId: 'user', workspaceSlug: 'harbor',
}

it('validates keys and accepts only opaque strings or null', () => {
  const cache = createViewCache()
  for (const key of ['', '__proto__', 'constructor', 'toString', 'prototype', '../../catalog', 'catalog\n', 'é', 'a'.repeat(129)]) {
    expect(cache.write(source, scope, { key, value: '' })).toBe(false)
  }
  for (const value of [undefined, false, 1, {}, []]) {
    expect(cache.write(source, scope, { key: 'catalog', value })).toBe(false)
  }
  expect(cache.write(source, scope, Object.create({ key: 'catalog', value: 'inherited' }))).toBe(false)
  const key = 'project:example-42'
  expect(cache.write(source, scope, { key, value: '' })).toBe(true)
  expect(cache.write(source, scope, { key, value: '{ arbitrary serialized data' })).toBe(true)
  expect(cache.connect(source, scope, true)).toEqual({ [key]: '{ arbitrary serialized data' })
  expect(cache.write(source, scope, { key, value: null })).toBe(true)
  expect(cache.write(source, scope, { key, value: null })).toBe(true)
  expect(cache.connect(source, scope, true)).toEqual({})
})

it('counts UTF-8 key and value bytes across installations and evicts the oldest write', () => {
  const cache = createViewCache()
  const value = 'é'.repeat(VIEW_CACHE_MAX_BYTES / 4)
  expect(cache.write(source, scope, { key: 'old', value })).toBe(true)
  expect(cache.write(sibling, scope, { key: 'new', value })).toBe(true)
  expect(cache.connect(source, scope, true)).toEqual({})
  expect(cache.connect(sibling, scope, true)).toEqual({ new: value })
  expect(cache.write(sibling, scope, { key: 'new', value: value + value })).toBe(false)
  expect(cache.connect(sibling, scope, true)?.new).toBe(value)
})

it('caps entries across installations and treats replacement as the newest write', () => {
  const cache = createViewCache()
  for (let i = 0; i < VIEW_CACHE_MAX_ENTRIES; i++) {
    expect(cache.write(source, scope, { key: 'entry:' + i, value: '' })).toBe(true)
  }
  expect(cache.write(source, scope, { key: 'entry:0', value: 'replacement' })).toBe(true)
  expect(cache.write(sibling, scope, { key: 'new', value: '' })).toBe(true)
  const snapshot = cache.connect(source, scope, true)!
  expect(Object.keys(snapshot)).toHaveLength(VIEW_CACHE_MAX_ENTRIES - 1)
  expect(snapshot['entry:0']).toBe('replacement')
  expect(snapshot).not.toHaveProperty('entry:1')
  expect(cache.connect(sibling, scope, true)).toEqual({ new: '' })
})

it('expires entries at 15 minutes without scheduling a timer or extending TTL on read', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(0)
    const cache = createViewCache()
    cache.write(source, scope, { key: 'catalog', value: 'fixture' })
    vi.setSystemTime(VIEW_CACHE_TTL_MS - 1)
    expect(cache.connect(source, scope, true)).toEqual({ catalog: 'fixture' })
    vi.setSystemTime(VIEW_CACHE_TTL_MS)
    expect(cache.connect(source, scope, true)).toEqual({})
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('allows the tab to reuse its scope after a Home open and clears only the affected revision or source', () => {
  const cache = createViewCache()
  const newRoute = { ...scope, provider: 'claude', connectionRevision: 'different route' } as const
  cache.write(source, scope, { key: 'catalog', value: 'one' })
  cache.write(sibling, scope, { key: 'catalog', value: 'two' })
  expect(cache.connect(source, scope, false)).toBeUndefined()
  expect(cache.connect(source, scope, true)).toEqual({ catalog: 'one' })
  expect(cache.connect(source, newRoute, false)).toBeUndefined()
  expect(cache.connect(source, newRoute, true)).toEqual({})
  cache.write(source, newRoute, { key: 'catalog', value: 'three' })
  cache.clear(source, scope)
  expect(cache.connect(source, newRoute, true)).toEqual({ catalog: 'three' })
  cache.clear(source)
  expect(cache.connect(source, newRoute, true)).toEqual({})
  expect(cache.connect(sibling, scope, true)).toEqual({ catalog: 'two' })
})
