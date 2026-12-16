/**
 * Reads claude.ai's Claude Projects answers, which are untrusted: only the fields a list row shows are taken, a field of
 * the wrong type reads as absent, and an answer whose outline is wrong throws a sentence (ClaudeAiError). Shapes checked
 * 2026-12-16 on Claude Code 2.1.345 (docs/feasibility.md).
 */
import { isRecord, trimmedText } from '../../../shared/guards'
import { firstLine, oneLine } from '../../../shared/text'
import { httpUrl } from '../../../shared/urls'
import {
  CLAUDE_PROJECT_THREAD_STATUSES,
  mergeMessages,
  type ClaudeProjectConversation,
  type ClaudeProjectMessage,
  type ClaudeProject,
  type ClaudeProjectThread,
  type ClaudeProjectThreadStatus,
} from '../../../shared/claudeProjects'
import { ClaudeAiError } from './client'

const UNEXPECTED = (what: string) => new ClaudeAiError(`claude.ai sent ${what} in a form Orbit does not know; its interface may have changed.`)

const str = trimmedText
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
        lastActivityAt: str(raw['last_activity_at']) ?? str(raw['created_at']),
        hasUnread: bool(raw['has_unread']),
        coordinatorSessionId: str(raw['overview_session_id']),
      },
    ]
  })
}

/** A thread status as claude.ai names it, or 'unknown'. */
function threadStatus(v: unknown): ClaudeProjectThreadStatus {
  return (CLAUDE_PROJECT_THREAD_STATUSES as readonly unknown[]).includes(v) ? (v as ClaudeProjectThreadStatus) : 'unknown'
}

/** The first line of `text` with anything on it, as one line of at most 200 characters; null when none has. */
const titleLine = (text: string | null): string | null => {
  const line = text === null ? null : firstLine(text)
  return line === null ? null : oneLine(line)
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
      const title = titleLine(str(session?.['title'])) ?? titleLine(str(raw['thread_preview'])) ?? titleLine(str(raw['body'])) ?? 'Untitled thread'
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

/** The name of each file entry (`{filename}` or `{path}`) in a list, skipping the rest. */
function fileNames(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((f) => {
    const name = isRecord(f) ? (str(f['filename']) ?? str(f['path'])) : null
    return name ? [name] : []
  })
}

/**
 * A page of a conversation: a `GET /v1/code/channels/{id}/timeline` answer (the project chat, newest first) or a
 * `GET /v1/code/channels/{id}/threads/{id}?newest_first=true` one (the thread's opening message, then its newest
 * replies), as `{data: [...], next_cursor}`. Messages come out oldest first. claude.ai's notices (`server_notice`: status
 * checklists, session joins, widgets) are left out, and so is a message with nothing to show. A person wrote a message
 * with `author_account_id`; Claude wrote the rest. Of what Claude attached, http(s) links (a pull request, a doc) are
 * kept as links and files by name (any other link is dropped); a person's attachments by name.
 */
export function parseConversation(body: unknown): ClaudeProjectConversation {
  const data = isRecord(body) ? body['data'] : undefined
  if (!Array.isArray(data)) throw UNEXPECTED('a conversation')
  const messages = data.flatMap((raw): ClaudeProjectMessage[] => {
    if (!isRecord(raw) || raw['server_notice'] === true) return []
    const id = str(raw['id'])
    if (!id) return []
    const text = typeof raw['body'] === 'string' ? raw['body'].trim() : ''
    const outputs = Array.isArray(raw['attached_outputs']) ? raw['attached_outputs'].filter(isRecord) : []
    const links = outputs.flatMap((o) => {
      const url = httpUrl(o['href'])
      return url ? [{ title: str(o['filename']) ?? url.href, url: url.href }] : []
    })
    // A file output claude.ai serves at a web address is already a link.
    const files = [...fileNames(raw['attachments']), ...fileNames(outputs.filter((o) => o['kind'] === 'file' && !httpUrl(o['href'])))]
    if (!text && links.length === 0 && files.length === 0) return []
    return [{ id, from: str(raw['author_account_id']) ? 'person' : 'claude', text, at: str(raw['created_at']), links, files }]
  })
  return { messages: mergeMessages([], messages), earlier: isRecord(body) ? str(body['next_cursor']) : null }
}
