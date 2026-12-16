/**
 * Claude Projects (experimental): the user's claude.ai Projects, their coordinators and their threads, read by polling
 * while the setting is on. With it off nothing is sent and no credential is read: the client, and the sign-in it holds,
 * exist only while it is on. It reads once when turned on, then every POLL_MS while something in Orbit watches it
 * (watch()). A failure keeps what was last read, says why in one sentence, and the next read recovers on its own.
 */
import { CLAUDE_PROJECTS_ENABLED_KEY, claudeProjectsOn, type ClaudeProject, type ClaudeProjectThread, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import { ClaudeAiTokenSource } from '../providers/claudeai/auth'
import { ClaudeAiClient } from '../providers/claudeai/client'
import { parseProjects, parseThreads } from '../providers/claudeai/parse'

/** How often a watched list is read again: a minute, well under what claude.ai's own web app asks. */
export const POLL_MS = 60_000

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
  private reading: Promise<void> | null = null
  private watchers = 0
  private timer: unknown = null
  private readonly makeReader: () => ClaudeProjectsReader
  private readonly now: () => number

  constructor(private readonly deps: ClaudeProjectsServiceDeps = {}) {
    this.makeReader = deps.makeReader ?? (() => new ClaudeAiClient(new ClaudeAiTokenSource()))
    this.now = deps.now ?? Date.now
  }

  status(): ClaudeProjectsStatus {
    return this.current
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

  /** Something shows Claude Projects: they are read every POLL_MS until the returned call says it no longer does. */
  watch(): () => void {
    this.watchers++
    this.syncTimer()
    let watching = true
    return () => {
      if (!watching) return
      watching = false
      this.watchers--
      this.syncTimer()
    }
  }

  /** Reads the projects and their threads once (a read under way is shared). Does nothing while off. */
  refresh(): Promise<void> {
    if (!this.reader) return Promise.resolve()
    if (this.reading) return this.reading
    const reader = this.reader
    const reading = this.read(reader).finally(() => {
      if (this.reading === reading) this.reading = null
    })
    this.reading = reading
    return reading
  }

  private async read(reader: ClaudeProjectsReader): Promise<void> {
    try {
      const projects = parseProjects(await reader.get('/v1/code/channels?scope=all'))
      const live = projects.filter((p) => p.archivedAt === null)
      const reads = await Promise.all(live.map(async (p) => parseThreads(p.id, await reader.get(`/v1/code/channels/${encodeURIComponent(p.id)}/threads`))))
      if (reader !== this.reader) return // Turned off (or off and on) meanwhile: this read is stale.
      const threads: ClaudeProjectThread[] = reads.flatMap((r) => r.threads)
      const cut = live.filter((_, i) => reads[i]?.truncated)
      this.set({
        state: 'ready',
        projects,
        threads,
        readAt: this.now(),
        ...(cut.length > 0 ? { warning: `Some threads of ${names(cut)} were left out: claude.ai sent only the most recent.` } : {}),
      })
    } catch (err) {
      if (reader !== this.reader) return
      const last = this.current.state === 'ready' || this.current.state === 'error' ? this.current : { projects: [], threads: [] }
      this.set({ state: 'error', error: errorMessage(err), projects: last.projects, threads: last.threads })
    }
  }

  private syncTimer(): void {
    const want = this.reader !== null && this.watchers > 0
    if (want && this.timer === null) {
      this.timer = (this.deps.setInterval ?? setInterval)(() => void this.refresh(), POLL_MS)
    } else if (!want) this.stopTimer()
  }

  private stopTimer(): void {
    if (this.timer === null) return
    ;(this.deps.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer)
    this.timer = null
  }

  private set(next: ClaudeProjectsStatus): void {
    this.current = next
    this.deps.onChange?.(next)
  }
}

const names = (projects: ClaudeProject[]): string => projects.map((p) => p.name).join(', ')

