/**
 * claude.ai's Claude Projects API on api.anthropic.com, with Claude Code's borrowed sign-in (auth.ts): GETs for the
 * reads, and the few writes a person's own action makes: post (the service's send its only caller) and patch (its
 * resolve its only caller).
 * The API is unpublished and may change, so every answer is untrusted (parse.ts reads it) and every failure is a
 * ClaudeAiError with one sentence a person can read, never a token or what was sent.
 */
import { isRecord } from '../../../shared/guards'
import { type ClaudeAiCredentials, ClaudeAiSignInError, type ClaudeAiToken, type ClaudeAiTokens } from './auth'

const CLAUDE_AI_API = 'https://api.anthropic.com'

/**
 * A request that has not answered in this long is given up (a stalled connection, a sleep mid-request), so one hung
 * request cannot hold every later read. A network deadline, not a process start: AGENTS.md's rule is for those.
 */
const REQUEST_TIMEOUT_MS = 30_000

/**
 * A request that failed, with the HTTP status when there was one, and the `reason` of claude.ai's error answer
 * (`{type: "error", error: {type, message, reason}}`) when it gave one, such as `channel_archived`.
 */
export class ClaudeAiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly reason?: string,
    /** A write that may have landed all the same: it got no answer, or one Orbit could not read. */
    readonly unsure = false,
  ) {
    super(message)
    this.name = 'ClaudeAiError'
  }
}

/** The fetch the client calls: the global one by default, a stand-in in tests. */
export type Fetch = (
  url: string,
  init: { method: 'GET' | 'POST' | 'PATCH'; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>

/** A write's method and JSON body. */
type Write = { method: 'POST' | 'PATCH'; body: unknown }

export class ClaudeAiClient {
  constructor(
    private readonly tokens: ClaudeAiTokens,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
  ) {}

  /**
   * GETs `path` and gives its JSON body. A 401 has the token renewed once and the request sent again; a second refusal,
   * a missing sign-in, any other failure status, a network failure or a body that is not JSON rejects with a sentence.
   */
  get(path: string): Promise<unknown> {
    return this.request(path, null)
  }

  /**
   * POSTs `body` as JSON to `path` and gives the JSON answer, as get() does but for its failures, which say nothing is tried again. Sent
   * again only after a 401, which claude.ai did not accept: nothing else is ever resent here.
   */
  post(path: string, body: unknown): Promise<unknown> {
    return this.request(path, { method: 'POST', body })
  }

  /** PATCHes `body` as JSON to `path`, as post() does. */
  patch(path: string, body: unknown): Promise<unknown> {
    return this.request(path, { method: 'PATCH', body })
  }

  private async request(path: string, write: Write | null): Promise<unknown> {
    let creds = await this.credentials(false)
    let res = await this.send(path, creds, write)
    if (res.status === 401) {
      creds = await this.credentials(true, creds.token)
      res = await this.send(path, creds, write)
      if (res.status === 401) throw new ClaudeAiError('claude.ai refused your sign-in. Run `claude` to sign in again.', 401)
    }
    if (res.status < 200 || res.status >= 300) throw failure(res.status, write !== null, write ? await errorReason(res) : undefined)
    try {
      return await res.json()
    } catch {
      throw new ClaudeAiError('claude.ai sent an answer Orbit could not read.', res.status, undefined, write !== null)
    }
  }

  private async credentials(force: boolean, stale?: ClaudeAiToken): Promise<ClaudeAiCredentials> {
    try {
      return await this.tokens.get(force, stale)
    } catch (err) {
      if (err instanceof ClaudeAiSignInError) throw new ClaudeAiError(err.message)
      throw err
    }
  }

  private async send(path: string, creds: ClaudeAiCredentials, write: Write | null) {
    const headers: Record<string, string> = {
      authorization: creds.token.authorization(),
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'ccr-byoc-2025-07-29',
      'x-organization-uuid': creds.organizationUuid,
    }
    try {
      return await this.fetcher(`${CLAUDE_AI_API}${path}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(write ? { method: write.method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(write.body) } : { method: 'GET', headers }),
      })
    } catch {
      // A write that got no answer may still have landed: claude.ai's own idempotency (a message's client_message_id)
      // makes a person's Retry safe, so this only says what is known.
      if (write) throw new ClaudeAiError('Orbit could not reach claude.ai, so it cannot tell whether that went through.', undefined, undefined, true)
      throw new ClaudeAiError('Orbit could not reach claude.ai. It will try again.')
    }
  }
}

/**
 * A failure status in one sentence, with claude.ai's `reason` for it when it gave one. A read is tried again on its own
 * and says so; a write never is.
 */
function failure(status: number, write: boolean, reason?: string): ClaudeAiError {
  const again = write ? '' : ' It will try again.'
  const say = (message: string) => new ClaudeAiError(message, status, reason)
  if (status === 403) return say(write ? 'claude.ai did not allow it.' : 'claude.ai did not allow Orbit to read your Claude Projects.')
  if (status === 404) return say('claude.ai no longer has what Orbit asked for; its interface may have changed.')
  if (status === 429) return say(`claude.ai asked Orbit to slow down.${write ? ' Try again in a moment.' : again}`)
  if (status >= 500) return say(`claude.ai had a problem (${status}).${again}`)
  return say(`claude.ai turned down Orbit's request (${status}); its interface may have changed.`)
}

/** The `reason` of claude.ai's error answer, when the answer is one; any other answer gives none. */
async function errorReason(res: { json(): Promise<unknown> }): Promise<string | undefined> {
  try {
    const body: unknown = await res.json()
    const error = isRecord(body) ? body['error'] : undefined
    const reason = isRecord(error) ? error['reason'] : undefined
    return typeof reason === 'string' && /^[a-z_]{1,80}$/.test(reason) ? reason : undefined
  } catch {
    return undefined
  }
}
