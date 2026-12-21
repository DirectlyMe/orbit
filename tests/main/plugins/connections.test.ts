// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Identity } from '../../../src/main/plugins/cards'
import { discover, reopen, savedRoute, type Choice, type ProviderAccess } from '../../../src/main/plugins/connections'
import type { createConnector } from '../../../src/main/plugins/connector'
import { ReadDenied } from '../../../src/main/plugins/profiles'
import { openDb } from '../../../src/main/store/db'
import { deferred } from '../../deferred'
import { connector as profile } from './sampleConnector'

const source = '31:73:sample'
const codexAccount: Identity = { workspaceId: 'team-one', userId: 'user-one', workspaceSlug: 'one' }
const claudeAccount: Identity = { workspaceId: 'team-two', userId: 'user-two', workspaceSlug: 'two' }
const unavailable = () => new Error('unavailable')

function mockProvider(identity: Identity) {
  const connect = vi.fn(async () => identity)
  const verify = vi.fn(async () => {})
  const read = vi.fn(async (_input: unknown) => 'sample result')
  const starts: { close: ReturnType<typeof vi.fn> }[] = []
  const factory = vi.fn<typeof createConnector>((_binary, signal, _profile, check) => {
    const close = vi.fn()
    starts.push({ close })
    signal.addEventListener('abort', close, { once: true })
    function allowed() {
      signal.throwIfAborted()
      check?.()
    }
    const readCurrent = async (input: unknown) => { allowed(); return read(input) }
    return {
      connect: async () => { allowed(); return connect() },
      verify: async () => { allowed(); return verify() },
      read: readCurrent,
      contextReader: () => readCurrent,
    }
  })
  return { connect, verify, read, starts, factory }
}

function fixture() {
  const db = openDb(':memory:')
  const install = (key = source) => db.prepare('INSERT INTO plugin_installations VALUES (?, ?)').run(key, '{}')
  const uninstall = (key = source) => db.prepare('DELETE FROM plugin_installations WHERE plugin_id=?').run(key)
  install()
  const controller = new AbortController()
  const check = vi.fn(() => {})
  const codex = mockProvider(codexAccount)
  const claude = mockProvider(claudeAccount)
  const host = { db, connector: codex.factory, claude: claude.factory, rows: () => [], binary: vi.fn(async () => null) }
  const choose = vi.fn<ProviderAccess['choose']>(async () => undefined)
  const access = { choose, reload: vi.fn() }
  const stored = (key = source) => db.prepare('SELECT provider, account_hash, revision FROM plugin_connections WHERE source=?').get(key)
  const open = (changing = false, key = source, signal = controller.signal) =>
    discover(host, access, key, profile, signal, check, changing)
  const replay = (route = savedRoute(db, source)) => reopen(host, profile, controller.signal, check, route)
  return { db, install, uninstall, controller, check, codex, claude, choose, stored, open, replay }
}

let test: ReturnType<typeof fixture>
beforeEach(() => { test = fixture() })
afterEach(() => { test.controller.abort(); test.db.close() })

describe('connector selection', () => {
  it.each(['claude', 'codex'] as const)('selects the sole %s account and reopens it without probing the other provider', async provider => {
    const other = provider === 'claude' ? 'codex' : 'claude'
    test[other].connect.mockRejectedValueOnce(unavailable())
    const firstOpen = new AbortController()
    const selected = await test.open(false, source, firstOpen.signal)
    expect(selected?.provider).toBe(provider)
    expect(selected?.identity).toEqual(provider === 'claude' ? claudeAccount : codexAccount)
    expect(test.choose).not.toHaveBeenCalled()
    expect(test[other].starts[0]?.close).toHaveBeenCalledOnce()
    expect(test[provider].starts[0]?.close).not.toHaveBeenCalled()
    const saved = test.stored()
    expect(saved).toMatchObject({ provider, account_hash: expect.stringMatching(/^[a-f0-9]{64}$/), revision: expect.any(String) })
    firstOpen.abort()
    expect(test[provider].starts[0]?.close).toHaveBeenCalledOnce()

    const next = await test.open()
    expect(next?.provider).toBe(provider)
    expect(test[provider].factory).toHaveBeenCalledTimes(2)
    expect(test[other].factory).toHaveBeenCalledOnce()
    expect(test.choose).not.toHaveBeenCalled()
    expect(test.stored()).toEqual(saved)
    expect(() => next?.check()).not.toThrow()
    test.controller.abort()
    expect(test[provider].starts.every(start => start.close.mock.calls.length === 1)).toBe(true)
  })

  it('selects Codex without prompting for matching accounts even when Claude connects first', async () => {
    test.claude.connect.mockResolvedValue({ ...codexAccount })
    const codexReply = deferred<Identity>()
    test.codex.connect.mockReturnValueOnce(codexReply.promise)
    const opening = test.open()
    expect(test.claude.connect).toHaveBeenCalledOnce()
    expect(test.stored()).toBeUndefined()
    codexReply.resolve(codexAccount)
    expect(await opening).toMatchObject({ provider: 'codex', identity: codexAccount })
    expect(test.choose).not.toHaveBeenCalled()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.codex.starts[0]?.close).not.toHaveBeenCalled()
  })

  it('prompts for distinct accounts, discards both on cancellation, then persists the verified choice', async () => {
    const choices: Choice[] = [
      { provider: 'codex', identity: codexAccount }, { provider: 'claude', identity: claudeAccount },
    ]
    expect(await test.open()).toBeUndefined()
    expect(test.choose).toHaveBeenCalledExactlyOnceWith(choices)
    expect(test.stored()).toBeUndefined()
    expect(test.codex.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()

    test.choose.mockResolvedValueOnce(1)
    expect(await test.open()).toMatchObject(choices[1]!)
    expect(test.claude.verify).toHaveBeenCalledOnce()
    expect(test.codex.verify).not.toHaveBeenCalled()
    expect(test.stored()?.provider).toBe('claude')
    expect(test.codex.starts[1]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[1]?.close).not.toHaveBeenCalled()
  })

  it('requires consent when the saved account changes even if only that provider is available', async () => {
    test.choose.mockResolvedValueOnce(0)
    await test.open()
    const saved = test.stored()
    const differentUser = { ...codexAccount, userId: 'user-three' }
    test.codex.connect.mockResolvedValue(differentUser)
    test.claude.connect.mockRejectedValue(unavailable())
    expect(await test.open()).toBeUndefined()
    expect(test.choose).toHaveBeenLastCalledWith([{ provider: 'codex', identity: differentUser }])
    expect(test.stored()).toEqual(saved)
    test.choose.mockResolvedValueOnce(0)
    expect(await test.open()).toMatchObject({ provider: 'codex', identity: differentUser })
    expect(test.stored()?.revision).not.toEqual(saved?.revision)
  })

  it('prompts before falling back from an unavailable saved provider', async () => {
    test.choose.mockResolvedValueOnce(0)
    await test.open()
    const saved = test.stored()
    test.codex.connect.mockRejectedValue(unavailable())
    expect(await test.open()).toBeUndefined()
    expect(test.choose).toHaveBeenLastCalledWith([{ provider: 'claude', identity: claudeAccount }])
    expect(test.stored()).toEqual(saved)
    expect(test.claude.starts[1]?.close).toHaveBeenCalledOnce()

    test.choose.mockResolvedValueOnce(0)
    expect(await test.open()).toMatchObject({ provider: 'claude', identity: claudeAccount })
    expect(test.stored()).toMatchObject({ provider: 'claude' })
    expect(test.stored()?.revision).not.toEqual(saved?.revision)
  })

  it.each([new ReadDenied(), new Error('account lookup failed')])('keeps a saved route and starts no alternative when the selected provider returns $message', async error => {
    test.choose.mockResolvedValueOnce(0)
    await test.open()
    const saved = test.stored()
    test.choose.mockClear()
    test.claude.factory.mockClear()
    test.codex.connect.mockRejectedValueOnce(error)
    await expect(test.open()).rejects.toBe(error)
    expect(test.claude.factory).not.toHaveBeenCalled()
    expect(test.choose).not.toHaveBeenCalled()
    expect(test.stored()).toEqual(saved)
    expect(test.codex.starts[1]?.close).toHaveBeenCalledOnce()
  })

  it('stops a pending sibling immediately on refusal', async () => {
    const slow = deferred<Identity>()
    test.claude.connect.mockReturnValueOnce(slow.promise)
    test.codex.connect.mockRejectedValueOnce(new ReadDenied())
    await expect(test.open()).rejects.toBeInstanceOf(ReadDenied)
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
    slow.resolve(claudeAccount)
    expect(test.stored()).toBeUndefined()
  })

  it('rechecks the automatic winner before exposing records', async () => {
    test.claude.connect.mockRejectedValueOnce(unavailable())
    test.codex.verify.mockRejectedValueOnce(new ReadDenied())
    await expect(test.open()).rejects.toBeInstanceOf(ReadDenied)
    expect(test.stored()).toBeUndefined()
    expect(test.choose).not.toHaveBeenCalled()
  })

  it('fails discovery and discards a responsive provider when the other refuses the initial account probe', async () => {
    test.codex.connect.mockRejectedValueOnce(new ReadDenied())
    await expect(test.open()).rejects.toBeInstanceOf(ReadDenied)
    expect(test.choose).not.toHaveBeenCalled()
    expect(test.stored()).toBeUndefined()
    expect(test.codex.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
  })

  it.each(['invalid choice', 'verification denied'] as const)('commits no route after %s and closes both probes', async failure => {
    test.choose.mockResolvedValueOnce(failure === 'invalid choice' ? 3 : 1)
    test.claude.verify.mockRejectedValueOnce(new ReadDenied())
    await expect(test.open()).rejects.toBeInstanceOf(ReadDenied)
    expect(test.stored()).toBeUndefined()
    expect(test.codex.verify).not.toHaveBeenCalled()
    expect(test.codex.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
  })

  it('rejects a stale chooser result after a competing selection commits', async () => {
    const waiting = deferred()
    const choice = deferred<number>()
    test.choose.mockImplementationOnce(() => { waiting.resolve(); return choice.promise })
    const stale = test.open()
    await waiting.promise
    test.choose.mockResolvedValueOnce(1)
    expect(await test.open()).toMatchObject({ provider: 'claude' })
    const saved = test.stored()

    choice.resolve(0)
    await expect(stale).rejects.toBeInstanceOf(ReadDenied)
    expect(test.codex.verify).not.toHaveBeenCalled()
    expect(test.stored()).toEqual(saved)
    expect(test.codex.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
  })

  it('rechecks the route after asynchronous verification before committing a choice', async () => {
    const verifying = deferred()
    const verified = deferred()
    test.choose.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    test.codex.verify.mockImplementationOnce(() => { verifying.resolve(); return verified.promise })
    const stale = test.open()
    await verifying.promise
    expect(await test.open()).toMatchObject({ provider: 'claude' })
    const saved = test.stored()

    verified.resolve()
    await expect(stale).rejects.toBeInstanceOf(ReadDenied)
    expect(test.stored()).toEqual(saved)
    expect(test.codex.starts[0]?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts[0]?.close).toHaveBeenCalledOnce()
  })
})

describe('saved route replay', () => {
  it('requires an existing route and reopens only its provider with the live access check', async () => {
    expect(() => test.replay()).toThrow(ReadDenied)
    expect(test.codex.factory).not.toHaveBeenCalled()
    expect(test.claude.factory).not.toHaveBeenCalled()
    test.choose.mockResolvedValueOnce(1)
    await test.open()
    test.choose.mockClear()
    test.codex.factory.mockClear()
    test.claude.factory.mockClear()

    const replay = test.replay()
    await expect(replay.connect()).resolves.toEqual(claudeAccount)
    expect(test.claude.factory).toHaveBeenCalledOnce()
    expect(test.codex.factory).not.toHaveBeenCalled()
    expect(test.choose).not.toHaveBeenCalled()
    test.check.mockImplementationOnce(() => { throw new ReadDenied() })
    await expect(replay.read('sample request')).rejects.toBeInstanceOf(ReadDenied)
    expect(test.claude.read).not.toHaveBeenCalled()
  })

  it('keeps routes current on cancel or reselect and invalidates them after a confirmed change', async () => {
    test.choose.mockResolvedValueOnce(0)
    const original = await test.open()
    const route = savedRoute(test.db, source)
    const replay = test.replay(route)
    const saved = test.stored()
    expect(await test.open(true)).toBeUndefined()
    test.choose.mockResolvedValueOnce(0)
    expect(await test.open(true)).toBeUndefined()
    expect(test.stored()).toEqual(saved)
    expect(() => route.check()).not.toThrow()

    test.choose.mockResolvedValueOnce(1)
    const changed = await test.open(true)
    expect(changed?.provider).toBe('claude')
    expect(test.stored()?.provider).toBe('claude')
    expect(test.stored()?.revision).not.toBe(saved?.revision)
    expect(test.codex.starts.at(-1)?.close).toHaveBeenCalledOnce()
    expect(test.claude.starts.at(-1)?.close).toHaveBeenCalledOnce()
    expect(() => original?.check()).toThrow(ReadDenied)
    expect(() => route.check()).toThrow(ReadDenied)
    test.codex.factory.mockClear()
    expect(() => test.replay(route)).toThrow(ReadDenied)
    expect(test.codex.factory).not.toHaveBeenCalled()
    await expect(replay.read('stale request')).rejects.toBeInstanceOf(ReadDenied)
    expect(test.codex.read).not.toHaveBeenCalled()
    expect(savedRoute(test.db, source).provider).toBe('claude')
  })

  it('cascades route deletion on uninstall and rejects replay even after reinstalling the same source', async () => {
    const sibling = '31:73:sibling'
    test.install(sibling)
    test.choose.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(0)
    await test.open()
    await test.open(false, sibling)
    const oldRoute = savedRoute(test.db, source)
    const siblingRoute = savedRoute(test.db, sibling)
    const replay = test.replay(oldRoute)

    test.uninstall()
    expect(test.stored()).toBeUndefined()
    expect(() => savedRoute(test.db, source)).toThrow(ReadDenied)
    expect(() => oldRoute.check()).toThrow(ReadDenied)
    expect(() => siblingRoute.check()).not.toThrow()
    test.install()
    expect(await test.open()).toMatchObject({ provider: 'codex' })
    expect(() => test.replay(oldRoute)).toThrow(ReadDenied)
    await expect(replay.connect()).rejects.toBeInstanceOf(ReadDenied)
  })
})
