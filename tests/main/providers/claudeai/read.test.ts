// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ClaudeProjectsService } from '../../../../src/main/claudeProjects/service'
import { reachesOutside } from '../../../../src/main/paths'
import { CLAUDE_PROJECTS_ENABLED_KEY, CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_RETRY_MS } from '../../../../src/shared/claudeProjects'
import { ClaudeAiSignInError, ClaudeAiToken, type ClaudeAiCredentials, type ClaudeAiTokens } from '../../../../src/main/providers/claudeai/auth'
import { ClaudeAiClient, type Fetch } from '../../../../src/main/providers/claudeai/client'
import { parseArtifacts, parseConversation, parseProjects, parseThreads } from '../../../../src/main/providers/claudeai/parse'
import { PROJECTS, THREAD_PAGE, THREADS, TIMELINE_PAGE } from './fixtures'

const creds = (value: string): ClaudeAiCredentials => ({ token: new ClaudeAiToken(value), organizationUuid: 'org-1', expiresAt: Number.MAX_SAFE_INTEGER })

/** Tokens that hand out `first`, then `renewed` once asked to renew. */
function tokens(first = 'tok-1', renewed = 'tok-2'): ClaudeAiTokens & { renewals: number } {
  let current = creds(first)
  const t = {
    renewals: 0,
    async get(force = false) {
      if (force) {
        t.renewals++
        current = creds(renewed)
      }
      return current
    },
  }
  return t
}

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown }
function fetcher(answer: (call: Call) => { status: number; body?: unknown } | Error): Fetch & { calls: Call[] } {
  const calls: Call[] = []
  const f = async (url: string, init: Parameters<Fetch>[1]) => {
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const call: Call = { url, method: init.method, headers: init.headers, ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }) }
    calls.push(call)
    const a = answer(call)
    if (a instanceof Error) throw a
    return { status: a.status, json: async () => (a.body === undefined ? JSON.parse('not json') : a.body) }
  }
  return Object.assign(f, { calls })
}

describe('parseConversation', () => {
  it("keeps people's and Claude's messages oldest first, with Claude's links and attached files, and leaves notices out", () => {
    expect(parseConversation(THREAD_PAGE)).toEqual({
      messages: [
        { id: 'cmsg_root', from: 'person', text: 'Start on the tickets', at: '2026-12-16T19:46:48.696962Z', links: [], files: ['notes.pdf'] },
        {
          id: 'cmsg_r1',
          from: 'claude',
          text: 'PR 3 is up for review.',
          at: '2026-12-16T22:35:49.000000Z',
          links: [
            { title: 'PR 3: Show projects', url: 'https://github.com/example/repo/pull/3' },
            { title: 'report.pdf', url: 'https://claude.ai/files/report.pdf' },
          ],
          // A file claude.ai serves at a web address is its link only, not a file chip too.
          files: ['board.png'],
        },
        { id: 'cmsg_r2', from: 'person', text: 'Thanks, keep going', at: '2026-12-16T22:38:27.000000Z', links: [], files: [] },
      ],
      earlier: '1797460546058063.22e7c06e',
    })
  })

  it("turns a project chat's newest-first page around, and has nothing earlier on its last page", () => {
    const { messages, earlier } = parseConversation(TIMELINE_PAGE)
    expect(messages.map((m) => [m.id, m.from])).toEqual([
      ['cmsg_t1', 'person'],
      ['cmsg_t2', 'claude'],
    ])
    expect(earlier).toBeNull()
  })

  it('rejects an answer of another outline', () => {
    expect(() => parseConversation({ messages: [] })).toThrow(/form Orbit does not know/)
  })

  it("reads whether a thread's session works, and its step, from its opening message (checked live 2026-12-17)", () => {
    const at = (working: boolean, extra: Record<string, unknown> = {}) => ({
      ...THREAD_PAGE,
      data: THREAD_PAGE.data.map((m, i) => (i === 0 ? { ...m, thread_any_session_working: working, ...extra } : m)),
    })
    const bound = { bound_sessions: [{ id: 'cse_t', current_step: 'Running the tests\nthen the build' }] }
    expect(parseConversation(at(true, bound), true)).toMatchObject({ working: true, step: 'Running the tests' })
    // A step named only by the read's linked sessions.
    expect(parseConversation({ ...at(true), linked_sessions: [{ id: 'cse_t', current_step: 'Reading' }] }, true)).toMatchObject({ working: true, step: 'Reading' })
    // A session that stopped says no step, whatever it last did.
    expect(parseConversation(at(false, bound), true)).toMatchObject({ working: false, step: null })
  })

  it("says nothing of work in the project chat: each message there carries its own thread's", () => {
    const page = { ...TIMELINE_PAGE, data: TIMELINE_PAGE.data.map((m) => ({ ...m, thread_any_session_working: true })) }
    const read = parseConversation(page)
    expect(read.working).toBeUndefined()
    expect(read.step).toBeUndefined()
  })
})

describe('parseProjects', () => {
  it('keeps only what a row shows, and tells archived projects apart', () => {
    const projects = parseProjects(PROJECTS)
    expect(projects).toEqual([
      { id: 'chan_live1', name: 'Launch site', topic: 'Ship the new site', archivedAt: null, lastActivityAt: '2026-12-16T20:25:04.188191Z', hasUnread: true, coordinatorSessionId: 'cse_coord1' },
      { id: 'chan_old', name: 'Old idea', topic: null, archivedAt: '2026-11-02T10:00:00Z', lastActivityAt: '2026-11-01T10:00:00Z', hasUnread: false, coordinatorSessionId: 'cse_coord2' },
    ])
  })

  it('dates a project with no activity yet by when it was made', () => {
    const [p] = parseProjects({ data: [{ id: 'chan_new', name: 'New', last_activity_at: null, created_at: '2026-12-16T09:00:00Z' }] })
    expect(p?.lastActivityAt).toBe('2026-12-16T09:00:00Z')
  })

  it('skips entries it cannot use and rejects an answer of another outline', () => {
    expect(parseProjects({ data: [null, { id: 'chan_x' }, { name: 'no id' }] })).toEqual([])
    expect(() => parseProjects({ channels: [] })).toThrow(/form Orbit does not know/)
  })
})

describe('parseThreads', () => {
  it("reads each thread's title, status, activity and unread state, keeping no message body", () => {
    const { threads, truncated } = parseThreads('chan_live1', THREADS)
    expect(truncated).toBe(false)
    expect(threads.map((t) => [t.id, t.status, t.title, t.sessionId])).toEqual([
      ['cmsg_a', 'needs_input', 'Session title of cmsg_a', 'cse_cmsg_a'],
      ['cmsg_b', 'working', 'Preview of cmsg_b', null],
      ['cmsg_c', 'idle', 'Session title of cmsg_c', 'cse_cmsg_c'],
      ['cmsg_d', 'archived', 'Session title of cmsg_d', 'cse_cmsg_d'],
    ])
    expect(threads[0]).toMatchObject({ projectId: 'chan_live1', replyCount: 4, hasUnread: true, working: false, lastActivityAt: '2026-12-16T19:00:00Z' })
    expect(threads[1]?.working).toBe(true)
    expect(JSON.stringify(threads)).not.toContain('second line')
  })

  it("reads a thread's latest line from its session's current step, and its pull requests from its GitHub links", () => {
    const outputs = [
      { kind: 'link', href: 'https://github.com/acme/app/pull/12', filename: 'PR 12' },
      { kind: 'link', href: 'https://github.com/acme/app/pull/12/', filename: 'Same PR' },
      { kind: 'link', href: 'https://github.com/acme/app/issues/3' },
      { kind: 'link', href: 'http://github.com/acme/app/pull/4' },
      { kind: 'link', href: 'https://evil.example/acme/app/pull/5' },
      { kind: 'file', href: 'https://github.com/acme/app/pull/6' },
      { kind: 'link', href: 'https://github.com/acme/app/pull/7' },
    ]
    const session = { id: 'cse_x', title: 'T', current_step: '  Ran the tests\nand more  ' }
    const { threads } = parseThreads('chan_live1', { sections: [{ status: 'idle', data: [{ id: 'cmsg_x', bound_sessions: [session], attached_outputs: outputs }] }] })
    expect(threads[0]).toMatchObject({
      latestLine: 'Ran the tests',
      pullRequests: [
        { number: 12, url: 'https://github.com/acme/app/pull/12' },
        { number: 7, url: 'https://github.com/acme/app/pull/7' },
      ],
    })
    expect(parseThreads('chan_live1', THREADS).threads[1]).toMatchObject({ latestLine: null, pullRequests: [] })
  })

  it('keeps a status it does not know as unknown, and says when the answer was cut short', () => {
    const { threads, truncated } = parseThreads('chan_live1', { sections: [{ status: 'snoozed', data: [{ id: 'cmsg_z', body: '\n\n  Only line  ' }] }], truncated: true })
    expect(threads[0]).toMatchObject({ status: 'unknown', title: 'Only line', replyCount: 0 })
    expect(truncated).toBe(true)
    expect(() => parseThreads('chan_live1', { data: [] })).toThrow(/form Orbit does not know/)
  })

  it('keeps a title to one line of at most 200 characters', () => {
    const { threads } = parseThreads('chan_live1', { sections: [{ status: 'idle', data: [{ id: 'cmsg_long', body: 'x'.repeat(500) }] }] })
    expect(Array.from(threads[0]?.title ?? '')).toHaveLength(200)
  })
})

describe('ClaudeAiClient', () => {
  it('sends only GETs, with the sign-in and organization', async () => {
    const f = fetcher(() => ({ status: 200, body: PROJECTS }))
    await new ClaudeAiClient(tokens(), f).get('/v1/code/channels?scope=all')
    expect(f.calls).toEqual([
      {
        url: 'https://api.anthropic.com/v1/code/channels?scope=all',
        method: 'GET',
        headers: { authorization: 'Bearer tok-1', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'ccr-byoc-2025-07-29', 'x-organization-uuid': 'org-1' },
      },
    ])
  })

  it('has a refused token renewed once and sends the request again', async () => {
    const t = tokens()
    const f = fetcher((c) => (c.headers['authorization'] === 'Bearer tok-1' ? { status: 401, body: {} } : { status: 200, body: PROJECTS }))
    expect(await new ClaudeAiClient(t, f).get('/p')).toEqual(PROJECTS)
    expect(t.renewals).toBe(1)
    const refused = fetcher(() => ({ status: 401, body: {} }))
    await expect(new ClaudeAiClient(tokens(), refused).get('/p')).rejects.toThrow('claude.ai refused your sign-in')
    expect(refused.calls).toHaveLength(2)
  })

  it('turns each failure into one sentence with no token in it', async () => {
    const failures: Array<[ReturnType<typeof fetcher>, RegExp]> = [
      [fetcher(() => ({ status: 400, body: {} })), /turned down Orbit's request \(400\)/],
      [fetcher(() => new TypeError('fetch failed')), /could not reach claude\.ai/],
      [fetcher(() => ({ status: 503, body: {} })), /had a problem \(503\)/],
      [fetcher(() => ({ status: 200 })), /could not read/],
    ]
    for (const [f, message] of failures) {
      const err = (await new ClaudeAiClient(tokens(), f).get('/p').catch((e: unknown) => e)) as Error
      expect(err.message).toMatch(message)
      expect(err.message).not.toContain('tok-1')
    }
  })

  it("passes a missing sign-in's reason on", async () => {
    const none: ClaudeAiTokens = { get: async () => Promise.reject(new ClaudeAiSignInError('no-item', 'Claude Code is not signed in on this Mac.')) }
    await expect(new ClaudeAiClient(none, fetcher(() => ({ status: 200, body: {} }))).get('/p')).rejects.toThrow('Claude Code is not signed in on this Mac.')
  })
})

/** A reader's writes, for readers that must never write: a read posting anything fails its test. */
const NO_WRITE = {
  post: async (): Promise<unknown> => {
    throw new Error('a read must not write')
  },
  patch: async (): Promise<unknown> => {
    throw new Error('a read must not write')
  },
}

/** A reader answering from the fixtures, failing while `fail` says so. */
function reader() {
  const r = {
    ...NO_WRITE,
    fail: null as Error | null,
    paths: [] as string[],
    async get(path: string) {
      r.paths.push(path)
      if (r.fail) throw r.fail
      return path.includes('/threads') ? THREADS : PROJECTS
    },
  }
  return r
}

function timers() {
  const t = { fns: [] as Array<() => void>, cleared: 0, ms: [] as number[] }
  return Object.assign(t, {
    setInterval: (fn: () => void, ms: number) => {
      t.fns.push(fn)
      t.ms.push(ms)
      return t.fns.length
    },
    clearInterval: () => void t.cleared++,
  })
}

describe('ClaudeProjectsService', () => {
  it('makes no reader, so reads no credential and sends nothing, while off', async () => {
    let made = 0
    const s = new ClaudeProjectsService({ makeReader: () => (made++, reader()) })
    s.setEnabled(false)
    await s.refresh()
    s.watch(1)
    expect(made).toBe(0)
    expect(s.status()).toEqual({ state: 'off' })
  })

  it('reads projects, and the threads of live ones, as soon as it is turned on', async () => {
    const r = reader()
    const s = new ClaudeProjectsService({ makeReader: () => r, now: () => 42 })
    s.setEnabled(true)
    await s.refresh()
    expect(r.paths).toEqual(['/v1/code/channels?scope=all', '/v1/code/channels/chan_live1/threads'])
    const status = s.status()
    expect(status).toMatchObject({ state: 'ready' })
    if (status.state !== 'ready') throw new Error('not ready')
    expect(status.projects.map((p) => [p.id, p.archivedAt !== null])).toEqual([
      ['chan_live1', false],
      ['chan_old', true],
    ])
    expect(status.threads).toHaveLength(4)
  })

  it('names the local session that runs a thread or a coordinator, and says so when that changes once something is read', async () => {
    const r = reader()
    const changes: string[] = []
    const s = new ClaudeProjectsService({ makeReader: () => r, onChange: (x) => changes.push(x.state) })
    s.setLocalSessions(new Map([['cse_cmsg_a', 'ref-a']]))
    expect(changes).toEqual([])
    s.setEnabled(true)
    await s.refresh()
    const local = () => {
      const status = s.status()
      if (status.state !== 'ready') throw new Error('not ready')
      return [...status.projects, ...status.threads].flatMap((x) => (x.localRef ? [[x.id, x.localRef]] : []))
    }
    expect(local()).toEqual([['cmsg_a', 'ref-a']])
    changes.length = 0
    s.setLocalSessions(new Map([['cse_cmsg_a', 'ref-a']]))
    expect(changes).toEqual([])
    s.setLocalSessions(new Map([['cse_coord1', 'ref-c']]))
    expect(changes).toEqual(['ready'])
    expect(local()).toEqual([['chan_live1', 'ref-c']])
  })

  it('keeps what it last read on a failure, says why, and recovers on the next read', async () => {
    const r = reader()
    const s = new ClaudeProjectsService({ makeReader: () => r })
    s.setEnabled(true)
    await s.refresh()
    r.fail = new Error('Orbit could not reach claude.ai. It will try again.')
    await s.refresh()
    expect(s.status()).toMatchObject({ state: 'error', error: 'Orbit could not reach claude.ai. It will try again.', projects: [{ id: 'chan_live1' }, { id: 'chan_old' }] })
    r.fail = null
    await s.refresh()
    expect(s.status().state).toBe('ready')
  })

  it('polls only while turned on and watched, and forgets everything when turned off', async () => {
    const t = timers()
    const changes: string[] = []
    const s = new ClaudeProjectsService({ makeReader: reader, setInterval: t.setInterval, clearInterval: t.clearInterval, onChange: (x) => changes.push(x.state) })
    s.watch(1)
    expect(t.fns).toHaveLength(0)
    s.setEnabled(true)
    expect(t.ms).toEqual([CLAUDE_PROJECTS_POLL_MS])
    await s.refresh()
    // One window watching twice is one watch: its one unwatch stops the polling.
    s.watch(1)
    s.unwatch(1)
    expect(t.cleared).toBe(1)
    s.watch(1)
    s.watch(2)
    s.unwatch(2)
    expect(t.cleared).toBe(1)
    // The page went without unwatching: every watch ends.
    s.closeAll()
    expect(t.cleared).toBe(2)
    s.watch(1)
    s.setEnabled(false)
    expect(t.cleared).toBe(3)
    expect(s.status()).toEqual({ state: 'off' })
    expect(changes).toEqual(['loading', 'ready', 'off'])
  })

  it('reads at once when watched again after its last read went stale or failed, not when it is fresh', async () => {
    const r = reader()
    let now = 1_000
    const t = timers()
    const s = new ClaudeProjectsService({ makeReader: () => r, now: () => now, setInterval: t.setInterval, clearInterval: t.clearInterval })
    s.setEnabled(true)
    await s.refresh()
    let reads = r.paths.length
    s.watch(1)
    s.unwatch(1)
    expect(r.paths).toHaveLength(reads)
    // The read starts as the watch does (its first request is sent at once), with no refresh asked for.
    now += CLAUDE_PROJECTS_POLL_MS
    s.watch(1)
    expect(r.paths.length).toBeGreaterThan(reads)
    await s.refresh()
    s.unwatch(1)
    r.fail = new Error('Orbit could not reach claude.ai. It will try again.')
    await s.refresh()
    expect(s.status().state).toBe('error')
    r.fail = null
    reads = r.paths.length
    s.watch(1)
    s.unwatch(1)
    expect(r.paths).toHaveLength(reads)
    now += CLAUDE_PROJECTS_RETRY_MS
    s.watch(1)
    expect(r.paths.length).toBeGreaterThan(reads)
    await s.refresh()
    expect(s.status().state).toBe('ready')
  })

  it("reads a project chat's or a thread's newest page, or the page before a cursor, and refuses while off", async () => {
    const paths: string[] = []
    const s = new ClaudeProjectsService({ makeReader: () => ({ ...NO_WRITE, get: async (path: string) => (paths.push(path), path.includes('/timeline') || path.includes('/threads/') ? TIMELINE_PAGE : PROJECTS) }) })
    await expect(s.conversation({ projectId: 'chan_a', threadId: null }, null)).rejects.toThrow('Claude Projects is off')
    expect(paths).toEqual([])
    s.setEnabled(true)
    await s.refresh()
    paths.length = 0
    const chat = await s.conversation({ projectId: 'chan_a', threadId: null }, null)
    expect(chat.messages).toHaveLength(2)
    expect(chat.working).toBeUndefined()
    // A thread's read says whether it works; the chat's cannot.
    expect((await s.conversation({ projectId: 'chan_a', threadId: 'cmsg_b' }, '17.ab/c')).working).toBe(false)
    expect(paths).toEqual(['/v1/code/channels/chan_a/timeline?limit=50', '/v1/code/channels/chan_a/threads/cmsg_b?limit=50&cursor=17.ab%2Fc&newest_first=true'])
  })

  it("reads a project's artifacts, and refuses while off", async () => {
    const paths: string[] = []
    const ARTIFACTS = { data: [{ title: 'Plan', url: 'https://claude.ai/artifact/p', updated_at: '2026-12-17T10:00:00Z' }], total: 1, truncated: false }
    const s = new ClaudeProjectsService({ makeReader: () => ({ ...NO_WRITE, get: async (path: string) => (paths.push(path), path.endsWith('/artifacts') ? ARTIFACTS : PROJECTS) }) })
    await expect(s.artifacts('chan_a')).rejects.toThrow('Claude Projects is off')
    expect(paths).toEqual([])
    s.setEnabled(true)
    await s.refresh()
    paths.length = 0
    expect(await s.artifacts('chan_a')).toEqual([{ title: 'Plan', url: 'https://claude.ai/artifact/p', updatedAt: '2026-12-17T10:00:00Z' }])
    expect(paths).toEqual(['/v1/code/channels/chan_a/artifacts'])
  })

  it('reads again when turned back on while a read of before is still under way', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow = { ...NO_WRITE, get: async (path: string) => (await gate, path.includes('/threads') ? THREADS : PROJECTS) }
    const fresh = reader()
    let made = 0
    const s = new ClaudeProjectsService({ makeReader: () => (made++ === 0 ? slow : fresh) })
    s.setEnabled(true)
    s.setEnabled(false)
    s.setEnabled(true)
    await s.refresh()
    release()
    expect(s.status().state).toBe('ready')
    expect(fresh.paths[0]).toBe('/v1/code/channels?scope=all')
  })

  it("leaves out only the threads of a project that cannot be read, and says so", async () => {
    const twoLive = { data: [PROJECTS.data[0], { ...PROJECTS.data[0], id: 'chan_gone', name: 'Gone project' }] }
    const r = { ...NO_WRITE, get: async (path: string) => (path.includes('chan_gone') ? Promise.reject(new Error('claude.ai no longer has what Orbit asked for.')) : path.includes('/threads') ? THREADS : twoLive) }
    const s = new ClaudeProjectsService({ makeReader: () => r })
    s.setEnabled(true)
    await s.refresh()
    expect(s.status()).toMatchObject({ state: 'ready', warning: 'The threads of Gone project could not be read: claude.ai no longer has what Orbit asked for.' })
    const status = s.status()
    if (status.state === 'ready') expect(status.threads.every((t) => t.projectId === 'chan_live1')).toBe(true)
  })

  it('drops a read that finishes after it was turned off', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow = { ...NO_WRITE, get: async (path: string) => (await gate, path.includes('/threads') ? THREADS : PROJECTS) }
    const s = new ClaudeProjectsService({ makeReader: () => slow })
    s.setEnabled(true)
    const reading = s.refresh()
    s.setEnabled(false)
    release()
    await reading
    expect(s.status()).toEqual({ state: 'off' })
  })

  it('follows its setting, off unless turned on, and stays off where it may not reach claude.ai', () => {
    const stored = new Map<string, string>()
    let made = 0
    const s = new ClaudeProjectsService({ makeReader: () => (made++, reader()), getSetting: (k) => stored.get(k) ?? null })
    s.follow()
    expect(s.status().state).toBe('off')
    stored.set(CLAUDE_PROJECTS_ENABLED_KEY, 'on')
    s.onSettingChanged('something.else')
    expect(made).toBe(0)
    s.onSettingChanged(CLAUDE_PROJECTS_ENABLED_KEY)
    expect(made).toBe(1)
    const barred = new ClaudeProjectsService({ allowed: false, makeReader: () => (made++, reader()), getSetting: () => 'on' })
    barred.follow()
    expect(barred.status().state).toBe('off')
    expect(made).toBe(1)
  })

  it('reaches claude.ai only on the real data root, or when asked', () => {
    expect(reachesOutside({}, 'ORBIT_CLAUDE_PROJECTS')).toBe(true)
    expect(reachesOutside({ ORBIT_HOME: '/tmp/x' }, 'ORBIT_CLAUDE_PROJECTS')).toBe(false)
    expect(reachesOutside({ ORBIT_HOME: '/tmp/x', ORBIT_CLAUDE_PROJECTS: '1' }, 'ORBIT_CLAUDE_PROJECTS')).toBe(true)
  })
})

describe('parseArtifacts', () => {
  it("reads a project's artifacts newest first, keeping only titled claude.ai pages", () => {
    const body = {
      data: [
        { slug: 'a', title: 'Older', url: 'https://claude.ai/artifact/a', updated_at: '2026-12-16T10:00:00.000000Z', thread_ids: [] },
        { slug: 'b', title: 'Newer', url: 'https://claude.ai/artifact/b', updated_at: '2026-12-17T10:00:00.000000Z' },
        { slug: 'c', title: 'Elsewhere', url: 'https://evil.example/artifact/c' },
        { slug: 'd', title: '', url: 'https://claude.ai/artifact/d' },
        { slug: 'e', title: 'Plain', url: 'http://claude.ai/artifact/e' },
        { slug: 'b', title: 'Newer, listed again', url: 'https://claude.ai/artifact/b', updated_at: '2026-12-15T10:00:00.000000Z' },
      ],
      total: 5,
      truncated: false,
    }
    expect(parseArtifacts(body)).toEqual([
      { title: 'Newer', url: 'https://claude.ai/artifact/b', updatedAt: '2026-12-17T10:00:00.000000Z' },
      { title: 'Older', url: 'https://claude.ai/artifact/a', updatedAt: '2026-12-16T10:00:00.000000Z' },
    ])
    expect(() => parseArtifacts({ sections: [] })).toThrow(/form Orbit does not know/)
  })
})
