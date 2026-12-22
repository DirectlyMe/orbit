import { sessionFromKey, sessionKey } from '../shared/thread'
import type { OutsideRow } from '../shared/types'
import type { SessionRef } from '../shared/thread'
import type { ClaudeProjectConversationRef } from '../shared/claudeProjects'

/** Where the tabs sit: a strip across the top or a rail down the left. */
export type Layout = 'top' | 'left'

/** How the navigation's tabs read, in either layout: their names, or only their icons (the name in a tooltip). */
export type NavLabels = 'text' | 'icons'

/** How wide a session's thread reads: the reading measure, or the window's width less a gutter on each side. */
export type ThreadWidth = 'standard' | 'wide'

/**
 * What the content area shows: the board, Tasks, Agents, Sites, Shifts (with the run whose brief shows there, when one
 * is), one board session's thread, or a Claude Project's conversation (project chat or thread).
 */
export type View =
  | { kind: 'board' }
  | { kind: 'for-you' }
  | { kind: 'agents' }
  | { kind: 'sites' }
  | { kind: 'shifts'; runId?: string }
  | { kind: 'session'; ref: SessionRef }
  | { kind: 'plugin'; plugin: string }
  | { kind: 'claude-project'; ref: ClaudeProjectConversationRef }

export const BOARD: View = { kind: 'board' }
export const FOR_YOU: View = { kind: 'for-you' }
export const AGENTS: View = { kind: 'agents' }
export const SITES: View = { kind: 'sites' }
export const SHIFTS: View = { kind: 'shifts' }
/** Shifts with one run's brief showing. */
export const shiftRunView = (runId: string): View => ({ kind: 'shifts', runId })
/**
 * Whether a view keeps a composer on its bottom edge. Every kind must answer, so a new tab decides where the usage
 * figures go: beside its composer, or on a row of their own under it (UsageCorner).
 */
export function hasComposer(view: View): boolean {
  switch (view.kind) {
    case 'board':
    case 'session':
    case 'for-you':
      return true
    case 'agents':
    case 'sites':
    case 'plugin':
    case 'claude-project':
      return false
    case 'shifts':
      // The add box, docked as Home's is; a run's brief has none.
      return !view.runId
  }
}
export const sessionView = (ref: SessionRef): View => ({ kind: 'session', ref })
export const claudeProjectView = (ref: ClaudeProjectConversationRef): View => ({ kind: 'claude-project', ref })

export function rowView(row: Pick<OutsideRow, 'kind' | 'id' | 'remote'>) {
  return row.remote ? claudeProjectView(row.remote.conversation) : sessionView({ type: row.kind, id: row.id })
}

const PLUGIN_PREFIX = 'plugin:'
const SESSION_PREFIX = 'session:'
const SHIFT_PREFIX = 'shifts:'
const CLAUDE_PROJECT_PREFIX = 'claude-project:'

/** A session started by voice, as its thread takes it up: the words it started with, whose answer voice awaits. */
export interface VoiceStart {
  said: string
}

/**
 * A view as one string: 'board', 'for-you', 'agents', 'sites', 'shifts', 'shifts:<run id>',
 * 'session:<outside|run>:<id>', or 'claude-project:<project id>[:<thread id>]'. The 'ui.selected' setting and the tab
 * values use it.
 */
export function viewKey(view: View): string {
  if (view.kind === 'plugin') return PLUGIN_PREFIX + view.plugin
  if (view.kind === 'session') return SESSION_PREFIX + sessionKey(view.ref)
  if (view.kind === 'claude-project') return CLAUDE_PROJECT_PREFIX + [view.ref.projectId, view.ref.threadId].filter(Boolean).join(':')
  if (view.kind === 'shifts' && view.runId) return SHIFT_PREFIX + view.runId
  return view.kind
}

/** The view a key names; no key, 'board', or a key that names nothing (one stored by an older version) is the board. */
export function viewFromKey(key: string | null | undefined): View {
  if (!key || key === 'board') return BOARD
  if (key === 'for-you') return FOR_YOU
  if (key === 'agents') return AGENTS
  if (key === 'sites') return SITES
  if (key === 'shifts') return SHIFTS
  if (key.startsWith(PLUGIN_PREFIX)) {
    const plugin = key.slice(PLUGIN_PREFIX.length)
    return /^\d+:\d+:[a-z][a-z0-9-]*$/.test(plugin) ? { kind: 'plugin', plugin } : BOARD
  }
  if (key.startsWith(SHIFT_PREFIX)) return key.length > SHIFT_PREFIX.length ? shiftRunView(key.slice(SHIFT_PREFIX.length)) : SHIFTS
  if (key.startsWith(SESSION_PREFIX)) {
    const ref = sessionFromKey(key.slice(SESSION_PREFIX.length))
    return ref ? sessionView(ref) : BOARD
  }
  if (key.startsWith(CLAUDE_PROJECT_PREFIX)) {
    const [projectId, threadId, ...rest] = key.slice(CLAUDE_PROJECT_PREFIX.length).split(':')
    return projectId && rest.length === 0 ? claudeProjectView({ projectId, threadId: threadId || null }) : BOARD
  }
  return BOARD
}
