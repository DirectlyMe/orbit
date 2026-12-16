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
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { isRecord } from '../../../shared/guards'
import { SECURITY_BIN, SECURITY_NOT_FOUND } from '../../openrouter/keychain'
import { claudeChildEnv, resolveClaudeBin } from '../claude/binary'
import { BearerToken, REFRESH_MARGIN_MS } from '../tokens'

/**
 * The Keychain generic password (service; the account is the Mac user name) Claude Code keeps its sign-ins in for the
 * config folder `env` names: `Claude Code-credentials`, and with CLAUDE_CONFIG_DIR set, that name followed by `-` and the
 * first 8 hex digits of the SHA-256 of CLAUDE_CONFIG_DIR exactly as written (no trailing slash or `.` taken off).
 * Checked on Claude Code 2.1.345 by giving the CLI an item under each name and reading `claude auth status`.
 */
export function keychainService(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['CLAUDE_CONFIG_DIR']
  return dir ? `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}` : 'Claude Code-credentials'
}

export { REFRESH_MARGIN_MS }

/** Why no usable claude.ai token could be had, each a sentence a person can act on. */
type SignInProblem = 'no-item' | 'denied' | 'locked' | 'not-claude-ai' | 'expired' | 'refused' | 'unreadable'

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
const LOCKED = "Orbit could not read Claude Code's sign-in because the Keychain is locked."
const REFUSED = 'claude.ai refused the sign-in Claude Code holds. Run `claude` to sign in again.'
const NOT_CLAUDE_AI = 'Claude Code is signed in with an API key, not a claude.ai account, so Claude Projects cannot be read.'
const EXPIRED = 'Your claude.ai sign-in in Claude Code has expired and Claude Code could not renew it. Run `claude` to sign in again.'
const UNREADABLE = "Claude Code's sign-in in the Keychain is not in a form Orbit can read."

/** Claude Code's claude.ai bearer token, which never prints. */
export class ClaudeAiToken extends BearerToken {
  constructor(value: string) {
    super(value, 'ClaudeAiToken')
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
export type KeychainRead = { ok: true; text: string } | { ok: false; problem: 'no-item' | 'denied' | 'locked' | 'unreadable'; code?: number }

/**
 * What `security`'s exit status (the low byte of the OSStatus) says went wrong: errSecItemNotFound (44), the person
 * denying access (errSecAuthFailed 51, errSecUserCanceled 128), a locked Keychain (errSecInteractionNotAllowed 36).
 */
export function keychainProblem(code: unknown): { problem: 'no-item' | 'denied' | 'locked' | 'unreadable'; code?: number } {
  if (code === SECURITY_NOT_FOUND) return { problem: 'no-item' }
  if (code === 51 || code === 128) return { problem: 'denied' }
  if (code === 36) return { problem: 'locked' }
  return typeof code === 'number' ? { problem: 'unreadable', code } : { problem: 'unreadable' }
}

/**
 * Reads the item with macOS's `security` tool. Claude Code writes the item with the same tool, so it is already on the
 * item's access list and macOS does not ask; a person who removed it from the list is asked, and Deny reads as
 * 'denied'. The text goes straight to credentialsFromItem and is never kept.
 */
function readKeychainItem(account: string = userInfo().username): Promise<KeychainRead> {
  return new Promise((resolve) => {
    execFile(SECURITY_BIN, ['find-generic-password', '-s', keychainService(), '-a', account, '-w'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (!err) return resolve({ ok: true, text: out })
      resolve({ ok: false, ...keychainProblem((err as { code?: unknown }).code) })
    })
  })
}

/**
 * Has the CLI renew its sign-in when it needs to: `claude auth status` checks the sign-in, which renews an expired
 * access token under the CLI's own lock, and starts no model turn. Resolves however it ends: the read after it says
 * whether a fresh token came of it. Waits on the process, not a clock (AGENTS.md).
 */
async function renewWithCli(): Promise<void> {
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
interface ClaudeAiTokenDeps {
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
  /** The token renewal was last tried for and that came back unchanged short of expiring. */
  private renewedFor: ClaudeAiToken | null = null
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
    if (kept && (!force || (stale !== undefined && !sameToken(kept.token, stale)))) return Promise.resolve(kept)
    if (this.fetching) return this.fetching
    const refused = force ? (stale ?? this.cached?.token ?? null) : null
    const fetching = this.fetch(refused).finally(() => {
      if (this.fetching === fetching) this.fetching = null
    })
    this.fetching = fetching
    return fetching
  }

  /** Usable without renewing: outside REFRESH_MARGIN_MS of expiring, or not yet expired once renewal was tried for it. */
  private fresh(c: ClaudeAiCredentials): boolean {
    const left = c.expiresAt - this.now()
    return left > REFRESH_MARGIN_MS || (left > 0 && this.renewedFor !== null && sameToken(this.renewedFor, c.token))
  }

  /** One read; then, when it is about to expire or is the token the API refused, one renewal by the CLI and one more read. */
  private async fetch(refused: ClaudeAiToken | null): Promise<ClaudeAiCredentials> {
    this.cached = null
    let next = refused ? null : await this.readOnce()
    if (!next || !this.fresh(next)) {
      await this.renew()
      next = await this.readOnce()
      if (refused && sameToken(next.token, refused)) throw new ClaudeAiSignInError('refused', REFUSED)
      if (next.expiresAt <= this.now()) throw new ClaudeAiSignInError('expired', EXPIRED)
      // The CLI may leave a token that has not expired yet as it is: it is used until it expires, renewal not tried again.
      if (!this.fresh(next)) this.renewedFor = next.token
    }
    this.cached = next
    return next
  }

  private async readOnce(): Promise<ClaudeAiCredentials> {
    const read = await this.read()
    if (!read.ok) throw new ClaudeAiSignInError(read.problem, keychainMessage(read))
    return credentialsFromItem(read.text)
  }
}

/** Whether two tokens carry the same value (compared through their headers, so neither value leaves its token). */
const sameToken = (a: ClaudeAiToken, b: ClaudeAiToken): boolean => a.authorization() === b.authorization()

/** A failed Keychain read in one sentence. */
function keychainMessage(read: Extract<KeychainRead, { ok: false }>): string {
  if (read.problem === 'no-item') return NO_ITEM
  if (read.problem === 'denied') return DENIED
  if (read.problem === 'locked') return LOCKED
  return read.code === undefined ? "Orbit could not read Claude Code's sign-in from the Keychain." : `Orbit could not read Claude Code's sign-in from the Keychain (security exited ${read.code}).`
}
