// @vitest-environment node
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  ClaudeAiSignInError,
  ClaudeAiToken,
  ClaudeAiTokenSource,
  credentialsFromItem,
  keychainProblem,
  keychainService,
  type KeychainRead,
  REFRESH_MARGIN_MS,
} from '../../../../src/main/providers/claudeai/auth'

const NOW = 1_800_000_000_000
const ORG = '11111111-2222-3333-4444-555555555555'
const SECRET = 'sk-ant-oat01-stand-in-access'
const REFRESH = 'sk-ant-ort01-stand-in-refresh'

/** A stand-in for the Keychain item's text: the claude.ai entry and a connector's sign-in beside it. */
function item(access: string, expiresAt: number): string {
  return JSON.stringify({
    claudeAiOauth: { accessToken: access, refreshToken: REFRESH, expiresAt, organizationUuid: ORG, scopes: ['user:inference'] },
    mcpOAuth: { linear: { accessToken: 'connector-secret' } },
  })
}

const reads = (...texts: KeychainRead[]) => {
  const queue = [...texts]
  let count = 0
  return {
    read: async () => {
      count++
      const next = queue.shift()
      if (!next) throw new Error('read more often than expected')
      return next
    },
    get count() {
      return count
    },
  }
}

const ok = (text: string): KeychainRead => ({ ok: true, text })

async function problemOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (err) {
    expect(err).toBeInstanceOf(ClaudeAiSignInError)
    expect(String((err as Error).message)).not.toContain(SECRET)
    return (err as ClaudeAiSignInError).problem
  }
  throw new Error('did not reject')
}

describe('credentialsFromItem', () => {
  it('keeps only the access token, its expiry and the organization', () => {
    const c = credentialsFromItem(item(SECRET, NOW + 3_600_000))
    expect(Object.keys(c).sort()).toEqual(['expiresAt', 'organizationUuid', 'token'])
    expect(c).toMatchObject({ organizationUuid: ORG, expiresAt: NOW + 3_600_000 })
    expect(c.token.authorization()).toBe(`Bearer ${SECRET}`)
    const printed = JSON.stringify(c) + inspect(c) + String(c.token)
    for (const secret of [SECRET, REFRESH, 'connector-secret']) expect(printed).not.toContain(secret)
  })

  it('reads an item with no claude.ai entry as an API-key sign-in', () => {
    expect(() => credentialsFromItem(JSON.stringify({ mcpOAuth: {} }))).toThrow(expect.objectContaining({ problem: 'not-claude-ai' }))
  })

  it('reads text that is not the expected JSON as unreadable', () => {
    expect(() => credentialsFromItem('not json')).toThrow(expect.objectContaining({ problem: 'unreadable' }))
    expect(() => credentialsFromItem(JSON.stringify({ claudeAiOauth: { accessToken: SECRET } }))).toThrow(expect.objectContaining({ problem: 'unreadable' }))
  })
})

describe('keychainService', () => {
  it("names the item as Claude Code does for its config folder, CLAUDE_CONFIG_DIR hashed exactly as written", () => {
    expect(keychainService({})).toBe('Claude Code-credentials')
    expect(keychainService({ CLAUDE_CONFIG_DIR: '' })).toBe('Claude Code-credentials')
    expect(keychainService({ CLAUDE_CONFIG_DIR: '/Users/me/.claude-work' })).toBe('Claude Code-credentials-1e91dd84')
    expect(keychainService({ CLAUDE_CONFIG_DIR: '/Users/me/.claude-work/' })).toBe('Claude Code-credentials-d3ebdfac')
  })
})

describe('ClaudeAiTokenSource', () => {
  it('reads once and keeps the credentials while they are fresh', async () => {
    const r = reads(ok(item(SECRET, NOW + 3_600_000)))
    let renewed = 0
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => void renewed++, now: () => NOW })
    const [a, b] = await Promise.all([source.get(), source.get()])
    expect(a).toBe(b)
    expect(await source.get()).toBe(a)
    expect(r.count).toBe(1)
    expect(renewed).toBe(0)
  })

  it('has the CLI renew an expired token, then reads it again, never refreshing itself', async () => {
    const r = reads(ok(item('old', NOW + REFRESH_MARGIN_MS - 1)), ok(item(SECRET, NOW + 3_600_000)))
    let renewed = 0
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => void renewed++, now: () => NOW })
    const c = await source.get()
    expect(c.token.authorization()).toBe(`Bearer ${SECRET}`)
    expect(renewed).toBe(1)
    expect(r.count).toBe(2)
  })

  it('says expired when the CLI could not renew it', async () => {
    const r = reads(ok(item('old', NOW - 1)), ok(item('old', NOW - 1)))
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => {}, now: () => NOW })
    expect(await problemOf(source.get())).toBe('expired')
  })

  it('renews a refused token once, shared by the calls refused together', async () => {
    const r = reads(ok(item('refused', NOW + 3_600_000)), ok(item(SECRET, NOW + 3_600_000)))
    let renewed = 0
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => void renewed++, now: () => NOW })
    const first = await source.get()
    const [a, b] = await Promise.all([source.get(true, first.token), source.get(true, first.token)])
    expect(a).toBe(b)
    expect(a.token.authorization()).toBe(`Bearer ${SECRET}`)
    expect(renewed).toBe(1)
    // A token refused after another call already replaced it gets the replacement, with no renewal.
    expect(await source.get(true, first.token)).toBe(a)
    expect(renewed).toBe(1)
  })

  it('says refused, not expired, when the CLI hands back the same refused token', async () => {
    const r = reads(ok(item(SECRET, NOW + 3_600_000)), ok(item(SECRET, NOW + 3_600_000)))
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => {}, now: () => NOW })
    const first = await source.get()
    expect(await problemOf(source.get(true, first.token))).toBe('refused')
  })

  it('uses a token near expiry that the CLI left as it was, without asking the CLI again', async () => {
    const r = reads(ok(item(SECRET, NOW + 60_000)), ok(item(SECRET, NOW + 60_000)))
    let renewed = 0
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => void renewed++, now: () => NOW })
    const c = await source.get()
    expect(c.token.authorization()).toBe(`Bearer ${SECRET}`)
    expect(await source.get()).toBe(c)
    expect(renewed).toBe(1)
    expect(r.count).toBe(2)
  })

  it('renews a refused token even when the kept one was read again with the same value', async () => {
    const r = reads(ok(item('refused', NOW + 3_600_000)), ok(item(SECRET, NOW + 3_600_000)))
    let renewed = 0
    const source = new ClaudeAiTokenSource({ read: r.read, renew: async () => void renewed++, now: () => NOW })
    await source.get()
    const c = await source.get(true, new ClaudeAiToken('refused'))
    expect(c.token.authorization()).toBe(`Bearer ${SECRET}`)
    expect(renewed).toBe(1)
  })

  it('gives a distinct reason for each missing sign-in', async () => {
    const no = new ClaudeAiTokenSource({ read: async () => ({ ok: false, problem: 'no-item' }), renew: async () => {}, now: () => NOW })
    const denied = new ClaudeAiTokenSource({ read: async () => ({ ok: false, problem: 'denied' }), renew: async () => {}, now: () => NOW })
    const apiKey = new ClaudeAiTokenSource({ read: async () => ok(JSON.stringify({})), renew: async () => {}, now: () => NOW })
    expect(await problemOf(no.get())).toBe('no-item')
    expect(await problemOf(denied.get())).toBe('denied')
    expect(await problemOf(apiKey.get())).toBe('not-claude-ai')
  })

  it("reads security's exit status as the problem it names", () => {
    expect(keychainProblem(44)).toEqual({ problem: 'no-item' })
    expect(keychainProblem(51)).toEqual({ problem: 'denied' })
    expect(keychainProblem(128)).toEqual({ problem: 'denied' })
    expect(keychainProblem(36)).toEqual({ problem: 'locked' })
    expect(keychainProblem(1)).toEqual({ problem: 'unreadable', code: 1 })
    expect(keychainProblem('ENOENT')).toEqual({ problem: 'unreadable' })
  })

  it('never shows the token in its redacted forms', () => {
    const token = new ClaudeAiToken(SECRET)
    expect(`${token} ${JSON.stringify({ token })} ${inspect(token)}`).not.toContain(SECRET)
  })
})
