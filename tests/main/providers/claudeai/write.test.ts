// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeProjectsService } from '../../../../src/main/claudeProjects/service'
import { ClaudeAiToken, type ClaudeAiTokens } from '../../../../src/main/providers/claudeai/auth'
import { ClaudeAiClient, ClaudeAiError, type Fetch } from '../../../../src/main/providers/claudeai/client'
import { parseSent, parseSessionSettings, parseUndoNotice } from '../../../../src/main/providers/claudeai/parse'
import { CLAUDE_PROJECT_MESSAGE_MAX, CLAUDE_PROJECTS_OFF } from '../../../../src/shared/claudeProjects'
import { PROJECTS, REPLY, RESOLVED, refusal, SENT, SESSION, THREADS } from './fixtures'

const ID = '7d3f2c1a-4b5e-4f60-8a9b-0c1d2e3f4a5b'
const CHAT = { projectId: 'chan_live1', threadId: null }

/** Tokens handing out `tok-1`, then `tok-2` once asked to renew. */
function tokens(): ClaudeAiTokens & { renewals: number } {
  let value = 'tok-1'
  const t = {
    renewals: 0,
    async get(force = false) {
      if (force) {
        t.renewals++
        value = 'tok-2'
      }
      return { token: new ClaudeAiToken(value), organizationUuid: 'org-1', expiresAt: Number.MAX_SAFE_INTEGER }
    },
  }
  return t
}

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }
/**
 * claude.ai's stand-in: each write answered by the next of `answers` (the last one again once they run out), and
 * recorded with its parsed body. The reads turning the service on makes find no projects.
 */
function fetcher(...answers: ({ status: number; body?: unknown } | Error)[]): Fetch & { calls: Call[] } {
  const calls: Call[] = []
  const f: Fetch = async (url, init) => {
    if (init.method === 'GET') return { status: 200, json: async () => ({ data: [] }) }
    calls.push({ url, method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const a = answers[Math.min(calls.length, answers.length) - 1]!
    if (a instanceof Error) throw a
    return { status: a.status, json: async () => (a.body === undefined ? JSON.parse('not json') : a.body) }
  }
  return Object.assign(f, { calls })
}

/** A service on the real client over `f`, turned on. */
function service(f: Fetch) {
  const s = new ClaudeProjectsService({ makeReader: () => new ClaudeAiClient(tokens(), f) })
  s.setEnabled(true)
  return s
}

describe('ClaudeAiClient writes', () => {
  it('posts JSON with the reads’ sign-in and headers, and gives the answer', async () => {
    const f = fetcher({ status: 200, body: SENT })
    expect(await new ClaudeAiClient(tokens(), f).post('/v1/code/channels/chan_live1/messages', { body: 'hi' })).toEqual(SENT)
    expect(f.calls).toEqual([
      {
        url: 'https://api.anthropic.com/v1/code/channels/chan_live1/messages',
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer tok-1', 'x-organization-uuid': 'org-1', 'content-type': 'application/json' }),
        body: { body: 'hi' },
      },
    ])
  })

  it('sends again after a 401, which claude.ai did not accept, and never after anything else', async () => {
    const t = tokens()
    const refused = fetcher({ status: 401 }, { status: 200, body: SENT })
    await new ClaudeAiClient(t, refused).post('/p', {})
    expect(refused.calls.map((c) => c.headers['authorization'])).toEqual(['Bearer tok-1', 'Bearer tok-2'])
    for (const answer of [{ status: 500 }, { status: 429 }, new TypeError('socket hang up')]) {
      const f = fetcher(answer, { status: 200, body: SENT })
      await expect(new ClaudeAiClient(tokens(), f).post('/p', {})).rejects.toThrow(ClaudeAiError)
      expect(f.calls).toHaveLength(1)
    }
  })

  it("keeps the reason of claude.ai's error answer, and says a lost answer may have landed", async () => {
    const err = await new ClaudeAiClient(tokens(), fetcher({ status: 400, body: refusal('channel_archived') })).post('/p', {}).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 400, reason: 'channel_archived' })
    await expect(new ClaudeAiClient(tokens(), fetcher(new TypeError('x'))).post('/p', {})).rejects.toThrow('cannot tell whether that went through')
  })
})

describe('parseSent', () => {
  it("reads the recorded answer, and refuses one without its ids", () => {
    expect(parseSent(SENT)).toEqual({ messageId: 'cmsg_sent1', threadId: null, at: '2026-12-17T19:20:01.482913Z', deduplicated: false })
    expect(parseSent({ ...SENT, deduplicated: true }).deduplicated).toBe(true)
    expect(() => parseSent({ seq: '1' })).toThrow(/form Orbit does not know/)
  })
})

describe('ClaudeProjectsService.sendAsPerson', () => {
  afterEach(() => vi.restoreAllMocks())

  it("posts the person's words once, with their message's id, and answers claude.ai's copy", async () => {
    const f = fetcher({ status: 200, body: SENT })
    const result = await service(f).sendAsPerson(CHAT, ID, '  Please look at the login bug  ')
    expect(f.calls).toEqual([
      expect.objectContaining({ url: 'https://api.anthropic.com/v1/code/channels/chan_live1/messages', method: 'POST', body: { client_message_id: ID, body: 'Please look at the login bug' } }),
    ])
    expect(result).toEqual({
      ok: true,
      message: { id: 'cmsg_sent1', from: 'person', text: 'Please look at the login bug', at: '2026-12-17T19:20:01.482913Z', links: [], files: [] },
      deduplicated: false,
    })
  })

  it('a Retry of a message that had in fact landed sends the same id, and claude.ai keeps one message', async () => {
    // claude.ai answers the same id again with the original message, deduplicated.
    const f = fetcher(new TypeError('socket hang up'), { status: 200, body: { ...SENT, deduplicated: true } })
    const s = service(f)
    expect(await s.sendAsPerson(CHAT, ID, 'hello')).toEqual({ ok: false, unsure: true, error: 'Orbit could not reach claude.ai, so it cannot tell whether that went through.' })
    expect(await s.sendAsPerson(CHAT, ID, 'hello')).toMatchObject({ ok: true, deduplicated: true, message: { id: 'cmsg_sent1' } })
    expect(f.calls.map((c) => (c.body as { client_message_id: string }).client_message_id)).toEqual([ID, ID])
  })

  it('replies in a thread by its root message, and reports a reply that landed elsewhere without sending it again', async () => {
    // The recorded reply: its thread is the root message it was sent to.
    const THREAD = { projectId: 'chan_live1', threadId: REPLY.thread_root_id }
    const reply = REPLY
    const f = fetcher({ status: 200, body: reply })
    expect(await service(f).sendAsPerson(THREAD, ID, 'On it?')).toMatchObject({ ok: true, message: { id: 'cmsg_reply1' } })
    expect(f.calls[0]!.body).toEqual({ client_message_id: ID, body: 'On it?', reply_to_message_id: 'cmsg_sent1' })
    // claude.ai posted it top-level (its own root): it went to the project chat.
    const top = fetcher({ status: 200, body: { ...SENT, message_id: 'cmsg_top', thread_root_id: 'cmsg_top' } })
    expect(await service(top).sendAsPerson(THREAD, ID, 'On it?')).toEqual({
      ok: false,
      error: 'claude.ai put this reply in the project chat, not here.',
      strayed: { projectId: 'chan_live1', threadId: null },
    })
    expect(top.calls).toHaveLength(1)
    expect(await service(fetcher({ status: 200, body: { ...reply, thread_root_id: 'cmsg_other' } })).sendAsPerson(THREAD, ID, 'x')).toMatchObject({
      ok: false,
      strayed: { projectId: 'chan_live1', threadId: 'cmsg_other' },
    })
    // A project chat message is its own root; one claude.ai put in a thread went astray too.
    expect(await service(fetcher({ status: 200, body: reply })).sendAsPerson(CHAT, ID, 'x')).toMatchObject({ ok: false, error: 'claude.ai put this message in another thread, not here.' })
  })

  it('names each refusal a person can act on in its own sentence', async () => {
    const said = async (reason: string) => service(fetcher({ status: 400, body: refusal(reason) })).sendAsPerson(CHAT, ID, 'hi')
    expect(await said('channel_archived')).toEqual({ ok: false, refusal: 'archived', error: 'This is archived on claude.ai, so it takes no new messages.' })
    expect(await said('channel_disabled_by_plan')).toEqual({ ok: false, refusal: 'plan', error: 'Your plan does not let Claude work in Projects, so the message was not sent.' })
    expect(await said('projects_unavailable')).toEqual({ ok: false, refusal: 'unavailable', error: 'Your organization has turned the Project coordinator off, so the message was not sent.' })
    expect(await said('constructor')).toEqual({ ok: false, error: "claude.ai turned down Orbit's request (400); its interface may have changed." })
    expect(await said('something_new')).toEqual({ ok: false, error: "claude.ai turned down Orbit's request (400); its interface may have changed." })
  })

  it('says a message whose answer could not be read may have landed', async () => {
    expect(await service(fetcher({ status: 200 })).sendAsPerson(CHAT, ID, 'hi')).toMatchObject({ ok: false, unsure: true })
    expect(await service(fetcher({ status: 200, body: { seq: '1' } })).sendAsPerson(CHAT, ID, 'hi')).toMatchObject({ ok: false, unsure: true })
    expect(await service(fetcher({ status: 500 })).sendAsPerson(CHAT, ID, 'hi')).toEqual({ ok: false, error: 'claude.ai had a problem (500).' })
  })

  it('sends nothing while off, nothing empty or too long, and nothing with a malformed id', async () => {
    const f = fetcher({ status: 200, body: SENT })
    const off = new ClaudeProjectsService({ makeReader: () => new ClaudeAiClient(tokens(), f) })
    expect(await off.sendAsPerson(CHAT, ID, 'hi')).toEqual({ ok: false, error: CLAUDE_PROJECTS_OFF })
    const on = service(f)
    const posted = vi.spyOn(ClaudeAiClient.prototype, 'post')
    expect(await on.sendAsPerson(CHAT, ID, '   ')).toMatchObject({ ok: false })
    expect(await on.sendAsPerson(CHAT, ID, 'x'.repeat(CLAUDE_PROJECT_MESSAGE_MAX + 1))).toMatchObject({ ok: false, error: expect.stringContaining('at most') })
    expect(await on.sendAsPerson(CHAT, 'not-a-uuid', 'hi')).toMatchObject({ ok: false })
    expect(posted).not.toHaveBeenCalled()
    expect(f.calls).toEqual([])
  })

  it('never writes the message or the sign-in to a log', async () => {
    const logged: unknown[][] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
    const secret = 'my secret words'
    for (const answer of [{ status: 200, body: SENT }, { status: 400, body: refusal('channel_archived') }, { status: 500 }, new TypeError('down'), { status: 200 }]) {
      await service(fetcher(answer)).sendAsPerson(CHAT, ID, secret)
    }
    const text = JSON.stringify(logged)
    expect(text).not.toContain(secret)
    expect(text).not.toContain('tok-1')
  })
})

describe('ClaudeProjectsService.resolveAsPerson', () => {
  const THREAD = { projectId: 'chan_live1', threadId: 'cmsg_c' }
  /** A service over claude.ai's read projects and threads, each PATCH answered by `answer` and recorded. */
  async function resolving(answer: () => Promise<unknown>) {
    const patches: { path: string; body: unknown }[] = []
    const reads: string[] = []
    const s = new ClaudeProjectsService({
      makeReader: () => ({
        get: async (path: string) => (reads.push(path), path.includes('/threads') ? THREADS : PROJECTS),
        post: async () => {
          throw new Error('resolving posts nothing')
        },
        patch: async (path: string, body: unknown) => (patches.push({ path, body }), answer()),
      }),
    })
    s.setEnabled(true)
    await s.refresh()
    reads.length = 0
    const status = () => {
      const st = s.status()
      return st.state === 'ready' ? st.threads.find((t) => t.id === 'cmsg_c')?.status : undefined
    }
    return { s, patches, reads, status }
  }

  it("resolves a thread, showing it resolved at once, and answers claude.ai's notice", async () => {
    let land: (v: unknown) => void = () => {}
    const { s, patches, reads, status } = await resolving(() => new Promise((r) => (land = r)))
    expect(status()).toBe('idle')
    const done = s.resolveAsPerson(THREAD, true)
    expect(status()).toBe('resolved')
    land(RESOLVED)
    expect(await done).toEqual({ ok: true, notice: { text: 'Thread resolved', undoLabel: 'Undo', undoneText: 'Thread reopened' } })
    expect(patches).toEqual([{ path: '/v1/code/channels/chan_live1/threads/cmsg_c', body: { resolved: true } }])
    // claude.ai's own status is read again.
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0))
  })

  it('keeps a thread as resolved when a read that began before the change lands while it is under way', async () => {
    let land: (v: unknown) => void = () => {}
    const { s, status } = await resolving(() => new Promise((r) => (land = r)))
    const done = s.resolveAsPerson(THREAD, true)
    await s.refresh() // claude.ai still says idle: the change has not reached it.
    expect(status()).toBe('resolved')
    land(RESOLVED)
    await done
  })

  it('reads again when claude.ai may have taken the change, so a read says where the thread is', async () => {
    const { s, reads } = await resolving(async () => {
      throw new ClaudeAiError('Orbit could not reach claude.ai, so it cannot tell whether that went through.', undefined, undefined, true)
    })
    expect(await s.resolveAsPerson(THREAD, true)).toEqual({ ok: false, error: 'Orbit could not reach claude.ai, so it cannot tell whether that went through.' })
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0))
  })

  it('reopens a thread with resolved false', async () => {
    const { s, patches } = await resolving(async () => ({ message: {}, undo_notice: null }))
    expect(await s.resolveAsPerson(THREAD, false)).toEqual({ ok: true, notice: null })
    expect(patches).toEqual([{ path: '/v1/code/channels/chan_live1/threads/cmsg_c', body: { resolved: false } }])
  })

  it('puts a thread back where it was when claude.ai refuses, saying why, and tries nothing again', async () => {
    const { s, patches, status } = await resolving(async () => {
      throw new ClaudeAiError('claude.ai did not allow it.')
    })
    expect(await s.resolveAsPerson(THREAD, true)).toEqual({ ok: false, error: 'claude.ai did not allow it.' })
    expect(status()).toBe('idle')
    expect(patches).toHaveLength(1)
  })

  it('says a refusal claude.ai names in a sentence of its own', async () => {
    const { s } = await resolving(async () => {
      throw new ClaudeAiError('claude.ai did not allow it.', 409, 'channel_archived')
    })
    expect(await s.resolveAsPerson(THREAD, true)).toEqual({ ok: false, error: 'This thread or its project is archived on claude.ai, so it cannot change.' })
  })

  it('changes nothing while off', async () => {
    const s = new ClaudeProjectsService({ makeReader: () => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }) })
    expect(await s.resolveAsPerson(THREAD, true)).toEqual({ ok: false, error: CLAUDE_PROJECTS_OFF })
  })

  it("reads claude.ai's notice, or none", () => {
    expect(parseUndoNotice(RESOLVED)).toEqual({ text: 'Thread resolved', undoLabel: 'Undo', undoneText: 'Thread reopened' })
    expect(parseUndoNotice({ message: {}, undo_notice: null })).toBeNull()
    expect(parseUndoNotice({ undo_notice: { text: '  ' } })).toBeNull()
  })
})

describe('ClaudeProjectsService session settings', () => {
  const THREAD = { projectId: 'chan_live1', threadId: 'cmsg_c' }
  /** A service over claude.ai's read projects and threads, each POST answered by `answer` and recorded. */
  async function sessions(answer: () => Promise<unknown> = async () => ({ events: [] })) {
    const posts: { path: string; body: unknown }[] = []
    const reads: string[] = []
    const s = new ClaudeProjectsService({
      makeReader: () => ({
        get: async (path: string) => (reads.push(path), path.startsWith('/v1/sessions/') ? SESSION : path.includes('/threads') ? THREADS : PROJECTS),
        post: async (path: string, body: unknown) => (posts.push({ path, body }), answer()),
        patch: async () => {
          throw new Error('a session change patches nothing')
        },
      }),
    })
    s.setEnabled(true)
    await s.refresh()
    reads.length = 0
    return { s, posts, reads }
  }
  const READ = { model: 'claude-sonnet-5-5', effort: 'low', answeredBy: 'claude-opus-5-5' }

  it("reads the model and effort of the project chat's coordinator and of a thread's own session", async () => {
    const { s, reads } = await sessions()
    expect(await s.sessionSettings(CHAT)).toEqual(READ)
    expect(await s.sessionSettings(THREAD)).toEqual(READ)
    expect(reads).toEqual(['/v1/sessions/cse_coord1', '/v1/sessions/cse_cmsg_c'])
  })

  it('reads a session that names no model in its context by the one it started on, and refuses an answer that is no record', () => {
    expect(parseSessionSettings({ configured_model: 'claude-opus-5-5[1m]' })).toEqual({ model: 'claude-opus-5-5[1m]', effort: null, answeredBy: null })
    expect(() => parseSessionSettings([])).toThrow('in a form Orbit does not know')
  })

  it('changes the model with a control request, once, and answers the session as read after it', async () => {
    const { s, posts, reads } = await sessions()
    expect(await s.changeSessionAsPerson(THREAD, { model: 'claude-sonnet-5-5' })).toEqual({ ok: true, settings: READ })
    expect(posts).toEqual([
      { path: '/v1/sessions/cse_cmsg_c/events', body: { events: [{ type: 'control_request', request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), request: { subtype: 'set_model', model: 'claude-sonnet-5-5' } }] } },
    ])
    expect(reads).toEqual(['/v1/sessions/cse_cmsg_c'])
  })

  it('changes the effort with the flag settings Claude Code takes', async () => {
    const { s, posts } = await sessions()
    expect(await s.changeSessionAsPerson(CHAT, { effort: 'high' })).toEqual({ ok: true, settings: READ })
    expect(posts.map((p) => p.body)).toEqual([{ events: [{ type: 'control_request', request_id: expect.any(String), request: { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } } }] }])
  })

  it('sends no model outside Orbit\'s Claude list and no unknown effort: claude.ai would keep either as is', async () => {
    const { s, posts } = await sessions()
    for (const model of ['orbit-not-a-model', 'claude-opus-5-5[1m]', 'gpt-6.2-sol', 'gemini-4-hydrogen']) {
      expect(await s.changeSessionAsPerson(CHAT, { model })).toEqual({ ok: false, error: 'Orbit does not know that model, so nothing was changed.' })
    }
    expect(await s.changeSessionAsPerson(CHAT, { effort: 'ultra' })).toEqual({ ok: false, error: 'Orbit does not know that effort, so nothing was changed.' })
    expect(posts).toEqual([])
  })

  it('says why when claude.ai refuses, and tries nothing again', async () => {
    const { s, posts } = await sessions(async () => {
      throw new ClaudeAiError('claude.ai did not allow it.', 409, 'channel_archived')
    })
    expect(await s.changeSessionAsPerson(CHAT, { effort: 'high' })).toEqual({ ok: false, error: 'This thread or its project is archived on claude.ai, so it cannot change.' })
    expect(posts).toHaveLength(1)
  })

  it('reads the session again when claude.ai gave no answer, and says it may have changed when that read does not show it', async () => {
    const unsure = async () => {
      throw new ClaudeAiError('Orbit could not reach claude.ai.', undefined, undefined, true)
    }
    const { s, posts } = await sessions(unsure)
    // The session read after it shows effort low: a change to low took, one to high may not have.
    expect(await s.changeSessionAsPerson(CHAT, { effort: 'low' })).toEqual({ ok: true, settings: READ })
    expect(await s.changeSessionAsPerson(CHAT, { effort: 'high' })).toEqual({ ok: false, error: 'Orbit could not reach claude.ai. It may have changed anyway.' })
    expect(posts).toHaveLength(2)
    const failing = new ClaudeProjectsService({
      makeReader: () => ({
        get: async (path: string) => {
          if (path.startsWith('/v1/sessions/')) throw new Error('no answer')
          return path.includes('/threads') ? THREADS : PROJECTS
        },
        post: unsure,
        patch: vi.fn(),
      }),
    })
    failing.setEnabled(true)
    await failing.refresh()
    expect(await failing.changeSessionAsPerson(CHAT, { effort: 'high' })).toEqual({ ok: false, error: 'Orbit could not reach claude.ai. It may have changed anyway.' })
  })

  it("sends one session's changes one at a time, in the order they were picked", async () => {
    let release: () => void = () => {}
    let first = true
    const { s, posts } = await sessions(async () => {
      if (first) {
        first = false
        await new Promise<void>((r) => (release = r))
      }
      return { events: [] }
    })
    const a = s.changeSessionAsPerson(CHAT, { model: 'claude-sonnet-5-5' })
    const b = s.changeSessionAsPerson(CHAT, { effort: 'high' })
    await new Promise((r) => setTimeout(r, 0))
    expect(posts).toHaveLength(1)
    release()
    await Promise.all([a, b])
    expect(posts.map((p) => (p.body as { events: { request: { subtype: string } }[] }).events[0].request.subtype)).toEqual(['set_model', 'apply_flag_settings'])
  })

  it('changes nothing on a thread read as archived', async () => {
    const { s, posts } = await sessions()
    expect(await s.changeSessionAsPerson({ projectId: 'chan_live1', threadId: 'cmsg_d' }, { effort: 'high' })).toEqual({ ok: false, error: 'This thread or its project is archived on claude.ai, so it cannot change.' })
    expect(posts).toEqual([])
  })

  it('changes nothing while off, or for a conversation whose session was not read', async () => {
    const off = new ClaudeProjectsService({ makeReader: () => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }) })
    expect(await off.changeSessionAsPerson(CHAT, { effort: 'high' })).toEqual({ ok: false, error: CLAUDE_PROJECTS_OFF })
    await expect(off.sessionSettings(CHAT)).rejects.toThrow(CLAUDE_PROJECTS_OFF)
    const { s, posts } = await sessions()
    // cmsg_b's thread has no bound session; chan_other was never read.
    expect(await s.changeSessionAsPerson({ projectId: 'chan_live1', threadId: 'cmsg_b' }, { effort: 'high' })).toEqual({ ok: false, error: 'claude.ai has not named the session behind this thread yet.' })
    await expect(s.sessionSettings({ projectId: 'chan_other', threadId: null })).rejects.toThrow('claude.ai has not named the session behind this project chat yet.')
    expect(posts).toEqual([])
  })
})

describe('who can send', () => {
  /** Every source file under src/, by its path from the repo root. */
  function sources(dir = 'src'): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? sources(path) : /\.(ts|tsx|mts|cts)$/.test(name) ? [relative('.', path)] : []
    })
  }
  const using = (pattern: RegExp) => sources().filter((path) => pattern.test(readFileSync(path, 'utf8'))).sort()

  it("reaches sendAsPerson only from the window's send channel, and that channel only from the message box's own send", () => {
    // The service defines it; IPC's send channel is the one caller.
    expect(using(/\bsendAsPerson\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts'])
    expect(using(/orbit:claudeProjects:send\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts', 'src/preload/index.ts'])
    // In the window, only the conversation view calls the bridge's send, from its message box's Send and a message's Retry.
    expect(using(/claudeProjects\.send\(/)).toEqual(['src/renderer/thread/RemoteThreadView.tsx'])
    // The client's writes have the service as their only caller (housekeeping, agents and side sessions hold no client).
    expect(using(/\.post\(\s*`\/v1\/code/)).toEqual(['src/main/claudeProjects/service.ts'])
    expect(using(/new ClaudeAiClient\b/)).toEqual(['src/main/claudeProjects/service.ts'])
  })

  it("reaches resolveAsPerson only from the window's resolve channel, and that only from a person's Resolve, Reopen or Undo", () => {
    expect(using(/\bresolveAsPerson\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts'])
    expect(using(/orbit:claudeProjects:resolve\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts', 'src/preload/index.ts'])
    // In the window, only the resolve hook calls the bridge's resolve, from the click handlers it hands out.
    expect(using(/claudeProjects\.resolve\(/)).toEqual(['src/renderer/state/useThreadResolve.ts'])
    expect(using(/\.patch\(\s*`\/v1\/code/)).toEqual(['src/main/claudeProjects/service.ts'])
  })

  it("reaches changeSessionAsPerson only from the window's changeSession channel, and that only from a person's pick in a model or effort menu", () => {
    expect(using(/\bchangeSessionAsPerson\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts'])
    expect(using(/orbit:claudeProjects:changeSession\b/)).toEqual(['src/main/claudeProjects/service.ts', 'src/main/ipc.ts', 'src/preload/index.ts'])
    // In the window, only the session settings hook calls the bridge's changeSession, from the change it hands the
    // conversation view's model and effort menus.
    expect(using(/claudeProjects\.changeSession\(/)).toEqual(['src/renderer/state/useSessionSettings.ts'])
    // A claude.ai session's events (where its model, effort or a stop is sent) are posted only there.
    expect(using(/\.post\([^)]*\/events`/)).toEqual(['src/main/claudeProjects/service.ts'])
  })
})
