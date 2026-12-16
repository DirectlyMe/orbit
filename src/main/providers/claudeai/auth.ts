/**
 * The claude.ai sign-in Claude Projects calls carry: Claude Code's own, borrowed from the macOS Keychain item the CLI
 * keeps it in. The CLI owns the sign-in: Orbit takes the access token and organization id for its requests and gives
 * nothing back. It never reads the refresh token (the CLI refreshes under a lock and the refresh token rotates, so a
 * second refresher could sign the user out), never stores the token and never logs it. The same item holds every
 * connector's sign-in (`mcpOAuth`); only `claudeAiOauth`'s three fields are kept, and the rest is let go at once.
 *
 * An expired or refused token is renewed by the CLI: Orbit runs `claude auth status`, which starts no model turn, then
 * reads the item again, once.
 */
import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'
import { inspect } from 'node:util'
import { isRecord } from '../../../shared/guards'
import { claudeChildEnv, resolveClaudeBin } from '../claude/binary'

/** The Keychain generic password Claude Code keeps its sign-ins in (service; the account is the Mac user name). */
export const KEYCHAIN_SERVICE = 'Claude Code-credentials'

/** A token is renewed this long before it expires. */
export const REFRESH_MARGIN_MS = 5 * 60_000

/** Why no usable claude.ai token could be had, each a sentence a person can act on. */
export type SignInProblem = 'no-item' | 'denied' | 'not-claude-ai' | 'expired' | 'unreadable'

/** No usable claude.ai sign-in: `problem` says which way, the message says it in words. No token is ever attached. */
export class ClaudeAiSignInError extends Error {
  constructor(
    readonly problem: SignInProblem,
    message: string,
  ) {
    super(message)
    this.name = 'ClaudeAiSignInError'
  }
}

const NO_ITEM = 'Claude Code is not signed in on this Mac. Run `claude` and sign in to claude.ai.'
const DENIED = "Orbit was not allowed to read Claude Code's sign-in from the Keychain."
const NOT_CLAUDE_AI = 'Claude Code is signed in with an API key, not a claude.ai account, so Claude Projects cannot be read.'
const EXPIRED = 'Your claude.ai sign-in in Claude Code has expired and Claude Code could not renew it. Run `claude` to sign in again.'
const UNREADABLE = "Claude Code's sign-in in the Keychain is not in a form Orbit can read."

/** A bearer token that never prints: JSON, String() and console all show it redacted. */
export class ClaudeAiToken {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
  }

  /** The Authorization header's value. */
  authorization(): string {
    return `Bearer ${this.#value}`
  }

  toString(): string {
    return 'ClaudeAiToken(<redacted>)'
  }

  toJSON(): string {
    return this.toString()
  }

  [inspect.custom](): string {
    return this.toString()
  }
}

/** A token, the organization it acts in (sent as x-organization-uuid) and when it expires (ms since the epoch). */
export interface ClaudeAiCredentials {
  token: ClaudeAiToken
  organizationUuid: string
  expiresAt: number
}

/**
 * The three fields Orbit uses from the Keychain item's text, and nothing else: the rest (the refresh token, every
 * connector's sign-in) is never copied out of the parsed object, which is dropped on return.
 */
export function credentialsFromItem(text: string): ClaudeAiCredentials {
  let item: unknown
  try {
    item = JSON.parse(text)
  } catch {
    throw new ClaudeAiSignInError('unreadable', UNREADABLE)
  }
  if (!isRecord(item)) throw new ClaudeAiSignInError('unreadable', UNREADABLE)
  const oauth = item['claudeAiOauth']
  // An API-key or Console sign-in keeps no claude.ai OAuth entry.
  if (oauth === undefined || oauth === null) throw new ClaudeAiSignInError('not-claude-ai', NOT_CLAUDE_AI)
  if (!isRecord(oauth)) throw new ClaudeAiSignInError('unreadable', UNREADABLE)
  const { accessToken, expiresAt, organizationUuid } = oauth
  if (typeof accessToken !== 'string' || !accessToken) throw new ClaudeAiSignInError('not-claude-ai', NOT_CLAUDE_AI)
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw new ClaudeAiSignInError('unreadable', UNREADABLE)
  if (typeof organizationUuid !== 'string' || !organizationUuid) throw new ClaudeAiSignInError('unreadable', UNREADABLE)
  return { token: new ClaudeAiToken(accessToken), organizationUuid, expiresAt }
}

/** How a read of the Keychain item ended: its text, or why there is none. */
export type KeychainRead = { ok: true; text: string } | { ok: false; problem: 'no-item' | 'denied' }

/** `security`'s exit status when no item matches (errSecItemNotFound). */
const SECURITY_NOT_FOUND = 44

/**
 * Reads the item with macOS's `security` tool. Claude Code writes the item with the same tool, so it is already on the
 * item's access list and macOS does not ask; a person who removed it from the list is asked, and Deny reads as
 * 'denied'. The text goes straight to credentialsFromItem and is never kept.
 */
export function readKeychainItem(account: string = userInfo().username): Promise<KeychainRead> {
  return new Promise((resolve) => {
    execFile('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (!err) return resolve({ ok: true, text: out })
      resolve({ ok: false, problem: (err as { code?: unknown }).code === SECURITY_NOT_FOUND ? 'no-item' : 'denied' })
    })
  })
}

/**
 * Has the CLI renew its sign-in when it needs to: `claude auth status` checks the sign-in, which renews an expired
 * access token under the CLI's own lock, and starts no model turn. Resolves however it ends: the read after it says
 * whether a fresh token came of it. Waits on the process, not a clock (AGENTS.md).
 */
export async function renewWithCli(): Promise<void> {
  const bin = await resolveClaudeBin().catch(() => null)
  if (!bin) return
  await new Promise<void>((resolve) => {
    execFile(bin, ['auth', 'status', '--json'], { encoding: 'utf8', env: claudeChildEnv() }, () => resolve())
  })
}

/** Where the client gets its credentials. */
export interface ClaudeAiTokens {
  /**
   * The kept credentials, or new ones when `force` (after the API refused `stale`): renewed only while `stale` is still
   * the kept token, so calls refused together share one renewal. Rejects with ClaudeAiSignInError.
   */
  get(force?: boolean, stale?: ClaudeAiToken): Promise<ClaudeAiCredentials>
}

/** What the token source reads with: the Keychain and the CLI by default, stand-ins in tests. */
export interface ClaudeAiTokenDeps {
  read?: () => Promise<KeychainRead>
  renew?: () => Promise<void>
  now?: () => number
}

/**
 * Claude Code's claude.ai credentials, kept in memory only, until REFRESH_MARGIN_MS before they expire. A read that
 * finds them expired, or a get(true) after the API refused the kept token, has the CLI renew them and reads once more;
 * still expired (or refused again) after that is 'expired'. Calls made while a read is under way share it.
 */
export class ClaudeAiTokenSource implements ClaudeAiTokens {
  private cached: ClaudeAiCredentials | null = null
  private fetching: Promise<ClaudeAiCredentials> | null = null
  private readonly read: () => Promise<KeychainRead>
  private readonly renew: () => Promise<void>
  private readonly now: () => number

  constructor(deps: ClaudeAiTokenDeps = {}) {
    this.read = deps.read ?? (() => readKeychainItem())
    this.renew = deps.renew ?? renewWithCli
    this.now = deps.now ?? Date.now
  }

  get(force = false, stale?: ClaudeAiToken): Promise<ClaudeAiCredentials> {
    const kept = this.cached && this.fresh(this.cached) ? this.cached : null
    if (kept && (!force || (stale !== undefined && kept.token !== stale))) return Promise.resolve(kept)
    if (this.fetching) return this.fetching
    const refused = force ? (stale ?? this.cached?.token ?? null) : null
    const fetching = this.fetch(refused).finally(() => {
      if (this.fetching === fetching) this.fetching = null
    })
    this.fetching = fetching
    return fetching
  }

  private fresh(c: ClaudeAiCredentials): boolean {
    return c.expiresAt - this.now() > REFRESH_MARGIN_MS
  }

  /** One read; then, when it is about to expire or is the token the API refused, one renewal by the CLI and one more read. */
  private async fetch(refused: ClaudeAiToken | null): Promise<ClaudeAiCredentials> {
    this.cached = null
    let next = refused ? null : await this.readOnce()
    if (!next || !this.fresh(next)) {
      await this.renew()
      next = await this.readOnce()
      if (!this.fresh(next) || (refused && sameToken(next.token, refused))) throw new ClaudeAiSignInError('expired', EXPIRED)
    }
    this.cached = next
    return next
  }

  private async readOnce(): Promise<ClaudeAiCredentials> {
    const read = await this.read()
    if (!read.ok) throw new ClaudeAiSignInError(read.problem, read.problem === 'no-item' ? NO_ITEM : DENIED)
    return credentialsFromItem(read.text)
  }
}

/** Whether two tokens carry the same value (compared through their headers, so neither value leaves its token). */
const sameToken = (a: ClaudeAiToken, b: ClaudeAiToken): boolean => a.authorization() === b.authorization()
