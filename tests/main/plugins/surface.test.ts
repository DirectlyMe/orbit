// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { PluginInstaller } from '../../../src/main/plugins/install'
import { conversationReturn, registerPluginSurfaces, RETURN_LIFETIME_MS } from '../../../src/main/plugins/surface'
import * as cacheModule from '../../../src/main/plugins/viewCache'

vi.mock('electron', () => ({ BrowserWindow: {}, ipcMain: { handle: vi.fn() }, session: {}, WebContentsView: class {} }))

describe('the trusted return to a conversation', () => {
  it('maps an opaque token to the selected session exactly once', () => {
    const session = { type: 'run', id: 'selected-fixture' } as const
    const exists = vi.fn(() => true)
    const back = conversationReturn(session, exists)
    expect(back.token).not.toContain(session.id)
    expect(back.take()).toEqual(session)
    expect(back.take()).toBeNull()
    expect(exists).toHaveBeenCalledExactlyOnceWith(session)
  })

  it('expires after five minutes and cannot be redeemed if the session disappears', () => {
    const session = { type: 'outside', id: 'removed-fixture' } as const
    let now = 10
    const expired = conversationReturn(session, () => true, () => now)
    now += RETURN_LIFETIME_MS
    expect(expired.take()).toBeNull()
    const removed = conversationReturn(session, () => false)
    expect(removed.take()).toBeNull()
    expect(removed.take()).toBeNull()
  })
})

it('clears only the affected source through the installation invalidation hook', () => {
  const cache = cacheModule.createViewCache()
  const factory = vi.spyOn(cacheModule, 'createViewCache').mockReturnValueOnce(cache)
  try {
    const invalidate = registerPluginSurfaces({} as PluginInstaller, () => false)
    const scope: cacheModule.ViewCacheScope = {
      provider: 'codex', approvalRevision: 'approval', connectionRevision: 'route',
      workspaceId: 'workspace', userId: 'user', workspaceSlug: 'harbor',
    }
    cache.write('1:2:sample', scope, { key: 'catalog', value: 'one' })
    cache.write('1:2:sibling', scope, { key: 'catalog', value: 'two' })
    invalidate('1:2:sample')
    expect(cache.connect('1:2:sample', scope, true)).toEqual({})
    expect(cache.connect('1:2:sibling', scope, true)).toEqual({ catalog: 'two' })
  } finally { factory.mockRestore() }
})
