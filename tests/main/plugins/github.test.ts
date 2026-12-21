// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { GitHubPlugins, MAX_ARCHIVE_BYTES, type GitHubTransport } from '../../../src/main/plugins/github'
import { API_URL, releaseFixture, REPOSITORY, TAG_URL } from './releaseFixture'

const signal = () => new AbortController().signal

describe('GitHub plugin releases', () => {
  it('reads only the exact tag, checks stable identity, and verifies the streamed asset', async () => {
    const fixture = releaseFixture()
    const asset = fixture.put('1.0.0')
    const github = new GitHubPlugins(fixture.request)
    const release = await github.inspect(TAG_URL + 'v1.0.0', signal())
    expect(release).toMatchObject({ repositoryId: '31', ownerId: '73', tag: 'v1.0.0', digest: asset.digest })
    expect(await github.download(release, signal())).toEqual(asset.bytes)
    expect(fixture.calls).toEqual([API_URL, `${API_URL}/releases/tags/v1.0.0`, API_URL, `${API_URL}/releases/assets/100`])
  })

  it('fetches the exact plugin-specific tag for a shared repository', async () => {
    const fixture = releaseFixture()
    const tag = 'session-shortcut-v1.0.0'
    fixture.put('1.0.0', undefined, tag)
    const release = await new GitHubPlugins(fixture.request).inspect(TAG_URL + tag, signal())
    expect(release.tag).toBe(tag)
    expect(fixture.calls).toContain(API_URL + '/releases/tags/' + tag)
  })

  it.each([
    TAG_URL + 'plugin--v1.0.0',
    TAG_URL + 'Plugin-v1.0.0',
    TAG_URL + 'plugin-1.0.0',
    TAG_URL + 'plugin-v01.0.0',
    TAG_URL + 'plugin-v1.0.0-beta',
    TAG_URL + 'plugin-v1.0.0?x=y',
    TAG_URL + 'a'.repeat(65) + '-v1.0.0',
    'https://github.com/fixture-owner/session-shortcut',
    'https://github.com/fixture-owner/session-shortcut/releases/latest',
    TAG_URL + 'v1.0.0-beta',
    TAG_URL + 'v1.0.0?x=y',
    'https://example.test/fixture-owner/session-shortcut/releases/tag/v1.0.0',
  ])('rejects %s without a request', async (url) => {
    const fixture = releaseFixture()
    await expect(new GitHubPlugins(fixture.request).inspect(url, signal())).rejects.toThrow('exact GitHub release tag URL')
    expect(fixture.calls).toEqual([])
  })

  it('rejects unpublished releases, missing digests, oversized assets and rate limits', async () => {
    const fixture = releaseFixture()
    const asset = fixture.put('1.0.0')
    const github = new GitHubPlugins(fixture.request)
    const inspect = () => github.inspect(TAG_URL + 'v1.0.0', signal())
    fixture.state.draft = true
    await expect(inspect()).rejects.toThrow('published stable release')
    fixture.state.draft = false
    fixture.state.prerelease = true
    await expect(inspect()).rejects.toThrow('published stable release')
    fixture.state.prerelease = false
    const digest = asset.digest
    asset.digest = ''
    await expect(inspect()).rejects.toThrow('SHA-256 digest')
    asset.digest = digest
    fixture.state.reportedSize = MAX_ARCHIVE_BYTES + 1
    await expect(inspect()).rejects.toThrow('archive size')
    fixture.state.failure = 429
    await expect(inspect()).rejects.toThrow('rate limit')
  })

  it('checks redirect hosts before any follow-up request and accepts the release asset CDN', async () => {
    const fixture = releaseFixture()
    const asset = fixture.put('1.0.0')
    const github = new GitHubPlugins(fixture.request)
    const release = await github.inspect(TAG_URL + 'v1.0.0', signal())
    fixture.state.redirect = 'https://example.test/100'
    await expect(github.download(release, signal())).rejects.toThrow('unexpected plugin download redirect')
    expect(fixture.calls).not.toContain(fixture.state.redirect)
    fixture.state.redirect = 'https://release-assets.githubusercontent.com/assets/100'
    expect(await github.download(release, signal())).toEqual(asset.bytes)
  })

  it('rejects tampered bytes and streams exceeding the declared size', async () => {
    const fixture = releaseFixture()
    const asset = fixture.put('1.0.0')
    const github = new GitHubPlugins(fixture.request)
    const release = await github.inspect(TAG_URL + 'v1.0.0', signal())
    asset.bytes[0] ^= 1
    await expect(github.download(release, signal())).rejects.toThrow('SHA-256 verification')
    asset.bytes = Buffer.concat([asset.bytes, Buffer.of(0)])
    await expect(github.download(release, signal())).rejects.toThrow('size limit')
  })
})

const repositoryPath = '/repositories/31'
const releasePage = (page: number) => `${repositoryPath}/releases?per_page=30&page=${page}`
const repository = { id: 31, full_name: REPOSITORY, private: false, owner: { id: 73, login: 'fixture-owner' } }
const archive = { id: 100, name: 'orbit-plugin.zip', state: 'uploaded', size: 123, digest: `sha256:${'a'.repeat(64)}` }

function listedRelease(tag: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 99, tag_name: tag, html_url: TAG_URL + tag, published_at: '2026-12-16T00:00:00Z',
    draft: false, prerelease: false, assets: [archive], ...overrides,
  }
}

function discoveryFixture(pages: unknown[], identity: unknown = repository) {
  const responses = new Map<string, unknown>([[repositoryPath, identity]])
  pages.forEach((page, index) => responses.set(releasePage(index + 1), page))
  const request = vi.fn<GitHubTransport>(async (input, options) => {
    options?.signal?.throwIfAborted()
    const url = String(input)
    const path = url.slice('https://api.github.com'.length)
    if (url !== 'https://api.github.com' + path || !responses.has(path)) throw new Error(`Unexpected request: ${url}`)
    const response = responses.get(path)
    return response instanceof Response ? response : Response.json(response)
  })
  return { request, urls: () => request.mock.calls.map(([url]) => url), github: new GitHubPlugins(request) }
}

describe('GitHub plugin update discovery', () => {
  it('orders scoped versions newest first across releases with two anonymous metadata requests', async () => {
    const fixture = discoveryFixture([[
      listedRelease('session-shortcut-v2.9.0'), listedRelease('fixture-view-v1.0.0'),
      listedRelease('session-shortcut-v2.10.0'), listedRelease('session-shortcut-v2.8.0'),
      listedRelease('other-v99.0.0'), listedRelease('v99.0.0'),
    ]])
    const abort = signal()
    expect(await fixture.github.candidates('31', '73', ['session-shortcut', 'fixture-view', 'missing', 'session-shortcut'], abort)).toEqual(new Map([
      ['session-shortcut', ['2.10.0', '2.9.0', '2.8.0'].map(version => ({
        digest: 'a'.repeat(64), version, url: TAG_URL + 'session-shortcut-v' + version,
      }))],
      ['fixture-view', [{ digest: 'a'.repeat(64), version: '1.0.0', url: TAG_URL + 'fixture-view-v1.0.0' }]],
    ]))
    expect(fixture.urls()).toEqual([repositoryPath, releasePage(1)].map((path) => 'https://api.github.com' + path))
    for (const [, options] of fixture.request.mock.calls) {
      expect(options).toMatchObject({ signal: abort, redirect: 'manual', credentials: 'omit', headers: { Accept: 'application/vnd.github+json' } })
    }
  })

  it('checks later pages even after a match and caps discovery at three pages', async () => {
    const fullPage = (tag: string) => [listedRelease(tag), ...Array.from({ length: 29 }, () => listedRelease('other-v1.0.0'))]
    const fixture = discoveryFixture([
      fullPage('session-shortcut-v1.0.0'), fullPage('session-shortcut-v3.0.0'), fullPage('session-shortcut-v2.0.0'),
      [listedRelease('session-shortcut-v4.0.0')],
    ])
    expect(await fixture.github.candidates('31', '73', ['session-shortcut'], signal())).toEqual(new Map([
      ['session-shortcut', ['3.0.0', '2.0.0', '1.0.0'].map(version => ({
        digest: 'a'.repeat(64), version, url: TAG_URL + 'session-shortcut-v' + version,
      }))],
    ]))
    expect(fixture.urls()).toEqual([repositoryPath, ...[1, 2, 3].map(releasePage)].map((path) => 'https://api.github.com' + path))
  })

  it.each([
    ['0', '73'], ['031', '73'], ['31', '73/'], ['31', '7e1'], ['9007199254740992', '73'], ['31', '73\n'],
  ])('rejects invalid identities %j and %j before I/O', async (repo, owner) => {
    const fixture = discoveryFixture([])
    await expect(fixture.github.candidates(repo, owner, ['session-shortcut'], signal())).rejects.toThrow('Invalid GitHub identity')
    expect(fixture.request).not.toHaveBeenCalled()
  })

  it.each([
    { ...repository, id: 32 }, { ...repository, owner: { ...repository.owner, id: 74 } },
    { ...repository, full_name: 'other-owner/session-shortcut' }, { ...repository, full_name: 'fixture-owner/..' },
    { ...repository, private: true },
  ])('rejects a mismatched repository before listing releases (%j)', async (identity) => {
    const fixture = discoveryFixture([], identity)
    await expect(fixture.github.candidates('31', '73', ['session-shortcut'], signal())).rejects.toThrow('repository no longer matches')
    expect(fixture.urls()).toEqual(['https://api.github.com' + repositoryPath])
  })

  it('uses the current canonical name of a repository whose IDs still match', async () => {
    const full_name = 'fixture-owner/renamed'
    const html_url = `https://github.com/${full_name}/releases/tag/session-shortcut-v2.0.0`
    const fixture = discoveryFixture([[listedRelease('session-shortcut-v2.0.0', { html_url })]], { ...repository, full_name })
    expect(await fixture.github.candidates('31', '73', ['session-shortcut'], signal())).toEqual(new Map([
      ['session-shortcut', [{ digest: 'a'.repeat(64), version: '2.0.0', url: html_url }]],
    ]))
  })

  it('skips malformed releases and keeps the eligible release for the same plugin', async () => {
    const tag = 'session-shortcut-v2.0.0'
    const url = TAG_URL + tag
    const fixture = discoveryFixture([[
      listedRelease(tag, { html_url: url.replace('github.com', 'example.test') }),
      listedRelease(tag, { html_url: url.replace('/fixture-owner/', '/some-owner/') }),
      listedRelease(tag, { html_url: url.replace('/session-shortcut/', '/other-repo/') }),
      listedRelease(tag, { html_url: TAG_URL + 'session-shortcut-v3.0.0' }),
      listedRelease(tag, { html_url: url + '/' }), listedRelease(tag, { html_url: url + '?from=tag' }),
      listedRelease(tag, { draft: true }), listedRelease(tag, { prerelease: true }),
      listedRelease(tag, { published_at: null }), listedRelease(tag, { id: '99' }),
      listedRelease(tag, { assets: [archive, archive] }), listedRelease(tag, { assets: [] }),
      listedRelease(tag, { assets: [{ ...archive, digest: null }] }),
      listedRelease(tag, { assets: [{ ...archive, size: MAX_ARCHIVE_BYTES + 1 }] }),
      listedRelease(tag, { assets: [{ ...archive, size: 0 }] }),
      listedRelease(tag, { assets: [{ ...archive, id: 0 }] }),
      listedRelease(tag, { assets: [{ ...archive, state: 'new' }] }),
      listedRelease('session-shortcut-v3.0.0-beta'), listedRelease('session-shortcut-v01.0.0'),
      listedRelease('session-shortcut-v1.0.0', { assets: [archive, { ...archive, name: 'notes.txt' }] }),
    ]])
    expect(await fixture.github.candidates('31', '73', ['session-shortcut'], signal())).toEqual(new Map([
      ['session-shortcut', [{ digest: 'a'.repeat(64), version: '1.0.0', url: TAG_URL + 'session-shortcut-v1.0.0' }]],
    ]))
    expect(fixture.request).toHaveBeenCalledTimes(2)
  })

  it('skips plain tags without a callback even when the requested plugin matches the repository name', async () => {
    const fixture = discoveryFixture([[listedRelease('v2.0.0'), listedRelease('3.0.0')]])
    expect(await fixture.github.candidates('31', '73', ['session-shortcut'], signal())).toEqual(new Map())
    expect(fixture.request).toHaveBeenCalledTimes(2)
  })

  it('reports each eligible plain release once across pages without assigning it to a plugin or downloading it', async () => {
    const plainRelease = listedRelease('v2.0.0', { id: 101, assets: [{ ...archive, digest: `sha256:${'B'.repeat(64)}` }] })
    const fixture = discoveryFixture([
      [plainRelease, listedRelease('session-shortcut-v3.0.0'), ...Array.from({ length: 28 }, () => listedRelease('other-v1.0.0'))],
      [plainRelease, listedRelease('1.0.0', { id: 102 })],
    ])
    const plain = vi.fn()
    expect(await fixture.github.candidates('31', '73', ['session-shortcut'], signal(), false, plain)).toEqual(new Map([
      ['session-shortcut', [{ digest: 'a'.repeat(64), version: '3.0.0', url: TAG_URL + 'session-shortcut-v3.0.0' }]],
    ]))
    expect(plain.mock.calls).toEqual([
      [{ version: '2.0.0', url: TAG_URL + 'v2.0.0', digest: 'b'.repeat(64) }],
      [{ version: '1.0.0', url: TAG_URL + '1.0.0', digest: 'a'.repeat(64) }],
    ])
    expect(fixture.urls()).toEqual([repositoryPath, releasePage(1), releasePage(2)].map((path) => 'https://api.github.com' + path))
  })

  it('applies the scoped release checks to plain candidates even with an empty plugin list', async () => {
    const fixture = discoveryFixture([[
      listedRelease('v2.0.0', { html_url: TAG_URL + 'v2.0.0?download=1' }),
      listedRelease('v2.0.0', { draft: true }), listedRelease('v2.0.0', { prerelease: true }),
      listedRelease('v2.0.0', { published_at: null }), listedRelease('v2.0.0', { id: 0 }),
      listedRelease('v2.0.0', { assets: [archive, archive] }),
      listedRelease('v2.0.0', { assets: [{ ...archive, digest: null }] }),
      listedRelease('v2.0.0', { assets: [{ ...archive, size: MAX_ARCHIVE_BYTES + 1 }] }),
      listedRelease('v2.0.0', { assets: [{ ...archive, id: '100' }] }),
      listedRelease('v2.0.0', { assets: [{ ...archive, state: 'new' }] }),
      listedRelease('v2.0.0-beta'), listedRelease('v02.0.0'), listedRelease('v1.0.0'),
    ]])
    const plain = vi.fn()
    expect(await fixture.github.candidates('31', '73', [], signal(), false, plain)).toEqual(new Map())
    expect(plain.mock.calls).toEqual([[{ version: '1.0.0', url: TAG_URL + 'v1.0.0', digest: 'a'.repeat(64) }]])
    expect(fixture.request).toHaveBeenCalledTimes(2)
  })

  it('skips requests for an empty plugin list and honors an already aborted signal', async () => {
    const fixture = discoveryFixture([])
    expect(await fixture.github.candidates('31', '73', [], signal())).toEqual(new Map())
    const reason = new Error('Refresh canceled')
    await expect(fixture.github.candidates('31', '73', ['session-shortcut'], AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(fixture.request).not.toHaveBeenCalled()
  })

  it('rejects invalid or oversized release list responses', async () => {
    const malformed = discoveryFixture([{ releases: [] }])
    await expect(malformed.github.candidates('31', '73', ['session-shortcut'], signal())).rejects.toThrow('Invalid GitHub release list')
    const oversized = discoveryFixture([new Response('[]', { headers: { 'content-length': String(1024 * 1024 + 1) } })])
    await expect(oversized.github.candidates('31', '73', ['session-shortcut'], signal())).rejects.toThrow('size limit')
    expect(malformed.request).toHaveBeenCalledTimes(2)
    expect(oversized.request).toHaveBeenCalledTimes(2)
  })

  it('uses CLI metadata only when selected and never falls back between transports', async () => {
    const fixture = discoveryFixture([new Response(null, { status: 429 })])
    const tag = 'session-shortcut-v1.0.0'
    const cli = vi.fn(async (path: string, _signal: AbortSignal, _limit: number) => Buffer.from(JSON.stringify(
      path === repositoryPath ? { ...repository, private: true } : [listedRelease(tag)],
    )))
    const github = new GitHubPlugins(fixture.request, cli)
    const abort = signal()
    await expect(github.candidates('31', '73', ['session-shortcut'], abort)).rejects.toThrow('rate limit')
    expect(cli).not.toHaveBeenCalled()
    fixture.request.mockClear()
    expect(await github.candidates('31', '73', ['session-shortcut'], abort, true)).toEqual(new Map([
      ['session-shortcut', [{ digest: 'a'.repeat(64), version: '1.0.0', url: TAG_URL + tag }]],
    ]))
    expect(cli.mock.calls).toEqual([[repositoryPath, abort, 1024 * 1024], [releasePage(1), abort, 1024 * 1024]])
    cli.mockRejectedValueOnce(new Error('CLI failed'))
    await expect(github.candidates('31', '73', ['session-shortcut'], abort, true)).rejects.toThrow('CLI failed')
    expect(fixture.request).not.toHaveBeenCalled()
  })
})
