/**
 * Claude Projects (experimental): the user's claude.ai Projects, each a coordinator session and its threads, read from
 * claude.ai's unpublished API on Claude Code's sign-in. Always "Claude Project" in names: `claudeProjectsDir` and its
 * friends mean `~/.claude/projects`, which is something else.
 */
import { sessionCardKey } from './board'
import { msFromIso } from './dates'
import { offUnlessOn } from './onOff'
import { joinParagraphs } from './text'
import { withFiles, type ThreadItem } from './thread'
import type { OutsideRow, StatusKind } from './types'

/** How often what Orbit shows of Claude Projects is read again while it shows: a minute, well under claude.ai's own app. */
export const CLAUDE_PROJECTS_POLL_MS = 60_000
/** How soon a read that failed is tried again while what it reads shows. */
export const CLAUDE_PROJECTS_RETRY_MS = 10_000
/**
 * How often a conversation is read while an answer to what the person sent there is expected: Claude answered 1.5 to 3.6
 * seconds after a send in the live checks (2026-12-17), so a 2 second pace shows an answer within about 2 seconds of
 * claude.ai having it. No faster: one read every 2 seconds for one conversation stays well under claude.ai's own app.
 */
export const CLAUDE_PROJECTS_QUICK_MS = 2_000
/**
 * The longest a conversation is read at the quick pace after one send: an answer that takes longer shows at the usual
 * pace. Two minutes holds a thread's longer work in sight without reading quickly for ever.
 */
export const CLAUDE_PROJECTS_QUICK_FOR_MS = 120_000

/** The setting that turns Claude Projects on. Off unless turned on: with it off Orbit sends nothing and reads no credential. */
export const CLAUDE_PROJECTS_ENABLED_KEY = 'claudeProjects.enabled'

/** What a read of claude.ai answers while Claude Projects is off. */
export const CLAUDE_PROJECTS_OFF = 'Claude Projects is off. Turn it on in Settings › Experimental.'

/** Whether the stored setting turns Claude Projects on. */
export const claudeProjectsOn = offUnlessOn

/** A thread's status as claude.ai names it; one Orbit does not know is kept as 'unknown'. */
export const CLAUDE_PROJECT_THREAD_STATUSES = ['needs_input', 'failed', 'working', 'idle', 'resolved', 'archived'] as const
export type ClaudeProjectThreadStatus = (typeof CLAUDE_PROJECT_THREAD_STATUSES)[number] | 'unknown'

/** A Claude Project as a list row shows it. Times are ISO strings as claude.ai gives them, or null. */
export interface ClaudeProject {
  /** `chan_…` */
  id: string
  name: string
  topic: string | null
  /** When it was archived, or null while it is live. */
  archivedAt: string | null
  lastActivityAt: string | null
  hasUnread: boolean
  /** The project's coordinator session (`cse_…`), or null when claude.ai names none. */
  coordinatorSessionId: string | null
  /** The native ref of the Claude Code session on this Mac that runs its coordinator; absent when none does. */
  localRef?: string
}

/** A thread of a Claude Project as a list row shows it. */
export interface ClaudeProjectThread {
  /** `cmsg_…` */
  id: string
  projectId: string
  /** Its session's title, else the first line of its opening message. */
  title: string
  status: ClaudeProjectThreadStatus
  replyCount: number
  lastActivityAt: string | null
  hasUnread: boolean
  /** Whether a session of the thread is working now. */
  working: boolean
  /** The thread's session (`cse_…`), or null when none is bound. */
  sessionId: string | null
  /** What its session is doing or last did, as one line (claude.ai's current step); null when it says nothing. */
  latestLine: string | null
  /** The GitHub pull requests the thread linked, each once, in the order claude.ai lists them. */
  pullRequests: ClaudeProjectPullRequest[]
  /**
   * The native ref of the Claude Code session on this Mac that runs it (one the Claude app started for the thread);
   * absent when none does.
   */
  localRef?: string
}

/** A pull request a thread opened: its GitHub page and number. claude.ai's thread list gives no state for it. */
export interface ClaudeProjectPullRequest {
  url: string
  number: number
}

/** An artifact of a Claude Project, as its artifacts list gives it; times are ISO strings or null. */
export interface ClaudeProjectArtifact {
  title: string
  /** Its page on claude.ai. */
  url: string
  updatedAt: string | null
}

/** Where Claude Projects stand: off, being read for the first time, read, or failed (with a sentence why). */
export type ClaudeProjectsStatus =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'ready'; projects: ClaudeProject[]; threads: ClaudeProjectThread[]; warning?: string }
  | { state: 'error'; error: string; projects: ClaudeProject[]; threads: ClaudeProjectThread[] }

/** A Claude Project's conversation: its project chat (the coordinator's, `threadId` null) or one of its threads. */
export interface ClaudeProjectConversationRef {
  projectId: string
  threadId: string | null
}

/** One of a Claude Project's threads. */
export type ClaudeProjectThreadRef = ClaudeProjectConversationRef & { threadId: string }

/**
 * One message of a conversation as claude.ai shows it: a person's (`person`) or Claude's. `links` are what Claude
 * attached (a pull request, a doc); `files` are the names of attached files. Claude.ai's own notices (status checklists,
 * session joins, widgets) are not messages.
 */
export interface ClaudeProjectMessage {
  id: string
  from: 'person' | 'claude'
  text: string
  at: string | null
  links: { title: string; url: string }[]
  files: string[]
}

/** The longest message Orbit sends to a Claude Project, in characters: claude.ai publishes no limit of its own. */
export const CLAUDE_PROJECT_MESSAGE_MAX = 20_000
/** What a message over CLAUDE_PROJECT_MESSAGE_MAX is told. */
export const CLAUDE_PROJECT_MESSAGE_TOO_LONG = `A message can be at most ${CLAUDE_PROJECT_MESSAGE_MAX.toLocaleString('en-US')} characters.`

/**
 * A refusal the person can act on, as claude.ai names it: the project is archived (`channel_archived`), the plan lets
 * Claude do no work in Projects (`channel_disabled_by_plan`), or the organization turned Projects off
 * (`projects_unavailable`).
 */
export type ClaudeProjectRefusal = 'archived' | 'plan' | 'unavailable'

/**
 * How sending a person's message went: claude.ai accepted it (`message` is it as the conversation will show it;
 * `deduplicated` when it already had it, from an earlier try of the same id), or it was not sent, with one sentence why
 * (`unsure`: no answer could be read, so it may have landed; sending it again with the same id is safe). A reply that
 * claude.ai put somewhere other than its thread is `strayed`, naming where it went: it exists there, so it is never sent
 * again.
 */
export type ClaudeProjectSendResult =
  | { ok: true; message: ClaudeProjectMessage; deduplicated: boolean }
  | { ok: false; error: string; refusal?: ClaudeProjectRefusal; unsure?: boolean; strayed?: ClaudeProjectConversationRef }

/**
 * claude.ai's notice after a thread is resolved or reopened, in its own words (`undo_notice`: "Thread resolved", "Undo",
 * "Thread reopened"): what to say, the label of the action that undoes it, and what to say once that is done.
 */
export interface ClaudeProjectUndoNotice {
  text: string
  undoLabel: string
  undoneText: string | null
}

/** How resolving or reopening a thread went: done (with claude.ai's notice, when it sent one), or not, with why. */
export type ClaudeProjectResolveResult = { ok: true; notice: ClaudeProjectUndoNotice | null } | { ok: false; error: string }

/**
 * The model and effort of the claude.ai session behind a conversation (the project chat's coordinator, or a thread's own
 * session), as `GET /v1/sessions/{id}` names them: what its next turn runs on (`model`, `effort`), and the model that
 * answered last (`answeredBy`, null before any turn). Model ids are claude.ai's, which may carry a context suffix
 * (`claude-opus-5-5[1m]`); null where it names none.
 */
export interface ClaudeProjectSessionSettings {
  model: string | null
  effort: string | null
  answeredBy: string | null
}

/** A change of a conversation's session: its model, or its effort. One at a time, as a person picks it. */
export type ClaudeProjectSessionChange = { model: string } | { effort: string }

/**
 * How changing a session's model or effort went: claude.ai took it (`settings` as read just after, null when that read
 * failed), or not, with one sentence why.
 */
export type ClaudeProjectSessionChangeResult = { ok: true; settings: ClaudeProjectSessionSettings | null } | { ok: false; error: string }

/** A claude.ai model id without its context suffix (`claude-opus-5-5[1m]` → `claude-opus-5-5`): Orbit's catalog id. */
export const baseModelId = (id: string): string => id.replace(/\[[^\]]*\]$/, '')

/** A page of a conversation, oldest first: the most recent messages, or those before `cursor`; `earlier` reads further back. */
export interface ClaudeProjectConversation {
  messages: ClaudeProjectMessage[]
  /** The cursor for the messages before these, or null at the conversation's start. */
  earlier: string | null
  /**
   * A thread's: whether a session of it is working now, and what it is on (claude.ai's current step, one line; null when
   * it says nothing). The project chat's reads say neither: claude.ai's timeline does not tell whether the coordinator works.
   */
  working?: boolean
  step?: string | null
}

/** Escapes the characters that would end a Markdown link's text early. */
const linkText = (s: string): string => s.replace(/[[\]\\]/g, (c) => `\\${c}`)

/** A conversation's messages as the thread view's items: Claude's links follow its words, one per line. */
export function conversationItems(messages: readonly ClaudeProjectMessage[]): ThreadItem[] {
  return messages.map((m): ThreadItem => {
    if (m.from === 'person') return { kind: 'user', id: m.id, text: m.text, at: m.at, ...withFiles(m.files) }
    const links = m.links.map((l) => `- [${linkText(l.title)}](<${l.url}>)`).join('\n')
    return { kind: 'assistant', id: m.id, text: joinParagraphs(m.text, links), at: m.at, ...withFiles(m.files) }
  })
}

/**
 * The messages of two reads together, oldest first, each once: a newer read's copy of a message wins. Times are
 * claude.ai's ISO strings; a message without one keeps its place after those with one. A message the newer read has
 * unchanged stays the same object, and when nothing was added or changed `older` itself comes back, so a poll that
 * found nothing new renders nothing again.
 */
export function mergeMessages(older: readonly ClaudeProjectMessage[], newer: readonly ClaudeProjectMessage[]): ClaudeProjectMessage[] {
  const byId = new Map(older.map((m) => [m.id, m]))
  let changed = false
  for (const m of newer) {
    const had = byId.get(m.id)
    if (had && JSON.stringify(had) === JSON.stringify(m)) continue
    byId.set(m.id, m)
    changed = true
  }
  const merged = [...byId.values()].map((m) => ({ m, t: msFromIso(m.at) ?? Infinity }))
  merged.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
  if (!changed && merged.every(({ m }, i) => m === older[i])) return older as ClaudeProjectMessage[]
  return merged.map(({ m }) => m)
}

/** claude.ai's page for a Claude Project, or for one of its threads. */
export const claudeProjectUrl = ({ projectId, threadId }: ClaudeProjectConversationRef): string =>
  `https://claude.ai/code/project/${encodeURIComponent(projectId)}${threadId ? `?thread=${encodeURIComponent(threadId)}` : ''}`

/** The board's id and card key for a project's coordinator or a thread: prefixed, so they never meet a tracked session's. */
const rowKey = (id: string): string => `claudeai:${id}`

/** The board row (and card key) of a conversation: its project's card for the project chat, else its thread's. */
export const claudeProjectRowId = ({ projectId, threadId }: ClaudeProjectConversationRef): string => rowKey(threadId ?? projectId)

const EPOCH = new Date(0).toISOString()
const localKey = (localRef: string | undefined): { local?: string } => (localRef ? { local: sessionCardKey('claude', localRef) } : {})
const newest = (...times: (string | null)[]): string =>
  times.reduce<string>((a, t) => (t !== null && Date.parse(t) > Date.parse(a) ? t : a), EPOCH)

type ThreadState = Pick<OutsideRow, 'needsYou' | 'waitingReason' | 'lastTurn' | 'processRunning' | 'markedDoneAt'>

/**
 * A thread's status as the row fields the board places by: failed waits on you with its turn failed (its card says
 * Failed), needs input waits on a question, resolved and archived are done as of `at`, and at work runs a turn.
 */
function threadState(t: ClaudeProjectThread, at: string): ThreadState {
  const idle: ThreadState = { needsYou: false, lastTurn: 'completed', processRunning: null, markedDoneAt: null }
  const status = effectiveStatus(t)
  if (status === 'failed') return { ...idle, needsYou: true, lastTurn: 'failed' }
  if (status === 'needs_input') return { ...idle, needsYou: true, waitingReason: 'question' }
  if (status === 'resolved' || status === 'archived') return { ...idle, markedDoneAt: at }
  if (status === 'working') return { ...idle, lastTurn: 'in_progress', processRunning: true }
  return idle
}

/** A thread's status as Orbit shows it, on the board and in its project's panel: an idle one whose session is at work is working. */
const effectiveStatus = (t: ClaudeProjectThread): ClaudeProjectThreadStatus => ((t.status === 'idle' || t.status === 'unknown') && t.working ? 'working' : t.status)

/**
 * The read Claude Projects as board rows, which the board places as it places any session: each live project is its
 * coordinator's card (named for the project), with its threads as side sessions. A thread that failed or needs input
 * is in Needs you, one at work is Working, a resolved or archived one is done (Previous work), and the rest are Recent
 * or Previous by age. Unread on claude.ai reads as new output. The rows are read-only (`remote`): they open in Orbit's read-only view of
 * their conversation, and their out-arrow on claude.ai.
 * None while off or before the first read.
 */
export function claudeProjectRows(status: ClaudeProjectsStatus): OutsideRow[] {
  if (status.state !== 'ready' && status.state !== 'error') return []
  const threadsOf = new Map<string, ClaudeProjectThread[]>()
  for (const t of status.threads) threadsOf.set(t.projectId, [...(threadsOf.get(t.projectId) ?? []), t])
  const base = {
    kind: 'outside' as const,
    provider: 'claude' as const,
    sync: null,
    folder: null,
    extraFolders: [],
    recordActivityAt: null,
    opensIn: null,
    resumeCommand: null,
  }
  return status.projects
    .filter((p) => p.archivedAt === null)
    .flatMap((project): OutsideRow[] => {
      const threads = threadsOf.get(project.id) ?? []
      const coordinatorAt = newest(project.lastActivityAt, ...threads.map((t) => t.lastActivityAt))
      const coordinator: OutsideRow = {
        ...base,
        id: rowKey(project.id),
        cardKey: rowKey(project.id),
        title: project.name,
        firstMessage: project.topic ?? '',
        lastActivityAt: coordinatorAt,
        lastTurn: 'completed',
        processRunning: null,
        needsYou: false,
        seenAt: project.hasUnread ? null : coordinatorAt,
        markedDoneAt: null,
        parentId: null,
        remote: { conversation: { projectId: project.id, threadId: null }, projectName: project.name, ...localKey(project.localRef) },
      }
      return [
        coordinator,
        ...threads.map((t): OutsideRow => {
          // A thread claude.ai gives no time keeps its project's own, which its siblings' activity does not move.
          const at = t.lastActivityAt ?? project.lastActivityAt ?? EPOCH
          return {
            ...base,
            ...threadState(t, at),
            id: rowKey(t.id),
            cardKey: rowKey(t.id),
            title: t.title,
            firstMessage: '',
            lastActivityAt: at,
            seenAt: t.hasUnread ? null : at,
            parentId: coordinator.id,
            remote: { conversation: { projectId: project.id, threadId: t.id }, projectName: project.name, ...localKey(t.localRef) },
          }
        }),
      ]
    })
}

/** A group of a project's threads in its side panel, as claude.ai groups them by status. */
export interface ClaudeProjectThreadGroup {
  label: string
  /** The board status whose icon and color its threads show. */
  look: StatusKind
  /** Shown folded until opened: threads that are over. */
  folded: boolean
  threads: ClaudeProjectThread[]
}

/**
 * claude.ai's thread sections in the order its own panel shows them, under Orbit's words. Failed shares Needs you with
 * needs input, as the board places both; a status Orbit does not know sits with Idle. claude.ai's API has no section for
 * Claude Desktop's Ready for review (checked 2026-12-17: needs_input, failed, working, idle, resolved, archived), so
 * there is none here.
 */
const THREAD_GROUPS: { label: string; look: StatusKind; folded: boolean; statuses: ClaudeProjectThreadStatus[] }[] = [
  { label: 'Needs you', look: 'needs_you', folded: false, statuses: ['needs_input', 'failed'] },
  { label: 'Working', look: 'working', folded: false, statuses: ['working'] },
  { label: 'Idle', look: 'ready', folded: false, statuses: ['idle', 'unknown'] },
  { label: 'Resolved', look: 'done', folded: true, statuses: ['resolved'] },
  { label: 'Archived', look: 'done', folded: true, statuses: ['archived'] },
]


/**
 * One project's threads grouped for its side panel, each group in claude.ai's own order, empty groups left out. With a
 * `query`, only threads whose title holds it (ignoring case and the spaces around it).
 */
export function claudeProjectThreadGroups(threads: readonly ClaudeProjectThread[], projectId: string, query = ''): ClaudeProjectThreadGroup[] {
  const q = query.trim().toLowerCase()
  const mine = threads.filter((t) => t.projectId === projectId && (!q || t.title.toLowerCase().includes(q)))
  return THREAD_GROUPS.map(({ statuses, ...group }) => ({ ...group, threads: mine.filter((t) => statuses.includes(effectiveStatus(t))) })).filter(
    (g) => g.threads.length > 0,
  )
}
