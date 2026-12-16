/**
 * Reads claude.ai's Claude Projects answers, which are untrusted: only the fields a list row shows are taken, a field of
 * the wrong type reads as absent, and an answer whose outline is wrong throws a sentence (ClaudeAiError). Shapes checked
 * 2026-12-16 on Claude Code 2.1.345 (docs/feasibility.md).
 */
import { isRecord } from '../../../shared/guards'
import {
  CLAUDE_PROJECT_THREAD_STATUSES,
  type ClaudeProject,
  type ClaudeProjectThread,
  type ClaudeProjectThreadStatus,
} from '../../../shared/claudeProjects'
import { ClaudeAiError } from './client'

/** The longest title kept; a title is one line. */
const TITLE_MAX = 200

const UNEXPECTED = (what: string) => new ClaudeAiError(`claude.ai sent ${what} in a form Orbit does not know; its interface may have changed.`)

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const bool = (v: unknown): boolean => v === true
/** claude.ai sends counts as strings (64-bit ints) or numbers. */
const count = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}

/** The projects in a `GET /v1/code/channels` answer (`{data: [...]}`); an entry without an id or name is skipped. */
export function parseProjects(body: unknown): ClaudeProject[] {
  const data = isRecord(body) ? body['data'] : undefined
  if (!Array.isArray(data)) throw UNEXPECTED('your Claude Projects')
  return data.flatMap((raw): ClaudeProject[] => {
    if (!isRecord(raw)) return []
    const id = str(raw['id'])
    const name = str(raw['name'])
    if (!id || !name) return []
    return [
      {
        id,
        name,
        topic: str(raw['topic']),
        archivedAt: str(raw['archived_at']),
        lastActivityAt: str(raw['last_activity_at']),
        hasUnread: bool(raw['has_unread']),
        coordinatorSessionId: str(raw['overview_session_id']),
      },
    ]
  })
}

/** A thread status as claude.ai names it, or 'unknown'. */
export function threadStatus(v: unknown): ClaudeProjectThreadStatus {
  return (CLAUDE_PROJECT_THREAD_STATUSES as readonly unknown[]).includes(v) ? (v as ClaudeProjectThreadStatus) : 'unknown'
}

/** The first non-empty line of `text`, cut to TITLE_MAX. */
export function firstLine(text: string | null): string | null {
  const line = text?.split('\n').find((l) => l.trim() !== '')?.trim()
  if (!line) return null
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line
}

/**
 * The threads in a `GET /v1/code/channels/{id}/threads` answer (`{sections: [{status, data}], truncated}`), with whether
 * it was cut short. A thread's status is its own `thread_status`, else its section's. Its title is its session's,
 * else the first line of its opening message; only that line of the message is kept.
 */
export function parseThreads(projectId: string, body: unknown): { threads: ClaudeProjectThread[]; truncated: boolean } {
  const sections = isRecord(body) ? body['sections'] : undefined
  if (!Array.isArray(sections)) throw UNEXPECTED("a project's threads")
  const threads = sections.flatMap((section): ClaudeProjectThread[] => {
    if (!isRecord(section) || !Array.isArray(section['data'])) return []
    return section['data'].flatMap((raw): ClaudeProjectThread[] => {
      if (!isRecord(raw)) return []
      const id = str(raw['id'])
      if (!id) return []
      const session = Array.isArray(raw['bound_sessions']) ? raw['bound_sessions'].find(isRecord) : undefined
      const title = firstLine(str(session?.['title'])) ?? firstLine(str(raw['thread_preview'])) ?? firstLine(str(raw['body'])) ?? 'Untitled thread'
      return [
        {
          id,
          projectId,
          title,
          status: threadStatus(raw['thread_status'] ?? section['status']),
          replyCount: count(raw['reply_count']),
          lastActivityAt: str(raw['last_reply_at']) ?? str(raw['created_at']),
          hasUnread: bool(raw['has_unread']),
          working: bool(raw['thread_any_session_working']),
          sessionId: str(session?.['id']),
        },
      ]
    })
  })
  return { threads, truncated: isRecord(body) && body['truncated'] === true }
}
