/**
 * Reads claude.ai's Claude Projects answers, which are untrusted: only the fields a list row shows are taken, a field of
 * the wrong type reads as absent, and an answer whose outline is wrong throws a sentence (ClaudeAiError). Shapes checked
 * 2026-12-16 on Claude Code 2.1.345 (docs/feasibility.md).
 */
import { msFromIso } from '../../../shared/dates'
import { isRecord, trimmedText } from '../../../shared/guards'
import { firstLine, oneLine } from '../../../shared/text'
import { artifactUrl, httpUrl } from '../../../shared/urls'
import {
  CLAUDE_PROJECT_THREAD_STATUSES,
  mergeMessages,
  type ClaudeProjectArtifact,
  type ClaudeProjectConversation,
  type ClaudeProjectPullRequest,
  type ClaudeProjectMessage,
  type ClaudeProject,
  type ClaudeProjectSessionSettings,
  type ClaudeProjectThread,
  type ClaudeProjectThreadStatus,
  type ClaudeProjectUndoNotice,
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

/** What a session (one of a thread's bound or linked sessions) is on, as one line: claude.ai's current step, or null. */
const sessionStep = (session: unknown): string | null => (isRecord(session) ? titleLine(str(session['current_step'])) : null)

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
          latestLine: sessionStep(session),
          pullRequests: pullRequests(raw['attached_outputs']),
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

/** A GitHub pull request page (`https://github.com/<owner>/<repo>/pull/<n>`): its number, else null. */
const PULL_PATH = /^(\/[^/]+\/[^/]+\/pull\/(\d{1,9}))\/?$/
function pullRequest(href: unknown): ClaudeProjectPullRequest | null {
  const url = httpUrl(href)
  const m = url && url.protocol === 'https:' && url.hostname === 'github.com' ? PULL_PATH.exec(url.pathname) : null
  // The page itself, so one PR linked with a trailing slash, a query or a fragment counts once.
  return m ? { url: `https://github.com${m[1]}`, number: Number(m[2]) } : null
}

/** The pull requests among a thread's attached outputs, each once, in the order they came. */
function pullRequests(outputs: unknown): ClaudeProjectPullRequest[] {
  if (!Array.isArray(outputs)) return []
  const seen = new Set<string>()
  return outputs.flatMap((o) => {
    const pr = isRecord(o) && o['kind'] === 'link' ? pullRequest(o['href']) : null
    if (!pr || seen.has(pr.url)) return []
    seen.add(pr.url)
    return [pr]
  })
}

/**
 * The artifacts in a `GET /v1/code/channels/{id}/artifacts` answer (`{data: [{title, url, updated_at}], total,
 * truncated}`), newest first, each page once. One without a title or an artifact page on claude.ai is skipped.
 */
export function parseArtifacts(body: unknown): ClaudeProjectArtifact[] {
  const data = isRecord(body) ? body['data'] : undefined
  if (!Array.isArray(data)) throw UNEXPECTED("a project's artifacts")
  const artifacts = data.flatMap((raw): ClaudeProjectArtifact[] => {
    if (!isRecord(raw)) return []
    const title = titleLine(str(raw['title']))
    const url = artifactUrl(raw['url'])
    return title && url ? [{ title, url, updatedAt: str(raw['updated_at']) }] : []
  })
  const at = (a: ClaudeProjectArtifact) => msFromIso(a.updatedAt) ?? -Infinity
  // Newest first, then each page once: the newest of an artifact listed twice.
  const seen = new Set<string>()
  return artifacts.sort((a, b) => at(b) - at(a)).filter((a) => !seen.has(a.url) && seen.add(a.url))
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
export function parseConversation(body: unknown, thread = false): ClaudeProjectConversation {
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
  const page = { messages: mergeMessages([], messages), earlier: isRecord(body) ? str(body['next_cursor']) : null }
  if (!thread) return page
  // A thread's opening message carries whether a session of the thread works (thread_any_session_working, as its row in
  // the thread list does); its bound sessions, or the read's linked sessions, carry the step it is on. In the project
  // chat's timeline each message carries its own thread's, not the coordinator's, so the chat's say nothing.
  const rows = data.filter(isRecord)
  const working = rows.some((r) => bool(r['thread_any_session_working']))
  const sessions = [...rows.flatMap((r) => (Array.isArray(r['bound_sessions']) ? r['bound_sessions'] : [])), ...(isRecord(body) && Array.isArray(body['linked_sessions']) ? body['linked_sessions'] : [])]
  const step = working ? (sessions.map(sessionStep).find((l) => l !== null) ?? null) : null
  return { ...page, working, step }
}

/**
 * The notice in claude.ai's answer to `PATCH /v1/code/channels/{id}/threads/{id}` (`{message, undo_notice}`, checked
 * live 2026-12-17), or null when it sends none or one without its text.
 */
export function parseUndoNotice(body: unknown): ClaudeProjectUndoNotice | null {
  const notice = isRecord(body) ? body['undo_notice'] : undefined
  if (!isRecord(notice)) return null
  const text = titleLine(str(notice['text']))
  return text === null ? null : { text, undoLabel: titleLine(str(notice['undo_label'])) ?? 'Undo', undoneText: titleLine(str(notice['undone_text'])) }
}

/** claude.ai's answer to a sent message (`{message_id, thread_root_id, created_at, seq, deduplicated}`), as Orbit uses it. */
export interface SentMessage {
  messageId: string
  /** The thread it landed in, by its root message; null for the project chat (a top-level message is its own root). */
  threadId: string | null
  at: string | null
  deduplicated: boolean
}

/** Reads the answer to `POST /v1/code/channels/{id}/messages`; one without its ids throws a sentence. */
export function parseSent(body: unknown): SentMessage {
  const messageId = isRecord(body) ? str(body['message_id']) : null
  const threadRootId = isRecord(body) ? str(body['thread_root_id']) : null
  if (!isRecord(body) || !messageId || !threadRootId) throw UNEXPECTED('its answer to your message')
  return { messageId, threadId: threadRootId === messageId ? null : threadRootId, at: str(body['created_at']), deduplicated: bool(body['deduplicated']) }
}

/**
 * The model and effort in a `GET /v1/sessions/{id}` answer (checked live 2026-12-17): `session_context.model` and
 * `.effort_level` (what the next turn runs on; a change takes effect there at once), else `configured_model` (what the
 * session started on), and `external_metadata.last_served_model` (what answered last). An answer that is not a record
 * throws a sentence.
 */
export function parseSessionSettings(body: unknown): ClaudeProjectSessionSettings {
  if (!isRecord(body)) throw UNEXPECTED('a session')
  const context = isRecord(body['session_context']) ? body['session_context'] : {}
  const meta = isRecord(body['external_metadata']) ? body['external_metadata'] : {}
  return {
    model: str(context['model']) ?? str(body['configured_model']),
    effort: str(context['effort_level']),
    answeredBy: str(meta['last_served_model']),
  }
}
