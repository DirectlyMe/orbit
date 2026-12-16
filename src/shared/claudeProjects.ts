/**
 * Claude Projects (experimental): the user's claude.ai Projects, each a coordinator session and its threads, read from
 * claude.ai's unpublished API on Claude Code's sign-in. Always "Claude Project" in names: `claudeProjectsDir` and its
 * friends mean `~/.claude/projects`, which is something else.
 */
import { offUnlessOn } from './onOff'
import type { OutsideRow } from './types'

/** The setting that turns Claude Projects on. Off unless turned on: with it off Orbit sends nothing and reads no credential. */
export const CLAUDE_PROJECTS_ENABLED_KEY = 'claudeProjects.enabled'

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
}

/** Where Claude Projects stand: off, being read for the first time, read, or failed (with a sentence why). */
export type ClaudeProjectsStatus =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'ready'; projects: ClaudeProject[]; threads: ClaudeProjectThread[]; readAt: number; warning?: string }
  | { state: 'error'; error: string; projects: ClaudeProject[]; threads: ClaudeProjectThread[] }

/** claude.ai's page for a Claude Project, or for one of its threads. */
export const claudeProjectUrl = (projectId: string, threadId?: string): string =>
  `https://claude.ai/code/project/${encodeURIComponent(projectId)}${threadId ? `?thread=${encodeURIComponent(threadId)}` : ''}`

/** The board's id and card key for a project's coordinator or a thread: prefixed, so they never meet a tracked session's. */
const rowKey = (id: string): string => `claudeai:${id}`

const EPOCH = new Date(0).toISOString()
const newest = (...times: (string | null)[]): string =>
  times.reduce<string>((a, t) => (t !== null && Date.parse(t) > Date.parse(a) ? t : a), EPOCH)

type ThreadState = Pick<OutsideRow, 'needsYou' | 'waitingReason' | 'lastTurn' | 'processRunning' | 'markedDoneAt'>

/**
 * A thread's status as the row fields the board places by: failed waits on you with its turn failed (its card says
 * Failed), needs input waits on a question, resolved and archived are done as of `at`, and at work runs a turn.
 */
function threadState(t: ClaudeProjectThread, at: string): ThreadState {
  const idle: ThreadState = { needsYou: false, lastTurn: 'completed', processRunning: null, markedDoneAt: null }
  if (t.status === 'failed') return { ...idle, needsYou: true, lastTurn: 'failed' }
  if (t.status === 'needs_input') return { ...idle, needsYou: true, waitingReason: 'question' }
  if (t.status === 'resolved' || t.status === 'archived') return { ...idle, markedDoneAt: at }
  if (t.status === 'working' || t.working) return { ...idle, lastTurn: 'in_progress', processRunning: true }
  return idle
}

/**
 * The read Claude Projects as board rows, which the board places as it places any session: each live project is its
 * coordinator's card (named for the project), with its threads as side sessions. A thread that failed or needs input
 * is in Needs you, one at work is Working, a resolved or archived one is done (Previous work), and the rest are Recent
 * or Previous by age. Unread on claude.ai reads as new output. The rows are read-only (`remote`): they open on claude.ai.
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
        remote: { url: claudeProjectUrl(project.id) },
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
            remote: { url: claudeProjectUrl(project.id, t.id) },
          }
        }),
      ]
    })
}
