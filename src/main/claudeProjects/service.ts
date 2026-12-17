/**
 * Claude Projects (experimental): the user's claude.ai Projects, their coordinators and their threads, read by polling
 * while the setting is on. With it off nothing is sent and no credential is read: the client, and the sign-in it holds,
 * exist only while it is on. It reads once when turned on, then every CLAUDE_PROJECTS_POLL_MS while something in Orbit watches it
 * (watch()). A failure keeps what was last read, says why in one sentence, and the next read recovers on its own.
 */
import {
  CLAUDE_PROJECTS_ENABLED_KEY,
  CLAUDE_PROJECTS_OFF,
  CLAUDE_PROJECTS_POLL_MS,
  CLAUDE_PROJECTS_RETRY_MS,
  claudeProjectsOn,
  type ClaudeProject,
  type ClaudeProjectArtifact,
  type ClaudeProjectConversation,
  type ClaudeProjectConversationRef,
  type ClaudeProjectThread,
  type ClaudeProjectsStatus,
} from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import { ClaudeAiTokenSource } from '../providers/claudeai/auth'
import { ClaudeAiClient } from '../providers/claudeai/client'
import { parseArtifacts, parseConversation, parseProjects, parseThreads } from '../providers/claudeai/parse'

/** How many messages a conversation read asks for: the newest page, then each page further back. */
const CONVERSATION_PAGE = 50

/** The few calls the service makes, so tests can stand in for claude.ai. */
interface ClaudeProjectsReader {
  get(path: string): Promise<unknown>
}

interface ClaudeProjectsServiceDeps {
  /** Whether this launch may reach claude.ai at all (reachesOutside); when not, the setting reads as off. Default: yes. */
  allowed?: boolean
  /** The stored value of a setting; follow() reads CLAUDE_PROJECTS_ENABLED_KEY with it. */
  getSetting?: (key: string) => string | null
  /** A reader with its own sign-in, made each time the setting turns on. Default: claude.ai on Claude Code's sign-in. */
  makeReader?: () => ClaudeProjectsReader
  /** Hears every change of status(). */
  onChange?: (status: ClaudeProjectsStatus) => void
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
  now?: () => number
}

export class ClaudeProjectsService {
  private current: ClaudeProjectsStatus = { state: 'off' }
  private reader: ClaudeProjectsReader | null = null
  /** The read under way and the reader it uses: shared only while that reader is still the current one. */
  private reading: { reader: ClaudeProjectsReader; promise: Promise<void> } | null = null
  /** The windows that show Claude Projects (by their contents' id). */
  private readonly watchers = new Set<number>()
  private timer: unknown = null
  /** When the last read started, or ended if it failed: what a watch measures CLAUDE_PROJECTS_POLL_MS (or CLAUDE_PROJECTS_RETRY_MS) from. */
  private triedAt = -Infinity
  /** By claude.ai session (`cse_…`), the native ref of the Claude Code session on this Mac that runs it (setLocalSessions). */
  private local: ReadonlyMap<string, string> = new Map()
  private readonly makeReader: () => ClaudeProjectsReader
  private readonly now: () => number

  constructor(private readonly deps: ClaudeProjectsServiceDeps = {}) {
    this.makeReader = deps.makeReader ?? (() => new ClaudeAiClient(new ClaudeAiTokenSource()))
    this.now = deps.now ?? Date.now
  }

  /** What was read, each project and thread naming the local session that runs it (localRef) when there is one. */
  status(): ClaudeProjectsStatus {
    const c = this.current
    if ((c.state !== 'ready' && c.state !== 'error') || this.local.size === 0) return c
    const localRef = (id: string | null): { localRef?: string } => {
      const ref = id ? this.local.get(id) : undefined
      return ref ? { localRef: ref } : {}
    }
    return {
      ...c,
      projects: c.projects.map((p) => ({ ...p, ...localRef(p.coordinatorSessionId) })),
      threads: c.threads.map((t) => ({ ...t, ...localRef(t.sessionId) })),
    }
  }

  /**
   * The Claude Code sessions on this Mac that run a claude.ai session, as a scan of the Claude app's records read them
   * (by `cse_…` id, each one's native ref). A change is heard (onChange) once something has been read.
   */
  setLocalSessions(local: ReadonlyMap<string, string>): void {
    if (local.size === this.local.size && [...local].every(([id, ref]) => this.local.get(id) === ref)) return
    this.local = local
    if (this.current.state === 'ready' || this.current.state === 'error') this.deps.onChange?.(this.status())
  }

  /** Turns on or off as the stored setting (and whether this launch may reach claude.ai) says. */
  follow(): void {
    this.setEnabled(this.deps.allowed !== false && claudeProjectsOn(this.deps.getSetting?.(CLAUDE_PROJECTS_ENABLED_KEY) ?? null))
  }

  /** A setting was written: the Claude Projects one is followed. */
  onSettingChanged(key: string): void {
    if (key === CLAUDE_PROJECTS_ENABLED_KEY) this.follow()
  }

  /** Follows the setting: on reads at once (and polls while watched); off stops, forgets the sign-in and what was read. */
  setEnabled(on: boolean): void {
    if (on === (this.reader !== null)) return
    if (!on) {
      this.reader = null
      this.stopTimer()
      this.set({ state: 'off' })
      return
    }
    this.reader = this.makeReader()
    this.set({ state: 'loading' })
    this.syncTimer()
    void this.refresh()
  }

  /**
   * A window shows Claude Projects: they are read every CLAUDE_PROJECTS_POLL_MS until it unwatches (or closeAll), and at once when the
   * last read failed over CLAUDE_PROJECTS_RETRY_MS ago or is older than CLAUDE_PROJECTS_POLL_MS (a board shown again after a while). Watching again from one window is one watch.
   */
  watch(owner: number): void {
    this.watchers.add(owner)
    this.syncTimer()
    // Shown again after a failed read, the board reads sooner than the poll, but not on every show (Try again asks at once);
    // while it stays in view, a failed read is tried again with the poll.
    const due = this.current.state === 'error' ? CLAUDE_PROJECTS_RETRY_MS : CLAUDE_PROJECTS_POLL_MS
    if (this.now() - this.triedAt >= due) void this.refresh()
  }

  unwatch(owner: number): void {
    if (this.watchers.delete(owner)) this.syncTimer()
  }

  /** The page went (reloaded, crashed or closed) without unwatching: its watches end, as the thread views' do. */
  closeAll(): void {
    this.watchers.clear()
    this.syncTimer()
  }

  /** Reads the projects and their threads once (a read under way is shared). Does nothing while off. */
  refresh(): Promise<void> {
    const reader = this.reader
    if (!reader) return Promise.resolve()
    if (this.reading?.reader === reader) return this.reading.promise
    this.triedAt = this.now()
    const promise = this.read(reader).finally(() => {
      if (this.reading?.promise === promise) this.reading = null
    })
    this.reading = { reader, promise }
    return promise
  }

  /**
   * Reads one page of a conversation now: the newest messages, or those before `cursor`. Nothing of it is kept here or
   * written anywhere: the window that shows it holds it while it is open. Rejects with a sentence while off.
   */
  async conversation(ref: ClaudeProjectConversationRef, cursor: string | null): Promise<ClaudeProjectConversation> {
    const reader = this.onReader()
    const project = encodeURIComponent(ref.projectId)
    const page = `limit=${CONVERSATION_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    const path = ref.threadId
      ? `/v1/code/channels/${project}/threads/${encodeURIComponent(ref.threadId)}?${page}&newest_first=true`
      : `/v1/code/channels/${project}/timeline?${page}`
    return parseConversation(await reader.get(path))
  }

  /** Reads a project's artifacts now, newest first. Kept nowhere, as a conversation is. Rejects with a sentence while off. */
  async artifacts(projectId: string): Promise<ClaudeProjectArtifact[]> {
    const reader = this.onReader()
    return parseArtifacts(await reader.get(`/v1/code/channels/${encodeURIComponent(projectId)}/artifacts`))
  }

  /** The reader, or a rejection with a sentence while off. */
  private onReader(): ClaudeProjectsReader {
    if (!this.reader) throw new Error(CLAUDE_PROJECTS_OFF)
    return this.reader
  }

  private async read(reader: ClaudeProjectsReader): Promise<void> {
    try {
      const projects = parseProjects(await reader.get('/v1/code/channels?scope=all'))
      const live = projects.filter((p) => p.archivedAt === null)
      // One project whose threads cannot be read leaves out only its own threads, with a warning naming it.
      const reads = await Promise.allSettled(live.map(async (p) => parseThreads(p.id, await reader.get(`/v1/code/channels/${encodeURIComponent(p.id)}/threads`))))
      if (reader !== this.reader) return // Turned off (or off and on) meanwhile: this read is stale.
      const threads: ClaudeProjectThread[] = reads.flatMap((r) => (r.status === 'fulfilled' ? r.value.threads : []))
      const failed = live.filter((_, i) => reads[i]?.status === 'rejected')
      const cut = live.filter((_, i) => { const r = reads[i]; return r?.status === 'fulfilled' && r.value.truncated })
      const warnings = [
        ...(failed.length > 0 ? [`The threads of ${names(failed)} could not be read: ${errorMessage((reads.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)}`] : []),
        ...(cut.length > 0 ? [`Some threads of ${names(cut)} were left out: claude.ai sent only the most recent.`] : []),
      ]
      this.set({ state: 'ready', projects, threads, ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}) })
    } catch (err) {
      if (reader !== this.reader) return
      this.triedAt = this.now()
      const last = this.current.state === 'ready' || this.current.state === 'error' ? this.current : { projects: [], threads: [] }
      this.set({ state: 'error', error: errorMessage(err), projects: last.projects, threads: last.threads })
    }
  }

  private syncTimer(): void {
    const want = this.reader !== null && this.watchers.size > 0
    if (want && this.timer === null) {
      this.timer = (this.deps.setInterval ?? setInterval)(() => void this.refresh(), CLAUDE_PROJECTS_POLL_MS)
    } else if (!want) this.stopTimer()
  }

  private stopTimer(): void {
    if (this.timer === null) return
    ;(this.deps.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer)
    this.timer = null
  }

  private set(next: ClaudeProjectsStatus): void {
    this.current = next
    this.deps.onChange?.(this.status())
  }
}

const names = (projects: ClaudeProject[]): string => projects.map((p) => p.name).join(', ')

