// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ManagedRuns } from '../../src/main/managedRuns'
import { PortableAgents } from '../../src/main/portableAgents'
import type { ProviderAdapter } from '../../src/main/providers/types'
import { FakeAdapter } from '../../src/main/providers/fake'
import { startSession } from '../../src/main/sessions'
import { getRun, listEventsForRun, openDeliveryMessage, setNativeRef, setRunExtraFolders } from '../../src/main/store/runs'
import { macOSBlocks } from '../../src/main/folderGrant'
import { openDb } from '../../src/main/store/db'
import { RunSupervisor } from '../../src/main/supervisor'
import type { ManagedConfig } from '../../src/shared/managedRuns'
import { DEFAULT_MODEL } from '../../src/shared/models'
import { REVIEWER, type AgentPlan } from '../../src/shared/portableAgents'

const PLAN: AgentPlan = {
  schemaVersion: 2, name: 'Upstream release watcher',
  instructions: 'Check official release notes for changes relevant to this project. Review previous checks to avoid duplicates.',
}
const MODEL = DEFAULT_MODEL.claude.model
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
let root: string
let agents: PortableAgents
let db: ReturnType<typeof openDb>
let supervisor: RunSupervisor
let provider: FakeAdapter
let managed: ManagedRuns
let config: ManagedConfig
let clock: number
let providerAvailable: boolean
let quitting: boolean
const sessions = () => ({
  db, supervisor, sources: [], home: root, folderChecks: macOSBlocks(),
  providerShown: () => providerAvailable, live: { holderNow: async () => false as const },
  log: vi.fn(),
})
const service = () => new ManagedRuns(agents, sessions(), vi.fn(), () => quitting, () => clock)

function openEngine() {
  db = openDb(join(root, 'orbit.db'))
  provider = new FakeAdapter('claude')
  supervisor = new RunSupervisor(db, { claude: provider, codex: new FakeAdapter('codex'), gemini: new FakeAdapter('gemini'), dot: new FakeAdapter('dot') }, () => {})
  managed = service()
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orbit-managed-')))
  const folder = join(root, 'work')
  mkdirSync(folder)
  agents = new PortableAgents(() => root)
  config = { provider: 'claude', model: MODEL, folder, time: '09:15' }
  clock = local(18, 8)
  providerAvailable = true
  quitting = false
  openEngine()
})

afterEach(() => {
  managed.dispose()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function approve(enabled = false) {
  const draft = agents.save(PLAN)
  managed.configure(draft, null, config)
  if (enabled) managed.schedule(draft, managed.state(draft).binding!.token, true)
  return draft
}
const token = (draft: ReturnType<typeof approve>) => managed.state(draft).binding!.token

it('claims today once across concurrent ticks and restart, then continues in the same parent at the next local slot', async () => {
  const draft = approve(true)
  expect(managed.state(draft).nextAt).toBe(local(18, 9, 15))
  await managed.tick()
  expect(provider.calls).toEqual([])
  // Several missed dates, but only the current date can catch up.
  clock = local(21, 16)
  await Promise.all([managed.tick(), managed.tick()])
  const id = managed.state(draft).runId!
  expect(provider.callsOf('start')).toHaveLength(1)
  expect(provider.callsOf('start')[0]).toMatchObject({
    cfg: { runId: id, folder: config.folder, model: MODEL, permissionProfile: 'auto' },
    firstMessage: expect.stringContaining(PLAN.instructions),
  })
  expect(provider.callsOf('start')[0]?.firstMessage).toContain(`scheduled daily check set for 09:15 (${Intl.DateTimeFormat().resolvedOptions().timeZone})`)
  expect(provider.callsOf('start')[0]?.firstMessage).toContain('starts a new managed session')
  provider.emit(id, { type: 'turn.completed' })
  const child = await startSession(sessions(), {
    provider: 'claude', model: MODEL, folder: config.folder, permissionProfile: 'auto', fast: false, text: 'Inspect the relevant release',
    parent: { ref: { type: 'run', id }, fork: false },
  })
  expect(managed.state(draft).busy).toBe(true)
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/busy/)
  provider.emit(child.id, { type: 'turn.completed' })
  managed.dispose()
  db.close()
  openEngine()
  await managed.tick()
  expect(provider.calls).toEqual([])
  // Clock rollback never replays a claimed local date.
  clock = local(20, 14)
  await managed.tick()
  expect(provider.calls).toEqual([])
  expect(managed.state(draft).nextAt).toBe(local(22, 9, 15))
  clock = local(22, 9, 15)
  await managed.tick()
  expect(managed.state(draft).runId).toBe(id)
  expect(provider.callsOf('start')).toEqual([])
  expect(provider.callsOf('resume')[0]?.cfg.nativeRef).toBe(getRun(db, id)?.nativeRef)
  expect(provider.callsOf('send')).toEqual([expect.objectContaining({ runId: id, text: expect.stringContaining(PLAN.instructions) })])
  expect(provider.callsOf('send')[0]?.text).toContain('scheduled daily check')
  expect(provider.callsOf('send')[0]?.text).toContain('continues the same managed session')
  provider.emit(id, { type: 'turn.completed' })
  await managed.runNow(draft, token(draft))
  expect(provider.callsOf('send')[1]?.text).toContain('started manually with Run now')
  expect(provider.callsOf('send')[1]?.text).toContain('continues the same managed session')
  expect(db.prepare('SELECT parent_ref FROM runs WHERE id = ?').get(child.id)?.parent_ref).toContain(getRun(db, id)!.nativeRef)
  expect(listEventsForRun(db, id).filter((e) => e.type === 'message' && e.role === 'user')).toHaveLength(3)
})

it('stays inert on configuration and enabling after the daily time, and can pause and run manually', async () => {
  clock = local(18, 12)
  const draft = approve(true)
  await managed.tick()
  expect(provider.calls).toEqual([])
  expect(managed.state(draft).nextAt).toBe(local(19, 9, 15))
  const beforePause = token(draft)
  managed.schedule(draft, beforePause, false)
  await expect(managed.runNow(draft, beforePause)).rejects.toThrow(/settings or instructions changed/)
  clock = local(19, 10)
  await managed.tick()
  expect(provider.calls).toEqual([])
  await managed.runNow(draft, token(draft))
  expect(provider.callsOf('start')).toHaveLength(1)
  expect(managed.state(draft)).toMatchObject({ nextAt: null, busy: true, status: 'Working' })
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/busy/)
  expect(provider.callsOf('send')).toHaveLength(0)
})

it('claims before handoff, refuses concurrent manual work, and never retries failed scheduled handoffs on restart', async () => {
  const draft = approve(true)
  clock = local(18, 10)
  let fail!: (err: Error) => void
  let checking!: () => void
  const entered = new Promise<void>((resolve) => { checking = resolve })
  provider.checkModel = () => {
    checking()
    return new Promise<void>((_, reject) => { fail = reject })
  }
  const pending = managed.tick()
  await entered
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/already starting/)
  const restarted = service()
  expect(restarted.state(draft).error).toContain('closed before confirming')
  await restarted.tick()
  expect(provider.calls).toEqual([])
  fail(new Error('The provider cannot start this model'))
  await pending
  expect(restarted.state(draft).error).toBe('The provider cannot start this model')
  restarted.dispose()
  managed.dispose()
  db.close()
  openEngine()
  await managed.tick()
  expect(provider.calls).toEqual([])
})

it('keeps v1 and imported plans inert, including updated imports, and requires reapproval for saved revisions', async () => {
  const imported = agents.save(PLAN, undefined, true)
  const revision = agents.save({ ...PLAN, instructions: 'Inspect the report.' }, imported)
  expect(revision.imported).toBe(true)
  expect(() => managed.configure(revision, null, config)).toThrow(/reference only/)
  expect(() => managed.configure(agents.save(REVIEWER), null, config)).toThrow(/reference only/)
  const draft = approve(true)
  const oldToken = token(draft)
  const edited = agents.save({ ...PLAN, instructions: 'New criteria.' }, draft)
  managed.draftSaved(edited.id)
  clock = local(18, 11)
  await managed.tick()
  await expect(managed.runNow(draft, oldToken)).rejects.toThrow(/agent changed/)
  await expect(managed.runNow(edited, oldToken)).rejects.toThrow(/approve the saved revision/)
  expect(provider.calls).toEqual([])
  managed.configure(edited, token(edited), config)
  expect(managed.state(edited).binding).toMatchObject({ revision: edited.revision, enabled: false, approved: true })
  await managed.runNow(edited, token(edited))
  expect(provider.callsOf('start')[0]?.firstMessage).toContain('New criteria.')
})

it.each(['pause', 'delete', 'save'] as const)('rechecks the approval immediately before a prepared first send when the user chooses %s', async (action) => {
  const draft = approve(true)
  const oldToken = token(draft)
  const start = provider.start.bind(provider)
  vi.spyOn(provider, 'start').mockImplementationOnce((cfg, message, signal) => {
    if (action === 'pause') managed.schedule(draft, oldToken, false)
    if (action === 'delete') {
      agents.remove(draft)
      managed.remove(draft.id)
    }
    if (action === 'save') managed.draftSaved(agents.save({ ...PLAN, instructions: 'Changed.' }, draft).id)
    return start(cfg, message, signal)
  })
  clock = local(18, 10)
  await managed.tick()
  expect(provider.sessionsCreated).toBe(0)
  const id = provider.callsOf('start')[0]!.cfg.runId
  expect(openDeliveryMessage(db, id)?.event.resend).toBe('none')
  if (action === 'delete') {
    expect(db.prepare("SELECT agent_id FROM managed_runs").all()).toEqual([])
  } else {
    expect(managed.state(agents.list().drafts[0]!).binding?.enabled).toBe(false)
  }
})

it('refuses missing providers, unavailable or unsafe sessions, and changed project paths', async () => {
  const draft = approve()
  providerAvailable = false
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/model is unavailable/)
  providerAvailable = true
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  const other = join(root, 'other')
  mkdirSync(other)
  setRunExtraFolders(db, id, [other])
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/unexpected permissions or folders/)
  setRunExtraFolders(db, id, [])
  const original = join(root, 'original')
  renameSync(config.folder, original)
  symlinkSync(other, config.folder)
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/project folder changed/)
  rmSync(config.folder)
  renameSync(original, config.folder)
  db.prepare("UPDATE runs SET permission_profile = 'full' WHERE id = ?").run(id)
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/unexpected permissions or folders/)
  db.prepare("UPDATE runs SET permission_profile = 'auto' WHERE id = ?").run(id)
  db.prepare('UPDATE runs SET native_ref = NULL WHERE id = ?').run(id)
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/session is unavailable/)
  expect(provider.callsOf('start')).toHaveLength(1)
  expect(provider.callsOf('send')).toHaveLength(0)
  managed.resetSession(draft, token(draft))
  await managed.runNow(draft, token(draft))
  expect(managed.state(draft).runId).not.toBe(id)
  expect(getRun(db, id)).not.toBeNull()
})

it('refuses unavailable or altered continuations at dispatch and keeps them out of normal replay', async () => {
  const draft = approve()
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  provider.beforeResume = () => {
    db.prepare("UPDATE runs SET permission_profile = 'full' WHERE id = ?").run(id)
  }
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/unexpected permissions/)
  expect(provider.callsOf('send')).toHaveLength(0)
  expect(openDeliveryMessage(db, id)?.event.resend).toBe('none')
  expect(provider.callsOf('start')).toHaveLength(1)
})

it('does not send into a parent held in the terminal or a run awaiting approval', async () => {
  const draft = approve()
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  const held = vi.spyOn(supervisor, 'terminalHolds').mockReturnValue(true)
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/open elsewhere/)
  held.mockRestore()
  provider.emit(id, { type: 'request.opened', kind: 'approval', providerRequestId: 'fixture-request', prompt: 'Authorize something' })
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/needs attention/)
  expect(provider.callsOf('send')).toHaveLength(0)
})

it('does no scheduled work during quit', async () => {
  const draft = approve(true)
  clock = local(18, 10)
  quitting = true
  await managed.tick()
  expect(managed.state(draft).lastAt).toBeNull()
  expect(provider.calls).toEqual([])
})

it('allows a pre-execution v2 draft to run only after explicit local approval', async () => {
  const draft = { id: randomUUID(), revision: 3, updatedAt: '2026-12-17T12:00:00.000Z', definition: PLAN }
  const dir = join(root, 'agents', draft.id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'definition.json'), JSON.stringify(draft), { mode: 0o600 })
  expect(agents.list().drafts).toEqual([draft])
  expect(managed.localSchedules([draft])).toEqual({})
  expect(managed.state(draft)).toMatchObject({ canRun: false, binding: null })
  expect(() => managed.schedule(draft, null, true)).toThrow(/settings changed/)
  await expect(managed.runNow(draft, null)).rejects.toThrow(/approve the saved revision/)
  clock = local(18, 10)
  await managed.tick()
  expect(provider.calls).toEqual([])
  expect(db.prepare('SELECT agent_id FROM managed_runs').all()).toEqual([])
  managed.configure(draft, null, config)
  expect(managed.localSchedules([draft])).toEqual({ [draft.id]: null })
  await managed.tick()
  expect(provider.calls).toEqual([])
  await managed.runNow(draft, token(draft))
  expect(provider.callsOf('start')[0]?.firstMessage).toContain('revision 3')
})

it('requires reapproval and a fresh parent if a path-only local binding is upgraded', async () => {
  const draft = approve(true)
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  // Simulate a local binding persisted before directory identity was saved.
  db.prepare("UPDATE managed_runs SET binding = json_remove(binding, '$.folderId') WHERE agent_id = ?").run(draft.id)
  expect(managed.state(draft)).toMatchObject({ binding: { approved: false, enabled: false }, canRun: false, runId: id })
  expect(managed.localSchedules([draft])).toEqual({ [draft.id]: null })
  clock = local(18, 10)
  await managed.tick()
  expect(provider.callsOf('send')).toHaveLength(0)
  managed.configure(draft, token(draft), config)
  await managed.runNow(draft, token(draft))
  expect(managed.state(draft).runId).not.toBe(id)
})

it('refuses a different directory at the same path during handoff, pauses, and starts a fresh session after reapproval', async () => {
  const draft = approve(true)
  expect(managed.localSchedules([draft])).toEqual({ [draft.id]: '09:15' })
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  writeFileSync(join(config.folder, 'release-notes.txt'), 'A regular project edit preserves folder approval.')
  expect(managed.state(draft).binding?.approved).toBe(true)
  provider.beforeResume = () => {
    // Keep the original entry alive so the replacement must have a different identity.
    renameSync(config.folder, join(root, 'original'))
    mkdirSync(config.folder)
  }
  clock = local(18, 10)
  await managed.tick()
  expect(provider.callsOf('resume')).toHaveLength(1)
  expect(provider.callsOf('send')).toHaveLength(0)
  expect(managed.state(draft)).toMatchObject({ binding: { approved: false, enabled: false }, canRun: false, runId: id })
  expect(managed.localSchedules([draft])).toEqual({ [draft.id]: null })
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/project folder changed/)
  expect(() => managed.schedule(draft, token(draft), true)).toThrow(/project folder changed/)
  managed.configure(draft, token(draft), config)
  await managed.runNow(draft, token(draft))
  expect(provider.callsOf('start')).toHaveLength(2)
  expect(managed.state(draft).runId).not.toBe(id)
  expect(getRun(db, id)).not.toBeNull()
})

it('can enable the schedule again after pause positively prevented a first prompt with a native parent already created', async () => {
  const draft = approve(true)
  let refusedRunId = ''
  vi.spyOn(provider, 'start').mockImplementationOnce(async (cfg, message) => {
    refusedRunId = cfg.runId
    message.beforeCreate?.()
    setNativeRef(db, cfg.runId, 'prepared-native-session')
    managed.schedule(draft, token(draft), false)
    message.beforeWrite?.()
    throw new Error('unexpected first dispatch')
  })
  clock = local(18, 10)
  await managed.tick()
  expect(refusedRunId).toBeTruthy()
  expect(getRun(db, refusedRunId)?.nativeRef).toBe('prepared-native-session')
  expect(openDeliveryMessage(db, refusedRunId)?.event.resend).toBe('none')
  expect(managed.state(draft)).toMatchObject({ runId: null, binding: { enabled: false } })
  managed.schedule(draft, token(draft), true)
  await managed.tick()
  expect(managed.state(draft).runId).toBeNull()
  clock = local(19, 9, 15)
  await managed.tick()
  expect(managed.state(draft).runId).toBeTruthy()
  expect(managed.state(draft).runId).not.toBe(refusedRunId)
  expect(provider.sessionsCreated).toBe(1)
})

it.each([false, true])('keeps the first parent attached on uncertain handoff (dispatch entered: %s)', async (dispatch) => {
  const draft = approve(true)
  const start = vi.spyOn(provider, 'start')
  const failure = new Error('Provider connection ended without confirming delivery')
  if (dispatch) provider.beforeStartResolves = () => { throw failure }
  else provider.startError = failure
  clock = local(18, 10)
  await managed.tick()
  const firstRun = start.mock.calls[0]![0].runId
  expect(managed.state(draft)).toMatchObject({ runId: firstRun, error: failure.message })
  clock = local(19, 10)
  await managed.tick()
  expect(managed.state(draft).runId).toBe(firstRun)
  expect(start).toHaveBeenCalledTimes(1)
  expect(provider.callsOf('send')).toHaveLength(0)
})

it('blocks a parent prompt at dispatch if a side session became active while its parent resumed', async () => {
  const draft = approve()
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  const send = vi.spyOn(provider, 'send')
  provider.beforeResume = async () => {
    await startSession(sessions(), {
      provider: 'claude', model: MODEL, folder: config.folder, permissionProfile: 'auto', fast: false, text: 'Active side work',
      parent: { ref: { type: 'run', id }, fork: false },
    })
  }
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/side session is working/)
  expect(send).toHaveBeenCalledTimes(1)
  expect(provider.callsOf('send')).toHaveLength(0)
  expect(openDeliveryMessage(db, id)?.event.resend).toBe('none')
})

it('can resume the same scheduled parent after pausing during continuation preparation', async () => {
  const draft = approve(true)
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  provider.beforeResume = async () => managed.schedule(draft, token(draft), false)
  clock = local(18, 10)
  await managed.tick()
  expect(managed.state(draft)).toMatchObject({ runId: id, binding: { enabled: false } })
  expect(provider.callsOf('send')).toHaveLength(0)
  expect(openDeliveryMessage(db, id)).toBeNull()
  provider.beforeResume = async () => {}
  managed.schedule(draft, token(draft), true)
  clock = local(19, 10)
  await managed.tick()
  expect(managed.state(draft).runId).toBe(id)
  expect(provider.callsOf('send')).toHaveLength(1)
})

it('rechecks directory identity before resuming the provider after asynchronous preparation', async () => {
  const draft = approve()
  await managed.runNow(draft, token(draft))
  const id = managed.state(draft).runId!
  provider.emit(id, { type: 'turn.completed' })
  const adapter: ProviderAdapter = provider
  const resume = vi.spyOn(adapter, 'resume')
  resume.mockImplementationOnce(async (_cfg, _signal, beforeResume) => {
    renameSync(config.folder, config.folder + '-previous')
    mkdirSync(config.folder)
    beforeResume?.()
    throw new Error('unexpected provider launch')
  })
  await expect(managed.runNow(draft, token(draft))).rejects.toThrow(/project folder changed/)
  expect(provider.callsOf('send')).toHaveLength(0)
})
