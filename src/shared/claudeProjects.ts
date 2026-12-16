/**
 * Claude Projects (experimental): the user's claude.ai Projects, each a coordinator session and its threads, read from
 * claude.ai's unpublished API on Claude Code's sign-in. Always "Claude Project" in names: `claudeProjectsDir` and its
 * friends mean `~/.claude/projects`, which is something else.
 */
import { offUnlessOn } from './onOff'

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
