/**
 * claude.ai's Claude Projects API, read-only: every request is a GET on api.anthropic.com with Claude Code's borrowed
 * sign-in (auth.ts). The API is unpublished and may change, so every answer is untrusted (parse.ts reads it) and every
 * failure is a ClaudeAiError with one sentence a person can read, never a token.
 */
import { type ClaudeAiCredentials, ClaudeAiSignInError, type ClaudeAiToken, type ClaudeAiTokens } from './auth'

const CLAUDE_AI_API = 'https://api.anthropic.com'

/**
 * A request that has not answered in this long is given up (a stalled connection, a sleep mid-request), so one hung
 * request cannot hold every later read. A network deadline, not a process start: AGENTS.md's rule is for those.
 */
const REQUEST_TIMEOUT_MS = 30_000

/** A request that failed, with the HTTP status when there was one. */
export class ClaudeAiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'ClaudeAiError'
  }
}

/** The fetch the client calls: the global one by default, a stand-in in tests. */
export type Fetch = (url: string, init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>

export class ClaudeAiClient {
  constructor(
    private readonly tokens: ClaudeAiTokens,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
  ) {}

  /**
   * GETs `path` and gives its JSON body. A 401 has the token renewed once and the request sent again; a second refusal,
   * a missing sign-in, any other failure status, a network failure or a body that is not JSON rejects with a sentence.
   */
  async get(path: string): Promise<unknown> {
    let creds = await this.credentials(false)
    let res = await this.send(path, creds)
    if (res.status === 401) {
      creds = await this.credentials(true, creds.token)
      res = await this.send(path, creds)
      if (res.status === 401) throw new ClaudeAiError('claude.ai refused your sign-in. Run `claude` to sign in again.', 401)
    }
    if (res.status < 200 || res.status >= 300) throw failure(res.status)
    try {
      return await res.json()
    } catch {
      throw new ClaudeAiError('claude.ai sent an answer Orbit could not read.', res.status)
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

  private async send(path: string, creds: ClaudeAiCredentials) {
    try {
      return await this.fetcher(`${CLAUDE_AI_API}${path}`, {
        method: 'GET',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          authorization: creds.token.authorization(),
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'ccr-byoc-2025-07-29',
          'x-organization-uuid': creds.organizationUuid,
        },
      })
    } catch {
      throw new ClaudeAiError('Orbit could not reach claude.ai. It will try again.')
    }
  }
}

/** A failure status in one sentence. */
function failure(status: number): ClaudeAiError {
  if (status === 403) return new ClaudeAiError('claude.ai did not allow Orbit to read your Claude Projects.', status)
  if (status === 404) return new ClaudeAiError('claude.ai no longer has what Orbit asked for; its interface may have changed.', status)
  if (status === 429) return new ClaudeAiError('claude.ai asked Orbit to slow down. It will try again.', status)
  if (status >= 500) return new ClaudeAiError(`claude.ai had a problem (${status}). It will try again.`, status)
  return new ClaudeAiError(`claude.ai turned down Orbit's request (${status}); its interface may have changed.`, status)
}
