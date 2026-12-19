import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { isUuid } from '../../shared/guards'
import {
  managedEffort, managedModelError, managedTiming, MANAGED_ACTIONS, type ManagedAction, type ManagedConfig, type ManagedConversation,
  type ManagedDraft, type ManagedModel, type ManagedRequest,
} from '../../shared/managedRuns'
import type { AgentDraft, Revision } from '../../shared/portableAgents'
import { isCliProvider } from '../../shared/types'
import { tooBroad } from '../approvals/protocol'
import { projectFolder, type ManagedRuns } from '../managedRuns'
import type { PortableAgents } from '../portableAgents'
import { belowWorktree, isProtectedFolder } from '../protectedPaths'
import { getRun } from '../store/runs'

type Project = ReturnType<typeof projectFolder>
type Pending = {
  view: ManagedRequest
  project: Project
  token: string | null
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}
type Tool = 'list' | 'read' | 'verify' | 'request'

const REQUEST_LIFETIME_MS = 30 * 60_000
const asManaged = (draft: AgentDraft): ManagedDraft | null =>
  draft.definition.schemaVersion === 2 && !draft.imported
    ? { id: draft.id, revision: draft.revision, definition: draft.definition } : null

function only(args: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(args).some((key) => !keys.includes(key))) throw new Error('Unexpected managed agent argument.')
}

/** The session tool can only stage a proposal. Only the native composer has access to answer(). */
export class ManagedAgentConversation {
  private readonly pending = new Map<string, Pending>()

  constructor(
    private readonly db: DatabaseSync,
    private readonly agents: PortableAgents,
    private readonly managed: ManagedRuns,
    private readonly home: string,
    private readonly changed: (runId: string) => void,
  ) {}

  private caller(runId: string) {
    const run = getRun(this.db, runId)
    if (!run || run.origin !== 'orbit' || !isCliProvider(run.provider) || !run.nativeRef)
      throw new Error('Open a started Orbit session to manage agents.')
    return run
  }

  private project(folder: string): Project | null {
    try {
      const project = projectFolder(folder)
      if (!tooBroad(project.folder, realpathSync(this.home)) &&
          !isProtectedFolder(belowWorktree(project.folder.split(sep).filter(Boolean)))) return project
    } catch {
      // A missing or unreadable project has no MCP scope.
    }
    return null
  }

  private inScope(draft: AgentDraft, runId: string, project: Project | null) {
    try {
      const binding = this.managed.bindingFolder(draft.id)
      return binding
        ? !!project && binding.folder === project.folder && binding.folderId === project.folderId
        : draft.sourceRunId === runId
    } catch {
      return false
    }
  }

  private drafts(runId: string, project: Project | null, native = false): ManagedDraft[] {
    return this.agents.list().drafts.flatMap((draft) => {
      const plan = asManaged(draft)
      return plan && ((native && draft.sourceRunId === runId) || this.inScope(draft, runId, project)) ? [plan] : []
    })
  }

  private removeProposal(runId: string, requestId: string) {
    const request = this.pending.get(runId)
    if (!request || request.view.id !== requestId) return
    clearTimeout(request.timer)
    this.pending.delete(runId)
    this.changed(runId)
  }

  private proposal(runId: string) {
    const request = this.pending.get(runId)
    if (request && request.expiresAt <= Date.now()) {
      this.removeProposal(runId, request.view.id)
      return undefined
    }
    return request
  }

  conversation(runId: string): ManagedConversation {
    const run = getRun(this.db, runId)
    if (!run || run.origin !== 'orbit' || !isCliProvider(run.provider)) return { drafts: [], request: null }
    return {
      drafts: this.drafts(runId, this.project(run.folder), true),
      request: this.proposal(runId)?.view ?? null,
    }
  }

  conversationState(runId: string, draft: Revision) {
    const run = getRun(this.db, runId)
    let project: Project | null = null
    if (run?.origin === 'orbit' && isCliProvider(run.provider)) {
      try {
        project = projectFolder(run.folder)
      } catch {
        // Native discovery still shows its source drafts; unavailable folders have no attempt history.
      }
    }
    return this.managed.state(draft, project)
  }

  call(runId: string, tool: Tool, args: Record<string, unknown>): string {
    const run = this.caller(runId)
    const project = this.project(run.folder)
    if (tool === 'list') {
      only(args, [])
      return JSON.stringify(this.drafts(runId, project).map(({ id, revision, definition }) => ({ id, revision, name: definition.name })))
    }
    if (tool === 'request') only(args, ['id', 'revision', 'bindingVersion', 'action', 'provider', 'model', 'effort', 'time', 'cadence', 'days'])
    else only(args, ['id', 'revision'])
    if (!isUuid(args.id) || typeof args.revision !== 'number' || !Number.isSafeInteger(args.revision) || args.revision < 1)
      throw new Error('List managed agents and use a current agent ID and revision.')
    const outsideScope = 'This managed agent is unavailable in the session’s scope.'
    let record: AgentDraft
    try {
      record = this.agents.get(args.id)
    } catch {
      throw new Error(outsideScope)
    }
    const draft = asManaged(record)
    if (!draft || !this.inScope(record, runId, project)) throw new Error(outsideScope)
    if (draft.revision !== args.revision) throw new Error('This agent changed. List managed agents again.')
    const { models, binding, ...state } = this.managed.state(draft, project)
    const bindingVersion = binding?.token ?? null
    if (tool !== 'request') {
      const { token: _token, ...settings } = binding ?? {}
      return JSON.stringify({
        id: draft.id, revision: draft.revision, name: draft.definition.name, bindingVersion,
        binding: binding ? settings : null, ...state,
        ...(tool === 'read' && { instructions: draft.definition.instructions, models }),
      })
    }

    if (!project) throw new Error('Choose an accessible project in Orbit.')
    if (args.bindingVersion !== bindingVersion) throw new Error('Run settings changed. Read the managed agent again.')
    const action = MANAGED_ACTIONS.find((value) => value === args.action)
    if (!action) throw new Error('Choose a managed agent action.')
    if (this.proposal(runId)) throw new Error('This session already has a request. Review or dismiss it in Orbit.')
    const config = this.requestConfig(action, args, project, binding, models)
    if (action === 'enable' && (!binding?.approved || !binding.time))
      throw new Error('Approve a revision with a schedule time first.')
    if (action === 'pause' && !binding?.enabled) throw new Error('The schedule is already paused.')
    if (action === 'run_now' && !state.canRun) throw new Error('The agent is not ready to run. Verify its state.')
    const view = { id: randomUUID(), action, draft, config, timeZone: state.timeZone }
    const expiresAt = Date.now() + REQUEST_LIFETIME_MS
    const timer = setTimeout(() => this.removeProposal(runId, view.id), REQUEST_LIFETIME_MS).unref()
    this.pending.set(runId, { view, project, token: bindingVersion, expiresAt, timer })
    this.changed(runId)
    return 'Request is ready for user review beside the Orbit composer. Orbit will apply it only if the user accepts. Verify state after the user responds.'
  }

  private requestConfig(
    action: ManagedAction, args: Record<string, unknown>, project: Project, binding: ManagedConfig | null,
    models: readonly ManagedModel[],
  ): ManagedConfig {
    if (action === 'configure') {
      const model = models.find((m) => m.provider === args.provider && m.id === args.model)
      if (!model) throw new Error('Choose an available provider and model.')
      // An older caller can edit timing alone. Explicit null requests the provider default.
      const savedEffort = binding?.provider === model.provider && binding.model === model.id ? binding.effort : undefined
      const effort = args.effort === undefined ? savedEffort : managedEffort(args.effort)
      const error = managedModelError(model, effort)
      if (error) throw new Error(error)
      return { folder: project.folder, provider: model.provider, model: model.id, effort, ...managedTiming(args) }
    }
    only(args, ['id', 'revision', 'bindingVersion', 'action'])
    if (!binding) throw new Error('Configure this agent in Orbit first.')
    const { folder, provider, model, effort, time, cadence, days } = binding
    return { folder, provider, model, effort, time, cadence, ...(days && { days }) }
  }

  async answer(runId: string, requestId: string, accept: boolean) {
    const request = this.proposal(runId)
    if (!request || request.view.id !== requestId) {
      this.changed(runId)
      throw new Error('This request expired or was already answered.')
    }
    this.removeProposal(runId, requestId)
    if (!accept) return

    const project = this.project(this.caller(runId).folder)
    const { draft, action, config, timeZone } = request.view
    const record = this.agents.current(draft)
    if (!project || project.folder !== request.project.folder || project.folderId !== request.project.folderId ||
        !asManaged(record) || JSON.stringify(record.definition) !== JSON.stringify(draft.definition) ||
        !this.inScope(record, runId, project)) throw new Error('The project or agent changed. Request the action again.')
    const state = this.managed.state(draft)
    if (state.timeZone !== timeZone || (state.binding?.token ?? null) !== request.token)
      throw new Error('The timezone or run settings changed. Request the action again.')
    if (action === 'configure' || action === 'approve') {
      this.managed.configure(draft, request.token, config, project)
    } else if (action === 'run_now') {
      await this.managed.runNow(draft, request.token)
    } else {
      this.managed.schedule(draft, request.token, action === 'enable')
    }
  }
}
