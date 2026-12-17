import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isRecord } from '../../../shared/guards'
import { pageOf } from '../../../shared/pages'
import { SUBAGENT_PAGE_ITEMS, subagentAtWork, type Subagent, type SubagentPage, type SubagentStatus } from '../../../shared/subagents'
import { firstLine, textLine } from '../../../shared/text'
import { parseJsonObject } from '../../jsonl'
import { parseClaudeSubagentThread } from '../../outside/thread/claude'
import { FOLD_CHUNK_BYTES, isoAt, readLinesFrom, readThreadRecord, type RecordLine } from '../../outside/thread/tail'
import { stoppableByKey } from '../../serial'
import { mapLimited } from '../../skills/common'
import { blocks, textOf, type Entry } from './history'
import { latestStep, remember, subagentRecords, subagentsDir } from './jobs'

/**
 * Read only, and only when asked for one session (never by the board's scan): a Claude session's subagents, running and
 * finished, and each one's conversation. A subagent's own transcript (`subagents/agent-<id>.jsonl`, a workflow's under
 * `subagents/workflows/<run>/`) is the record of what it did; its metadata beside it names it and says when it
 * finished; the session's transcript adds only how each one ended (its task notification). Nothing is written.
 */

/** A subagent's head is read this far: its first line holds when it started and, often, the prompt it was given. */
const HEAD_BYTES = 64 * 1024
/** How many sessions' and subagents' reads are kept; the oldest read is dropped first. */
const CACHE_MAX = 1000
/** How many subagents are read at once. */
const READ_LIMIT = 16
/** A part of a subagent's id as the CLI writes it: a file name part, never a path (nor `.` or `..`). */
const ID_PART_RE = /^(?!\.\.?$)[\w.:-]+$/
/** A task notification names a job and how it ended. */
const NOTE_RE = /<task-notification>([\s\S]*?)<\/task-notification>/g
const TASK_ID_RE = /<task-id>([\w-]+)<\/task-id>/
const STATUS_RE = /<status>([\w-]+)<\/status>/
/** Only lines holding one of these are parsed when the session's transcript is scanned for how its subagents ended. */
const NOTE_MARK = '<task-notification>'
const MARKS = [NOTE_MARK, '"status":"completed"', '"resumedAgentId"', '"revivedAgentId"']
/** How a subagent the session resumed (SendMessage) stands until it ends again: at work, whatever ended it before. */
const RESUMED = 'resumed'

/** What a subagent's metadata file says, as far as the list uses it. */
interface Meta {
  description?: unknown
  agentType?: unknown
  finished?: unknown
  stoppedByUser?: unknown
  toolUseId?: unknown
  spawnDepth?: unknown
}

/**
 * Per session transcript: where its scan stopped, and how each subagent last ended as it says (a notification's status,
 * `completed` for a call's completed result, RESUMED once resumed since), by agent (task) id and by call id.
 */
interface EndScan {
  next: number
  size: number
  mtimeMs: number
  byTask: Map<string, string>
  byCall: Map<string, string>
}

/** A subagent's head: when it started, and the first line of its prompt (null when not looked for or not found). */
interface Head {
  startedAt: string | null
  prompt: string | null
}

const heads = new Map<string, Head>()
const metas = new Map<string, { mtimeMs: number; meta: Meta | null }>()
const ends = new Map<string, EndScan>()
/** A scan of a session's transcript under way: reads asked for meanwhile join it rather than scan too. */
const scanning = stoppableByKey<string>()

/**
 * Every subagent the session whose transcript is at `transcriptPath` started, running or finished, newest started
 * first; [] when it has none, or its folder is missing or cannot be read. A subagent's status comes from its records
 * only (SubagentStatus): its metadata's `finished` or `stoppedByUser`, else how its session's transcript says it ended,
 * else at work while it or its session was written lately (subagentAtWork, the background jobs list's rule), else
 * unfinished.
 */
export async function readClaudeSubagents(transcriptPath: string, now = Date.now()): Promise<Subagent[]> {
  let records: string[]
  try {
    records = await subagentRecords(transcriptPath)
  } catch {
    return []
  }
  if (records.length === 0) return []
  const ending = await sessionEndings(transcriptPath)
  const sessionActiveAt = ending ? new Date(ending.mtimeMs).toISOString() : null
  const root = subagentsDir(transcriptPath)
  const read = await mapLimited(records, READ_LIMIT, (path) => readOne(path, root, ending, sessionActiveAt, now).catch(() => null))
  return read
    .filter((r): r is { agent: Subagent; startMs: number } => r !== null)
    .sort((a, b) => b.startMs - a.startMs)
    .map((r) => r.agent)
}

async function readOne(path: string, root: string, ending: EndScan | null, sessionActiveAt: string | null, now: number): Promise<{ agent: Subagent; startMs: number } | null> {
  const agentId = basename(path).replace(/^agent-/, '').replace(/\.jsonl$/, '')
  const folder = dirname(path)
  const workflowRunId = folder === root ? null : basename(folder)
  const [meta, activity] = await Promise.all([readMeta(path.replace(/\.jsonl$/, '.meta.json')), latestStep(path)])
  if (!activity) return null
  const description = textLine(meta?.description)
  const head = await readHead(path, description === null)
  const ended = (ending && (ending.byTask.get(agentId) ?? (typeof meta?.toolUseId === 'string' ? ending.byCall.get(meta.toolUseId) : undefined))) ?? null
  const status = statusOf(meta, ended, activity.at, sessionActiveAt, now)
  const agent: Subagent = {
    id: workflowRunId ? `${workflowRunId}/${agentId}` : agentId,
    name: description ?? head.prompt ?? textLine(meta?.agentType) ?? 'Subagent',
    status,
    startedAt: head.startedAt,
    lastActiveAt: activity.at,
    step: status === 'working' && (activity.tool || activity.text) ? { tool: activity.tool, text: activity.text } : null,
    workflowRunId,
    depth: typeof meta?.spawnDepth === 'number' && meta.spawnDepth >= 1 ? meta.spawnDepth : 1,
  }
  return { agent, startMs: head.startedAt ? Date.parse(head.startedAt) : 0 }
}

function statusOf(meta: Meta | null, ended: string | null, lastActiveAt: string | null, sessionActiveAt: string | null, now: number): SubagentStatus {
  const atWork = () => (subagentAtWork(lastActiveAt, sessionActiveAt, now) ? 'working' : 'unfinished')
  // Resumed since it last ended: its metadata may still say how that run ended.
  if (ended === RESUMED) return atWork()
  if (meta?.finished === true) return 'finished'
  if (meta?.stoppedByUser === true) return 'stopped'
  if (ended === 'completed') return 'finished'
  // Ended without finishing: stopped by a person or its session, or failed.
  if (ended === 'killed' || ended === 'stopped' || ended === 'failed') return 'stopped'
  return ended ? 'unfinished' : atWork()
}

/** A subagent's metadata, read again only when its file changed (it gains `finished` when it ends); null when it has none. */
async function readMeta(path: string): Promise<Meta | null> {
  let mtimeMs: number
  try {
    ;({ mtimeMs } = await stat(path))
  } catch {
    return null
  }
  const known = metas.get(path)
  if (known && known.mtimeMs === mtimeMs) return known.meta
  let meta: Meta | null = null
  try {
    meta = parseJsonObject<Meta>(await readFile(path, 'utf8'))
  } catch {
    // Unreadable now: a miss, read again next time.
  }
  remember(metas, path, { mtimeMs, meta }, CACHE_MAX)
  return meta
}

/**
 * When a subagent's transcript began (its first line's time) and, when `wantPrompt`, the first line of the prompt it
 * was given (its first user line's text), from its head. Kept once found, or once the head window is full without it
 * (a prompt longer than the window never will be); a head whose prompt is not written yet is read again next time.
 */
async function readHead(path: string, wantPrompt: boolean): Promise<Head> {
  const known = heads.get(path)
  if (known && (known.prompt !== null || !wantPrompt)) return known
  const read = await readLinesFrom(path, 0, HEAD_BYTES)
  let startedAt: string | null = null
  let prompt: string | null = null
  for (const line of read?.lines ?? []) {
    const e = parseJsonObject<Entry>(line.text)
    if (!e) continue
    startedAt ??= isoAt(e.timestamp)
    if (!wantPrompt) break
    if (e.type === 'user' && !blocks(e.message?.content).some((b) => b.type === 'tool_result')) {
      prompt = textLine(firstLine(textOf(e.message?.content)) ?? '')
      break
    }
  }
  const head = { startedAt, prompt }
  if (!wantPrompt ? startedAt !== null : prompt !== null || (read?.size ?? 0) >= HEAD_BYTES) remember(heads, path, head, CACHE_MAX)
  return head
}

/**
 * How the session's subagents ended, as its transcript says: each `<task-notification>` by task id (a background
 * agent's id) with its status, each completed Agent call result by its agent's id and its call id (a foreground agent's
 * `toolUseId`), and each resume by the resumed agent's id. Scanned once, FOLD_CHUNK_BYTES at a time, then only what was
 * written since; a transcript that shrank is scanned again. Lines that hold none of MARKS are not parsed. Null when it
 * cannot be read.
 */
function sessionEndings(path: string): Promise<EndScan | null> {
  return scanning.run(path, () => scanEndings(path))
}

async function scanEndings(path: string): Promise<EndScan | null> {
  const known = ends.get(path)
  const fresh = (): EndScan => ({ next: 0, size: 0, mtimeMs: 0, byTask: new Map(), byCall: new Map() })
  let scan = known ?? fresh()
  try {
    scan.mtimeMs = (await stat(path)).mtimeMs
    for (let budget = FOLD_CHUNK_BYTES; ; ) {
      const read = await readLinesFrom(path, scan.next, budget)
      if (!read) return null
      if (read.size < scan.size) {
        scan = fresh()
        continue
      }
      for (const line of read.lines) noteEnding(line, scan)
      scan.next = read.next
      scan.size = read.size
      if (read.next >= read.size || (read.lines.length === 0 && read.size <= scan.next + budget)) break
      // A line longer than the budget is read whole on a later pass.
      budget = read.lines.length === 0 ? budget * 2 : FOLD_CHUNK_BYTES
    }
  } catch {
    return known ?? null
  }
  remember(ends, path, scan, CACHE_MAX)
  return scan
}

function noteEnding(line: RecordLine, scan: EndScan): void {
  if (!MARKS.some((m) => line.text.includes(m))) return
  const e = parseJsonObject<Entry & { toolUseResult?: unknown }>(line.text)
  if (!e || e.isSidechain) return
  if (line.text.includes(NOTE_MARK)) {
    const text = e.type === 'queue-operation' && typeof e.content === 'string' ? e.content : textOf(e.message?.content)
    for (const [, body] of text.matchAll(NOTE_RE)) {
      const id = TASK_ID_RE.exec(body!)?.[1]
      const status = STATUS_RE.exec(body!)?.[1]
      if (id && status) scan.byTask.set(id, status)
    }
  }
  if (e.type !== 'user' || !isRecord(e.toolUseResult)) return
  const r = e.toolUseResult
  const resumed = [r['resumedAgentId'], r['revivedAgentId']].find((v): v is string => typeof v === 'string')
  if (resumed) scan.byTask.set(resumed, RESUMED)
  if (r['status'] !== 'completed') return
  if (typeof r['agentId'] === 'string') scan.byTask.set(r['agentId'], 'completed')
  for (const b of blocks(e.message?.content)) if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') scan.byCall.set(b.tool_use_id, 'completed')
}

/** The transcript of subagent `id` (Subagent.id) of the session at `transcriptPath`; null when the id is not one. */
function subagentPath(transcriptPath: string, id: string): string | null {
  const parts = id.split('/')
  if (parts.length > 2 || !parts.every((p) => ID_PART_RE.test(p))) return null
  const root = subagentsDir(transcriptPath)
  return parts.length === 2 ? join(root, 'workflows', parts[0]!, `agent-${parts[1]}.jsonl`) : join(root, `agent-${parts[0]}.jsonl`)
}

/**
 * A page of subagent `id`'s conversation, as thread items, oldest first: the newest SUBAGENT_PAGE_ITEMS for a null
 * cursor, else those before the item whose id is the cursor. Its transcript is read as a session's is (readThreadRecord:
 * once, then only what was written since). Null when it has no transcript (or the id is not a subagent's); an empty page
 * when the cursor is not in it (the conversation changed under it).
 */
export async function readClaudeSubagentPage(transcriptPath: string, id: string, cursor: string | null): Promise<SubagentPage | null> {
  const path = subagentPath(transcriptPath, id)
  if (!path) return null
  const record = await readThreadRecord(path, parseClaudeSubagentThread)
  if (!record) return null
  return pageOf(record.thread.items, cursor, SUBAGENT_PAGE_ITEMS)
}
