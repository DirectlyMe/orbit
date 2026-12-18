import { stat } from 'node:fs/promises'
import { errorMessage } from '../../../shared/errors'
import { pageOf } from '../../../shared/pages'
import { OUTSIDE_STALE_AFTER_MS } from '../../../shared/status'
import { SUBAGENT_PAGE_ITEMS, subagentAtWork, type Subagent, type SubagentPage, type SubagentStatus } from '../../../shared/subagents'
import type { BackgroundJob } from '../../../shared/types'
import { isMissing } from '../../fsErrors'
import { recordOnDisk } from '../../outside/sources/records'
import { parseCodexThread } from '../../outside/thread/codex'
import { isCompressedRecord, readThreadRecord } from '../../outside/thread/tail'
import { mapLimited, warnOnce } from '../../skills/common'
import { remember } from '../claude/jobs'
import { CODEX_PAGE_SIZE, codexThreadPages, type CodexCaller } from './pages'
import type { SubAgentSource } from './protocol/SubAgentSource'
import type { Thread } from './protocol/v2/Thread'
import type { ThreadListParams } from './protocol/v2/ThreadListParams'
import { rolloutLastTurn, rolloutOpenTurn, type RolloutTurn } from './rollout'

/**
 * A sub-agent whose rollout has not been written for this long is not running, and its rollout is not read: a child
 * Codex stopped without ending its turn (the app quit under it) would otherwise read as running for good.
 */
export const SUBAGENT_QUIET_MS = OUTSIDE_STALE_AFTER_MS

/** A failure logged once, so an app-server Orbit cannot ask, or a rollout it cannot read, logs once, not on every scan. */
const logOnce = (message: string): void => warnOnce(message, message)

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
  const children: Thread[] = []
  try {
    // modelProviders []: every provider's, so a session on OpenRouter (its own model provider) has its sub-agents listed too.
    const params = { parentThreadId, sourceKinds: ['subAgentThreadSpawn' as const], useStateDbOnly: true, limit: CODEX_PAGE_SIZE, modelProviders: [] }
    for await (const page of codexThreadPages(codex, params)) children.push(...page)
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
 * Every thread thread/list gives for `params`, archived or not, each once: it gives one or the other per call, and Codex
 * archives a session's sub-agents with the session. Throws when either listing fails.
 */
export async function listArchivedAndNot(codex: CodexCaller, params: Omit<ThreadListParams, 'cursor' | 'archived'>): Promise<Thread[]> {
  const listing = async (archived: boolean): Promise<Thread[]> => {
    const threads: Thread[] = []
    for await (const page of codexThreadPages(codex, { ...params, archived })) threads.push(...page)
    return threads
  }
  return [...new Map((await Promise.all([listing(false), listing(true)])).flat().map((t) => [t.id, t])).values()]
}

/**
 * Of threads listed under `nativeRef`, the ones in its own lineage, in the order they join: a thread joins once its
 * parent has (or when it names none, as the server listed it under this session), grown until it takes in no more. A
 * thread under a descendant outside the listing (an interactive thread with a parent, which has its own card) is that
 * thread's, so it is left out.
 */
export function inLineage(threads: readonly Thread[], nativeRef: string): Thread[] {
  const lineage = new Set([nativeRef])
  const joinedAll: Thread[] = []
  let left = threads
  for (;;) {
    const joined = left.filter((t) => t.parentThreadId === null || lineage.has(t.parentThreadId))
    if (!joined.length) return joinedAll
    for (const t of joined) lineage.add(t.id)
    joinedAll.push(...joined)
    left = left.filter((t) => !lineage.has(t.id))
  }
}

/**
 * The `thread_spawn` sub-agents of a thread at any depth (a sub-agent's own included), archived or not, from the
 * app-server's index alone (no rollout scan). Spawned ones only: Codex's own review, compaction and guardian threads
 * are not work the session handed out. Throws when the listing fails.
 */
async function spawnedDescendants(codex: CodexCaller, nativeRef: string): Promise<Thread[]> {
  // modelProviders []: every provider's, so a session on OpenRouter (its own model provider) has its sub-agents listed too.
  const listed = await listArchivedAndNot(codex, { ancestorThreadId: nativeRef, sourceKinds: ['subAgentThreadSpawn'], useStateDbOnly: true, limit: CODEX_PAGE_SIZE, modelProviders: [] })
  const found = inLineage(listed, nativeRef)
  for (const t of found) if (t.path) remember(childPaths, `${nativeRef}/${t.id}`, t.path)
  return found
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

/** How many sub-agents' rollouts are looked at at once. */
const READ_AT_ONCE = 16

/** Each listed sub-agent's rollout path, by `<session>/<sub-agent>`, so a page of it is read without listing again. */
const childPaths = new Map<string, string>()

/** Each sub-agent rollout's last turn as last read, by its path on disk, with the mtime it was read at: read again only once written. */
const turns = new Map<string, { mtimeMs: number; turn: RolloutTurn }>()

/**
 * Read only, for one open session (never the board's scan): every `thread_spawn` sub-agent of Codex thread
 * `nativeRef`, at any depth, newest started first. The app-server lists them from its index, as the background jobs
 * list does; then each rollout is stat'd and, unless its last read found its turn ended and it has not been written
 * since, its tail read (rolloutLastTurn). One whose turn is open, or that has started none yet, is working while it or
 * its session (written at `sessionActiveAt`) was active lately (subagentAtWork, the rule the Claude reads and the
 * background jobs list share), else unfinished; one whose turn was aborted is stopped; else finished. Codex compresses a
 * rollout only once its thread is done, so a compressed one is finished without being decompressed. A child with no
 * rollout on disk (ephemeral, or gone) is left out: there is nothing to open. A listing that fails throws (the caller
 * keeps what it showed); a rollout Orbit cannot read is left out alone, logged once.
 */
export async function readCodexSubagents(codex: CodexCaller, nativeRef: string, sessionActiveAt: string | null, now = Date.now()): Promise<Subagent[]> {
  const children = await spawnedDescendants(codex, nativeRef)
  const read = await mapLimited(children, READ_AT_ONCE, (c) => subagentOf(c, sessionActiveAt, now))
  return read.filter((s): s is Subagent => s !== null).sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!))
}

async function subagentOf(child: Thread, sessionActiveAt: string | null, now: number): Promise<Subagent | null> {
  if (!child.path) return null
  try {
    const { path, mtimeMs } = await recordOnDisk(child.path)
    if (mtimeMs === null) return null
    const lastActiveAt = new Date(mtimeMs).toISOString()
    let status: SubagentStatus = 'finished'
    let step: Subagent['step'] = null
    if (!isCompressedRecord(path)) {
      const known = turns.get(path)
      const turn = known?.mtimeMs === mtimeMs ? known.turn : await rolloutLastTurn(path)
      if (!turn) return null
      remember(turns, path, { mtimeMs, turn })
      // Whether one not ended is at work depends on the time, so it is decided on every read, never kept.
      if (turn.state === 'open' || turn.state === 'unstarted') {
        status = subagentAtWork(lastActiveAt, sessionActiveAt, now) ? 'working' : 'unfinished'
        if (status === 'working') step = turn.step
      } else status = turn.state === 'aborted' ? 'stopped' : 'finished'
    }
    return {
      id: child.id,
      name: childName(child) ?? 'Sub-agent',
      status,
      startedAt: new Date(child.createdAt * 1000).toISOString(),
      lastActiveAt,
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
 * or compressed: readThreadRecord); null when `id` is not a sub-agent of `nativeRef`, or has no rollout on disk. Its
 * path is the one the last listing gave, unless nothing is there now, when it is listed again.
 */
export async function readCodexSubagentPage(codex: CodexCaller, nativeRef: string, id: string, cursor: string | null): Promise<SubagentPage | null> {
  const key = `${nativeRef}/${id}`
  const found = async (): Promise<string | null> => {
    const listed = childPaths.get(key)
    if (!listed) return null
    const { path, mtimeMs } = await recordOnDisk(listed)
    return mtimeMs === null ? null : path
  }
  // A path the last listing gave can have moved since (Codex moves a rollout when it archives the thread): list again.
  let path = await found()
  if (!path) {
    await spawnedDescendants(codex, nativeRef)
    path = await found()
  }
  if (!path) return null
  const record = await readThreadRecord(path, parseCodexThread)
  return record && pageOf(record.thread.items, cursor, SUBAGENT_PAGE_ITEMS)
}
