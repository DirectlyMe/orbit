import { stat } from 'node:fs/promises'
import { errorMessage } from '../../../shared/errors'
import { pageOf } from '../../../shared/pages'
import { OUTSIDE_STALE_AFTER_MS } from '../../../shared/status'
import { SUBAGENT_PAGE_ITEMS, type Subagent, type SubagentPage, type SubagentStatus } from '../../../shared/subagents'
import type { BackgroundJob } from '../../../shared/types'
import { isMissing } from '../../fsErrors'
import { recordOnDisk } from '../../outside/sources/records'
import { parseCodexThread } from '../../outside/thread/codex'
import { isCompressedRecord, readThreadRecord } from '../../outside/thread/tail'
import { mapLimited } from '../../skills/common'
import { CODEX_PAGE_SIZE, codexThreadPages, type CodexCaller } from './pages'
import type { SubAgentSource } from './protocol/SubAgentSource'
import type { Thread } from './protocol/v2/Thread'
import type { ThreadListParams } from './protocol/v2/ThreadListParams'
import { rolloutLastTurn, rolloutOpenTurn } from './rollout'

/**
 * A sub-agent whose rollout has not been written for this long is not running, and its rollout is not read: a child
 * Codex stopped without ending its turn (the app quit under it) would otherwise read as running for good.
 */
export const SUBAGENT_QUIET_MS = OUTSIDE_STALE_AFTER_MS

/** Failures already logged, so an app-server Orbit cannot ask, or a rollout it cannot read, logs once, not on every scan. */
const logged = new Set<string>()

function logOnce(message: string): void {
  if (logged.has(message)) return
  logged.add(message)
  console.warn(`[orbit] ${message}`)
}

/**
 * Read only: the `thread_spawn` sub-agents of a Codex thread that are running now, as `agent` jobs for its card. The
 * children are listed by the app-server (thread/list with `parentThreadId`, spawn sources only, from its index without
 * a rollout scan), whose status says nothing about a thread another process runs. A child is running when its rollout
 * was written within SUBAGENT_QUIET_MS (a stat, nothing read past it) and its last turn is still open
 * (rolloutOpenTurn), whose latest step is the job's activity. A finished child is not listed, so a refresh drops it;
 * one with no rollout on disk (ephemeral) never shows, and one whose rollout cannot be read (EACCES) is left out alone,
 * logged once. A listing that fails (no app-server, a refusal) says nothing of the children, so it gives null, never
 * none: the caller keeps the jobs it knows, which a failed lookup must never read as all finished. Each distinct
 * failure is logged once.
 */
export async function codexSubagentJobs(codex: CodexCaller, parentThreadId: string, now = Date.now()): Promise<BackgroundJob[] | null> {
  let children: Thread[]
  try {
    children = await spawnedChildren(codex, parentThreadId, false)
  } catch (err) {
    logOnce(`could not list the codex sub-agents of thread ${parentThreadId}: ${errorMessage(err)}`)
    return null
  }
  const jobs = await Promise.all(children.map((c) => runningJob(c, now)))
  return jobs.filter((j): j is BackgroundJob => j !== null)
}

/**
 * A child as a running job, or null when it has no rollout, is quiet for SUBAGENT_QUIET_MS, or its last turn ended.
 * Its activity always carries its rollout's newest write, a step or not, so the job's own sign of life keeps it
 * counting (liveBackgroundJobs) on a row with no record read, as a session Orbit drives has.
 */
async function runningJob(child: Thread, now: number): Promise<BackgroundJob | null> {
  if (!child.path) return null
  try {
    const { mtimeMs } = await stat(child.path)
    if (now - mtimeMs > SUBAGENT_QUIET_MS) return null
    const turn = await rolloutOpenTurn(child.path)
    if (!turn) return null
    return {
      id: child.id,
      kind: 'agent',
      name: childName(child),
      startedAt: new Date(child.createdAt * 1000).toISOString(),
      activity: { ...(turn.step ?? { tool: null, text: null }), at: new Date(mtimeMs).toISOString() },
    }
  } catch (err) {
    // A rollout gone since the listing is a child that ended; one Orbit cannot read is this child's problem alone.
    if (!isMissing(err)) logOnce(`could not read the rollout of codex sub-agent ${child.id}: ${errorMessage(err)}`)
    return null
  }
}

/**
 * The `thread_spawn` sub-agents the app-server lists for a thread, from its index alone (no rollout scan): the archived
 * ones when `archived`, else the rest (thread/list gives one or the other). Spawned ones only: Codex's own review,
 * compaction and guardian threads are not work the session handed out. Throws when the listing fails.
 */
async function spawnedChildren(codex: CodexCaller, parentThreadId: string, archived: boolean): Promise<Thread[]> {
  const children: Thread[] = []
  // modelProviders []: every provider's, so a session on OpenRouter (its own model provider) has its sub-agents listed too.
  const params: Omit<ThreadListParams, 'cursor'> = {
    parentThreadId,
    sourceKinds: ['subAgentThreadSpawn'],
    useStateDbOnly: true,
    limit: CODEX_PAGE_SIZE,
    modelProviders: [],
    ...(archived ? { archived: true } : {}),
  }
  for await (const page of codexThreadPages(codex, params)) children.push(...page)
  return children
}

/** A child's name as Codex gives it: its nickname, role or name, else its task's first line; null when it has none. */
const childName = (child: Thread): string | null =>
  child.agentNickname?.trim() || child.agentRole?.trim() || child.name?.trim() || child.preview.trim().split('\n')[0] || null

/** How deep a child was spawned (1: by the session itself), as its source records; 1 when it records none. */
function spawnDepth(child: Thread): number {
  const source = child.source
  const sub: SubAgentSource | null = typeof source === 'object' && 'subAgent' in source ? source.subAgent : null
  return sub !== null && typeof sub === 'object' && 'thread_spawn' in sub ? sub.thread_spawn.depth : 1
}

/** Every spawned sub-agent of a thread, archived or not (Codex archives a session's sub-agents with it), each once. */
async function everyChild(codex: CodexCaller, parentThreadId: string): Promise<Thread[]> {
  const [live, archived] = await Promise.all([spawnedChildren(codex, parentThreadId, false), spawnedChildren(codex, parentThreadId, true)])
  return [...new Map([...live, ...archived].map((t) => [t.id, t])).values()]
}

/** How many sub-agents' rollouts are looked at at once. */
const READ_AT_ONCE = 16

/**
 * Read only, for one open session (never the board's scan): every `thread_spawn` sub-agent of Codex thread
 * `parentThreadId`, newest started first. The app-server lists them from its index, as the background jobs list does;
 * then each rollout is stat'd and its tail read (rolloutLastTurn). A child is working while its last turn is open and
 * its rollout was written within SUBAGENT_QUIET_MS (the jobs list's rule), unfinished when its turn is open but quiet
 * past that, stopped when its turn was aborted, else finished. Codex compresses a rollout only once its thread is done,
 * so a compressed one is finished without being decompressed. A child with no rollout on disk (ephemeral, or gone) is
 * left out: there is nothing to open. A listing that fails throws (the caller reports it); a rollout Orbit cannot read
 * is left out alone, logged once.
 */
export async function readCodexSubagents(codex: CodexCaller, parentThreadId: string, now = Date.now()): Promise<Subagent[]> {
  const children = await everyChild(codex, parentThreadId)
  const read = await mapLimited(children, READ_AT_ONCE, (c) => subagentOf(c, now))
  return read.filter((s): s is Subagent => s !== null).sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!))
}

async function subagentOf(child: Thread, now: number): Promise<Subagent | null> {
  if (!child.path) return null
  try {
    const { path, mtimeMs } = await recordOnDisk(child.path)
    if (mtimeMs === null) return null
    let status: SubagentStatus = 'finished'
    let step: Subagent['step'] = null
    if (!isCompressedRecord(path)) {
      const turn = await rolloutLastTurn(path)
      if (!turn) return null
      const fresh = now - mtimeMs <= SUBAGENT_QUIET_MS
      status = turn.open ? (fresh ? 'working' : 'unfinished') : turn.aborted ? 'stopped' : 'finished'
      if (status === 'working') step = turn.step
    }
    return {
      id: child.id,
      name: childName(child) ?? 'Sub-agent',
      status,
      startedAt: new Date(child.createdAt * 1000).toISOString(),
      lastActiveAt: new Date(mtimeMs).toISOString(),
      step,
      workflowRunId: null,
      depth: spawnDepth(child),
    }
  } catch (err) {
    if (!isMissing(err)) logOnce(`could not read the rollout of codex sub-agent ${child.id}: ${errorMessage(err)}`)
    return null
  }
}

/**
 * Read only: a page of one spawned sub-agent's conversation (SubagentPage), its rollout read as a session's is (plain
 * or compressed: readThreadRecord); null when `id` is not a sub-agent of `parentThreadId`, or has no rollout on disk.
 */
export async function readCodexSubagentPage(codex: CodexCaller, parentThreadId: string, id: string, cursor: string | null): Promise<SubagentPage | null> {
  const child = (await everyChild(codex, parentThreadId)).find((t) => t.id === id)
  if (!child?.path) return null
  const { path, mtimeMs } = await recordOnDisk(child.path)
  if (mtimeMs === null) return null
  const record = await readThreadRecord(path, parseCodexThread)
  return record && pageOf(record.thread.items, cursor, SUBAGENT_PAGE_ITEMS)
}
