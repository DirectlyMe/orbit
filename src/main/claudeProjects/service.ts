/**
 * Claude Projects (experimental): the user's claude.ai Projects, their coordinators and their threads, read by polling
 * while the setting is on. With it off nothing is sent and no credential is read: the client, and the sign-in it holds,
 * exist only while it is on. It reads once when turned on, then every CLAUDE_PROJECTS_POLL_MS while something in Orbit watches it
 * (watch()). A failure keeps what was last read, says why in one sentence, and the next read recovers on its own.
 */
import { randomUUID } from 'node:crypto'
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
  CLAUDE_PROJECT_MESSAGE_MAX,
  CLAUDE_PROJECT_MESSAGE_TOO_LONG,
  type ClaudeProjectRefusal,
  type ClaudeProjectResolveResult,
  type ClaudeProjectSendResult,
  type ClaudeProjectSessionChange,
  type ClaudeProjectSessionChangeResult,
  type ClaudeProjectSessionSettings,
  type ClaudeProjectThread,
  type ClaudeProjectThreadRef,
  type ClaudeProjectThreadStatus,
  type ClaudeProjectsStatus,
} from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import { baseModelId, PROVIDER_EFFORTS, providerCatalog } from '../../shared/models'
import { isUuid } from '../../shared/guards'
import { serialByKey } from '../serial'
import { ClaudeAiTokenSource } from '../providers/claudeai/auth'
import { ClaudeAiClient, ClaudeAiError } from '../providers/claudeai/client'
import { parseArtifacts, parseConversation, parseProjects, parseSent, parseSessionSettings, parseThreads, parseUndoNotice, type SentMessage } from '../providers/claudeai/parse'

/** How many messages a conversation read asks for: the newest page, then each page further back. */
const CONVERSATION_PAGE = 50

/**
 * The few calls the service makes, so tests can stand in for claude.ai. post is sendAsPerson's and changeSessionAsPerson's
 * alone, patch resolveAsPerson's.
 */
interface ClaudeProjectsReader {
  get(path: string): Promise<unknown>
  post(path: string, body: unknown): Promise<unknown>
  patch(path: string, body: unknown): Promise<unknown>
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
  /** Each thread a resolve or reopen is under way for, by id, with the status it shows meanwhile: a read landing then keeps it. */
  private readonly changing = new Map<string, ClaudeProjectThreadStatus>()
  /** Model and effort changes under way, run one at a time per claude.ai session. */
  private readonly sessionChanges = serialByKey<string>()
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
    return parseConversation(await reader.get(path), ref.threadId !== null)
  }

  /** Reads a project's artifacts now, newest first. Kept nowhere, as a conversation is. Rejects with a sentence while off. */
  async artifacts(projectId: string): Promise<ClaudeProjectArtifact[]> {
    const reader = this.onReader()
    return parseArtifacts(await reader.get(`/v1/code/channels/${encodeURIComponent(projectId)}/artifacts`))
  }

  /**
   * Sends a message a person typed and sent, to a project's chat or as a reply in one of its threads, under their own
   * claude.ai account: the one way Orbit posts a message, reached only from the window's send action
   * (orbit:claudeProjects:send; a test holds every other caller out). It sends once: a failure is answered, never
   * retried here, and a person's Send again passes the same `clientMessageId`, so claude.ai keeps one message however
   * many tries reached it. Neither the text nor the sign-in is logged or kept. Answers how it went, never rejecting.
   */
  async sendAsPerson(ref: ClaudeProjectConversationRef, clientMessageId: string, text: string): Promise<ClaudeProjectSendResult> {
    const body = text.trim()
    if (!this.reader) return { ok: false, error: CLAUDE_PROJECTS_OFF }
    if (!isUuid(clientMessageId)) return { ok: false, error: 'Orbit could not send that message.' }
    if (!body) return { ok: false, error: 'There is nothing to send.' }
    if (body.length > CLAUDE_PROJECT_MESSAGE_MAX) return { ok: false, error: CLAUDE_PROJECT_MESSAGE_TOO_LONG }
    let answer: unknown
    try {
      // A reply names its thread's root message as reply_to_message_id (checked live 2026-12-17: the reply landed in its
      // thread, and its answer's thread_root_id was that root; tests/main/providers/claudeai/fixtures.ts REPLY). claude.ai
      // ignores a field it does not know and posts the message to the project chat, so where it landed is checked below.
      const reply = ref.threadId ? { reply_to_message_id: ref.threadId } : {}
      answer = await this.reader.post(`/v1/code/channels/${encodeURIComponent(ref.projectId)}/messages`, { client_message_id: clientMessageId, body, ...reply })
    } catch (err) {
      const refusal = refusalOf(err)
      if (refusal) return { ok: false, error: REFUSED[refusal], refusal }
      return { ok: false, error: errorMessage(err), ...(err instanceof ClaudeAiError && err.unsure ? { unsure: true } : {}) }
    }
    let sent: SentMessage
    try {
      sent = parseSent(answer)
    } catch (err) {
      // claude.ai accepted the request (a 2xx) but its answer is not one Orbit knows: the message most likely landed.
      return { ok: false, error: errorMessage(err), unsure: true }
    }
    // A reply that landed outside its thread (or a chat message put in one) already exists there: it is reported, never
    // sent again.
    const landedIn = sent.threadId
    if (landedIn !== ref.threadId) {
      const where = landedIn === null ? 'the project chat' : 'another thread'
      return { ok: false, error: `claude.ai put this ${ref.threadId ? 'reply' : 'message'} in ${where}, not here.`, strayed: { projectId: ref.projectId, threadId: landedIn } }
    }
    return {
      ok: true,
      message: { id: sent.messageId, from: 'person', text: body, at: sent.at, links: [], files: [] },
      deduplicated: sent.deduplicated,
    }
  }

  /**
   * Resolves a thread (`resolved`), or reopens it, as a person chose with their own click: the one way Orbit changes a
   * thread, reached only from the window's resolve action (orbit:claudeProjects:resolve; a test holds every other
   * caller out). The thread shows the change at once (on the board and in its project's panel); a failure puts it back
   * where it was, with why in one sentence, and is never tried again here. Once claude.ai has it, the projects are read
   * again for its status as claude.ai has it. Answers claude.ai's notice, with the words of its Undo; never rejects.
   */
  async resolveAsPerson(ref: ClaudeProjectThreadRef, resolved: boolean): Promise<ClaudeProjectResolveResult> {
    if (!this.reader) return { ok: false, error: CLAUDE_PROJECTS_OFF }
    const reader = this.reader
    const was = this.threadStatus(ref.threadId)
    // Reopened, a thread's own status is claude.ai's to say: idle until the read after it says otherwise.
    const shown: ClaudeProjectThreadStatus = resolved ? 'resolved' : 'idle'
    this.changing.set(ref.threadId, shown)
    if (was !== undefined) this.setThreadStatus(ref.threadId, shown)
    let answer: unknown
    try {
      answer = await reader.patch(`/v1/code/channels/${encodeURIComponent(ref.projectId)}/threads/${encodeURIComponent(ref.threadId)}`, { resolved })
    } catch (err) {
      if (this.changing.get(ref.threadId) === shown) this.changing.delete(ref.threadId)
      // Not answered (or answered in a form Orbit cannot read), it may have gone through: it stays as shown until a read
      // says which. Refused, it goes back.
      if (err instanceof ClaudeAiError && err.unsure) this.readAfterWrite()
      else if (was !== undefined && this.threadStatus(ref.threadId) === shown) this.setThreadStatus(ref.threadId, was)
      const refusal = refusalOf(err)
      return { ok: false, error: refusal ? NOT_CHANGED[refusal] : errorMessage(err) }
    }
    if (this.changing.get(ref.threadId) === shown) this.changing.delete(ref.threadId)
    this.readAfterWrite()
    return { ok: true, notice: parseUndoNotice(answer) }
  }

  /**
   * The model and effort of the claude.ai session behind a project's chat (its coordinator) or a thread (its session),
   * read now and kept nowhere. Rejects with a sentence while off, or when the projects have not named that session.
   */
  async sessionSettings(ref: ClaudeProjectConversationRef): Promise<ClaudeProjectSessionSettings> {
    const reader = this.onReader()
    return parseSessionSettings(await reader.get(`/v1/sessions/${encodeURIComponent(this.sessionOf(ref))}`))
  }

  /**
   * Changes the model or the effort of the session behind a project's chat or a thread, as a person picked it in its
   * menu: the one way Orbit changes a session, reached only from that pick (orbit:claudeProjects:changeSession; a test
   * holds every other caller out). claude.ai checks neither value (a made-up model id is stored as is, checked live
   * 2026-12-17), so only a model in Orbit's Claude list and a Claude effort are sent. It applies from the session's next
   * turn. A session's changes run one at a time, in the order they were picked. Sent once, never retried here; once
   * sent, or when claude.ai gave no answer, the session is read again for what is in force. Answers how it went, never
   * rejecting.
   */
  async changeSessionAsPerson(ref: ClaudeProjectConversationRef, change: ClaudeProjectSessionChange): Promise<ClaudeProjectSessionChangeResult> {
    if (!this.reader) return { ok: false, error: CLAUDE_PROJECTS_OFF }
    const reader = this.reader
    let request: Record<string, unknown>
    if ('model' in change) {
      if (!providerCatalog('claude').some((m) => m.id === change.model && !m.retired)) return { ok: false, error: 'Orbit does not know that model, so nothing was changed.' }
      request = { subtype: 'set_model', model: change.model }
    } else {
      if (!PROVIDER_EFFORTS.claude.includes(change.effort)) return { ok: false, error: 'Orbit does not know that effort, so nothing was changed.' }
      request = { subtype: 'apply_flag_settings', settings: { effortLevel: change.effort } }
    }
    const read = this.lastRead()
    const archived = ref.threadId
      ? read?.threads.find((t) => t.projectId === ref.projectId && t.id === ref.threadId)?.status === 'archived'
      : !!read?.projects.find((p) => p.id === ref.projectId)?.archivedAt
    if (archived) return { ok: false, error: NOT_CHANGED.archived }
    let sessionId: string
    try {
      sessionId = this.sessionOf(ref)
    } catch (err) {
      return { ok: false, error: errorMessage(err) }
    }
    const session = `/v1/sessions/${encodeURIComponent(sessionId)}`
    // One change at a time per session, in the order they were picked: a later pick lands last.
    return this.sessionChanges(sessionId, async (): Promise<ClaudeProjectSessionChangeResult> => {
      // Turned off (or signed in afresh) while an earlier change ran: this one is not sent.
      if (this.reader !== reader) return { ok: false, error: CLAUDE_PROJECTS_OFF }
      const settings = async (): Promise<ClaudeProjectSessionSettings | null> => {
        try {
          return parseSessionSettings(await reader.get(session))
        } catch {
          return null
        }
      }
      try {
        // A control request, as Claude Code's own (the interrupt that stops a turn is one too): checked live 2026-12-17 on
        // a project chat and a thread, the session took the model and effort, and the chat's next turn ran on that model.
        await reader.post(`${session}/events`, { events: [{ type: 'control_request', request_id: randomUUID(), request }] })
      } catch (err) {
        const refusal = refusalOf(err)
        if (refusal) return { ok: false, error: NOT_CHANGED[refusal] }
        // Not answered, it may have gone through: the session as claude.ai now has it says which.
        if (err instanceof ClaudeAiError && err.unsure) {
          const now = await settings()
          const took = now && ('model' in change ? now.model !== null && baseModelId(now.model) === change.model : now.effort === change.effort)
          if (took) return { ok: true, settings: now }
          return { ok: false, error: `${errorMessage(err)} It may have changed anyway.` }
        }
        return { ok: false, error: errorMessage(err) }
      }
      return { ok: true, settings: await settings() }
    })
  }

  /** The claude.ai session behind a conversation, as the last read named it; throws a sentence when it named none. */
  private sessionOf(ref: ClaudeProjectConversationRef): string {
    const read = this.lastRead()
    const id = ref.threadId
      ? read?.threads.find((t) => t.projectId === ref.projectId && t.id === ref.threadId)?.sessionId
      : read?.projects.find((p) => p.id === ref.projectId)?.coordinatorSessionId
    if (!id || !/^(cse|session)_[A-Za-z0-9_]{1,200}$/.test(id)) throw new Error(`claude.ai has not named the session behind this ${ref.threadId ? 'thread' : 'project chat'} yet.`)
    return id
  }

  /** Reads again once a read under way ends: that one may have started before the change and would show it undone. */
  private readAfterWrite(): void {
    void (this.reading?.promise ?? Promise.resolve()).then(() => this.refresh())
  }

  /** What was last read, while anything was. */
  private lastRead(): Extract<ClaudeProjectsStatus, { threads: unknown }> | null {
    const c = this.current
    return c.state === 'ready' || c.state === 'error' ? c : null
  }

  /** A read thread's status, or undefined when none by that id was read. */
  private threadStatus(threadId: string): ClaudeProjectThreadStatus | undefined {
    return this.lastRead()?.threads.find((t) => t.id === threadId)?.status
  }

  private setThreadStatus(threadId: string, status: ClaudeProjectThreadStatus): void {
    const read = this.lastRead()
    if (read) this.set({ ...read, threads: read.threads.map((t) => (t.id === threadId ? { ...t, status } : t)) })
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
      // A thread being resolved or reopened keeps the status it shows: this read may have started before the change.
      const threads: ClaudeProjectThread[] = reads
        .flatMap((r) => (r.status === 'fulfilled' ? r.value.threads : []))
        .map((t) => (this.changing.has(t.id) ? { ...t, status: this.changing.get(t.id)! } : t))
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

/** claude.ai's refusals a person can act on, by the `reason` its error answer names. */
const REFUSALS = new Map<string, ClaudeProjectRefusal>([
  ['channel_archived', 'archived'],
  ['channel_disabled_by_plan', 'plan'],
  ['projects_unavailable', 'unavailable'],
])

/** The refusal claude.ai named in a failed write, when it is one a person can act on. */
const refusalOf = (err: unknown): ClaudeProjectRefusal | undefined => (err instanceof ClaudeAiError && err.reason ? REFUSALS.get(err.reason) : undefined)

/** Each refusal of a thread's change, in one sentence. */
const NOT_CHANGED: Record<ClaudeProjectRefusal, string> = {
  archived: 'This thread or its project is archived on claude.ai, so it cannot change.',
  plan: 'Your plan does not let Claude work in Projects, so nothing was changed.',
  unavailable: 'Your organization has turned the Project coordinator off, so nothing was changed.',
}

/** Each refusal of a message in one sentence. */
const REFUSED: Record<ClaudeProjectRefusal, string> = {
  archived: 'This is archived on claude.ai, so it takes no new messages.',
  plan: 'Your plan does not let Claude work in Projects, so the message was not sent.',
  unavailable: 'Your organization has turned the Project coordinator off, so the message was not sent.',
}

const names = (projects: ClaudeProject[]): string => projects.map((p) => p.name).join(', ')

