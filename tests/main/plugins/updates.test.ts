// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { openDb } from '../../../src/main/store/db'
import { GitHubPlugins } from '../../../src/main/plugins/github'
import { PluginUpdates } from '../../../src/main/plugins/updates'
import { officialPlugins } from '../../../src/shared/plugins/catalog'
import { pluginKey, type PluginReleaseInfo } from '../../../src/shared/plugins/install'
import { releaseFixture, sampleFiles, TAG_URL, zipFiles } from './releaseFixture'
import sample from '../../../examples/session-shortcut/manifest.json'

const plugin: PluginReleaseInfo = {
  source: { repositoryId: '31', ownerId: '73', pluginId: sample.id },
  manifest: sample as PluginReleaseInfo['manifest'], url: TAG_URL + 'v1.0.0',
  publisher: 'fixture-owner', repository: 'fixture-owner/session-shortcut',
}
const key = pluginKey(plugin.source)
const release = { version: '1.10.0', url: TAG_URL + sample.id + '-v1.10.0' }
const clean: (() => void)[] = []
afterEach(() => {
  for (const dispose of clean.splice(0).reverse()) dispose()
  vi.useRealTimers()
})

function setup(installed = [plugin]) {
  const db = openDb(':memory:')
  clean.push(() => db.close())
  const fixture = releaseFixture()
  const github = new GitHubPlugins(fixture.request)
  const asset = fixture.put(release.version, undefined, sample.id + '-v' + release.version)
  const candidate = { ...release, digest: asset.digest }
  const candidates = vi.spyOn(github, 'candidates').mockResolvedValue(new Map([[sample.id, [candidate]]]))
  let current = installed
  const installedRows = vi.fn(() => current)
  const hooks = {
    ready: async () => {}, installed: installedRows,
    replace: (rows: PluginReleaseInfo[]) => { current = rows },
    current: (id: string) => current.find(row => pluginKey(row.source) === id), visible: vi.fn(() => true),
    changed: vi.fn(), notice: vi.fn(),
  }
  function start() {
    const updates = new PluginUpdates(db, github, hooks)
    clean.push(() => updates.dispose())
    return updates
  }
  return { start, updates: start(), hooks, candidates, fixture, candidate, asset }
}

it('does no hidden work, shares repository reads and catches up once when visible', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const sibling = { ...plugin, source: { ...plugin.source, pluginId: 'sibling' } }
  const { updates, hooks, candidates } = setup([plugin, sibling])
  hooks.visible.mockReturnValue(false)
  updates.resume()
  expect(hooks.installed).not.toHaveBeenCalled()
  hooks.visible.mockReturnValue(true)
  updates.resume()
  updates.resume()
  await updates.check(false)
  expect(candidates).toHaveBeenCalledExactlyOnceWith('31', '73', [sample.id, 'sibling'], expect.anything(), undefined, expect.any(Function))
  expect(hooks.notice).toHaveBeenCalledExactlyOnceWith(key, sample.name, release.version)
  hooks.visible.mockReturnValue(false)
  await vi.advanceTimersByTimeAsync(6 * 60 * 60_000)
  expect(candidates).toHaveBeenCalledTimes(1)
  hooks.visible.mockReturnValue(true)
  updates.resume()
  updates.resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(candidates).toHaveBeenCalledTimes(2)
  expect(hooks.installed).toHaveBeenCalledTimes(3)
  expect(hooks.notice).toHaveBeenCalledTimes(1)
  expect(hooks.changed).toHaveBeenCalledTimes(1)
})

it('only checks uninstalled official plugins on request and never notifies about them', async () => {
  const { updates, candidates, hooks, candidate } = setup([])
  await updates.check(false)
  expect(candidates).not.toHaveBeenCalled()
  const entry = officialPlugins[0]
  candidates.mockResolvedValue(new Map([[entry.source.pluginId, [candidate]]]))
  expect((await updates.check()).releases[pluginKey(entry.source)]).toEqual(release)
  expect(hooks.notice).not.toHaveBeenCalled()
})

it('keeps the badge offline and across restarts, clearing notices after update or removal', async () => {
  const { start, updates, hooks, candidates } = setup()
  await updates.check(false)
  expect(candidates.mock.calls[0][4]).toBeUndefined()
  updates.dispose()
  const next = start()
  candidates.mockRejectedValueOnce(new Error('offline'))
  expect(await next.check(false)).toEqual({ releases: { [key]: release }, failed: [key] })
  expect(await next.check(false)).toEqual({ releases: { [key]: release }, failed: [] })
  expect(hooks.notice).toHaveBeenCalledTimes(1)
  hooks.replace([{ ...plugin, manifest: { ...plugin.manifest, version: release.version } }])
  next.installationChanged(key)
  expect(hooks.notice).toHaveBeenLastCalledWith(key, '', null)
  hooks.replace([])
  next.installationChanged(key)
  expect(next.catalog().releases).toEqual({})
})

it('does not announce an installation removed during a check', async () => {
  const { updates, candidates, hooks, candidate } = setup()
  candidates.mockImplementation(async () => {
    hooks.replace([])
    return new Map([[sample.id, [candidate]]])
  })
  await updates.check(false)
  expect(hooks.notice).not.toHaveBeenCalled()
  expect(updates.catalog().releases).toEqual({})
})

it('checks the manifest for newer plain tags once per digest and ignores another plugin', async () => {
  const { updates, candidates, hooks, fixture } = setup()
  const invalid = fixture.put('3.0.0', Buffer.from('bad zip'))
  const other = fixture.put('2.0.0', zipFiles(sampleFiles('2.0.0', { id: 'elsewhere' })))
  const match = fixture.put('1.2.0')
  candidates.mockImplementation(async (_repo, _owner, _ids, _signal, _private, plain) => {
    plain?.({ version: '3.0.0', url: TAG_URL + 'v3.0.0', digest: invalid.digest })
    plain?.({ version: '2.0.0', url: TAG_URL + 'v2.0.0', digest: other.digest })
    plain?.({ version: '1.2.0', url: TAG_URL + 'v1.2.0', digest: match.digest })
    return new Map()
  })
  await updates.check(false)
  await updates.check(false)
  expect(hooks.notice).toHaveBeenCalledExactlyOnceWith(key, sample.name, '1.2.0')
  expect(fixture.calls.filter(url => url.includes('/assets/'))).toHaveLength(3)
})

it('uses authenticated checks for private installs and remembers an explicit choice for older installs', async () => {
  const { updates, start, candidates, hooks } = setup()
  candidates.mockResolvedValue(new Map())
  await updates.check(true, key)
  expect(candidates.mock.calls[0][4]).toBe(true)
  const next = start()
  await next.check(false)
  expect(candidates.mock.calls[1][4]).toBe(true)
  hooks.replace([])
  next.installationChanged(key)
  hooks.replace([{ ...plugin, privateRelease: true }])
  await next.check(false)
  expect(candidates.mock.calls[2][4]).toBe(true)
})

it('withdraws superseded alerts and rejects a scoped tag with another manifest', async () => {
  const { updates, candidates, hooks, fixture } = setup()
  await updates.check(false)
  const version = '1.5.0'
  const tag = sample.id + '-v' + version
  const previous = fixture.put(version, undefined, tag)
  candidates.mockResolvedValue(new Map([[sample.id, [{ version, url: TAG_URL + tag, digest: previous.digest }]]]))
  await updates.check(false)
  expect(hooks.notice.mock.calls.slice(-2)).toEqual([[key, '', null], [key, sample.name, version]])
  const invalid = fixture.put(version, zipFiles(sampleFiles(version, { id: 'another' })), tag)
  candidates.mockResolvedValue(new Map([[sample.id, [{ version, url: TAG_URL + tag, digest: invalid.digest }]]]))
  expect((await updates.check(false)).releases).toEqual({})
  expect(hooks.notice).toHaveBeenLastCalledWith(key, sample.name, null)
})

it('finds a lower usable scoped release despite a malformed higher ZIP and a plain digest failure', async () => {
  const { updates, candidates, fixture, candidate, hooks } = setup()
  const tag = sample.id + '-v2.0.0'
  const invalid = fixture.put('2.0.0', Buffer.from('not a ZIP'), tag)
  const tampered = fixture.put('3.0.0')
  tampered.bytes[0] ^= 1
  candidates.mockImplementation(async (_repo, _owner, _ids, _signal, _private, plain) => {
    plain?.({ version: '3.0.0', url: TAG_URL + 'v3.0.0', digest: tampered.digest })
    return new Map([[sample.id, [{ version: '2.0.0', url: TAG_URL + tag, digest: invalid.digest }, candidate]]])
  })
  expect((await updates.check(false)).releases[key]).toEqual(release)
  expect(hooks.notice).toHaveBeenCalledExactlyOnceWith(key, sample.name, release.version)
})

it('does not downgrade a verified update or alert again after a transient download failure', async () => {
  const { updates, start, candidates, fixture, candidate, hooks, asset } = setup()
  await updates.check(false)
  updates.dispose()
  const next = start()
  const lower = fixture.put('1.5.0', undefined, sample.id + '-v1.5.0')
  candidates.mockResolvedValue(new Map([[sample.id, [
    candidate, { version: '1.5.0', url: TAG_URL + sample.id + '-v1.5.0', digest: lower.digest },
  ]]]))
  asset.bytes[0] ^= 1
  const unavailable = await next.check(false)
  expect(unavailable.releases[key]).toEqual(release)
  expect(unavailable.failed).toEqual([key])
  asset.bytes[0] ^= 1
  expect((await next.check(false)).failed).toEqual([])
  expect(hooks.notice).toHaveBeenCalledTimes(1)
})
