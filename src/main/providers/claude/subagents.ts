import { open, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isRecord } from '../../../shared/guards'
import { SUBAGENT_PAGE_ITEMS, subagentAtWork, type Subagent, type SubagentPage, type SubagentStatus } from '../../../shared/subagents'
import { textLine } from '../../../shared/text'
import type { ThreadItem } from '../../../shared/thread'
import type { SessionStep } from '../../../shared/types'
import { parseJsonObject } from '../../jsonl'
import { parseClaudeSubagentThread } from '../../outside/thread/claude'
import { FOLD_CHUNK_BYTES, readLinesFrom, readTailLines, readThreadRecord, type RecordLine } from '../../outside/thread/tail'
import { blocks, NEWLINE, textOf, type Entry } from './history'
import { stepOf, subagentRecords, subagentsDir } from './jobs'

/**
 * Read only, and only when asked for one session (never by the board's scan): a Claude session's subagents, running and
 * finished, and each one's conversation. A subagent's own transcript (`subagents/agent-<id>.jsonl`, a workflow's under
 * `subagents/workflows/<run>/`) is the record of what it did; its metadata beside it names it and says when it
 * finished; the session's transcript adds only how each one ended (its task notification). Nothing is written.
 */

/** A subagent's head is read this far: its first line holds when it started and, often, the prompt it was given. */
const HEAD_BYTES = 256 * 1024
/** Its tail is read this far for when it was last written and its latest step. */
const TAIL_BYTES = 64 * 1024
/** How many entries each cache keeps; the oldest read is dropped first. */
const CACHE_MAX = 1000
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
  byTask: Map<string, string>
  byCall: Map<string, string>
}

const remember = <K, V>(cache: Map<K, V>, key: K, value: V): void => {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
}

const heads = new Map<string, { startedAt: string | null; prompt: string | null }>()
const tails = new Map<string, { size: number; mtimeMs: number; lastActiveAt: string | null; step: SessionStep | null }>()
const metas = new Map<string, { mtimeMs: number; meta: Meta | null }>()
const ends = new Map<string, EndScan>()
/** A scan of a session's transcript under way, so reads asked for meanwhile wait on it rather than scan too. */
const scanning = new Map<string, Promise<EndScan | null>>()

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
  const [ending, sessionActiveAt] = await Promise.all([sessionEndings(transcriptPath), modifiedAt(transcriptPath)])
  const root = subagentsDir(transcriptPath)
  const read = await Promise.all(records.map((path) => readOne(path, root, ending, sessionActiveAt, now).catch(() => null)))
  const list = read.filter((s): s is Subagent => s !== null)
  const started = (s: Subagent) => (s.startedAt ? Date.parse(s.startedAt) || 0 : 0)
  return list.sort((a, b) => started(b) - started(a))
}

async function readOne(path: string, root: string, ending: EndScan | null, sessionActiveAt: string | null, now: number): Promise<Subagent | null> {
  const agentId = basename(path).replace(/^agent-/, '').replace(/\.jsonl$/, '')
  const folder = dirname(path)
  const workflowRunId = folder === root ? null : basename(folder)
  const [meta, head, tail] = await Promise.all([readMeta(path.replace(/\.jsonl$/, '.meta.json')), readHead(path), readTail(path)])
  if (!tail) return null
  const ended = (ending && (ending.byTask.get(agentId) ?? (typeof meta?.toolUseId === 'string' ? ending.byCall.get(meta.toolUseId) : undefined))) ?? null
  const status = statusOf(meta, ended, tail.lastActiveAt, sessionActiveAt, now)
  return {
    id: workflowRunId ? `${workflowRunId}/${agentId}` : agentId,
    name: textLine(meta?.description) ?? head.prompt ?? textLine(meta?.agentType) ?? 'Subagent',
    status,
    startedAt: head.startedAt,
    lastActiveAt: tail.lastActiveAt,
    step: status === 'working' ? tail.step : null,
    workflowRunId,
    depth: typeof meta?.spawnDepth === 'number' && meta.spawnDepth >= 1 ? meta.spawnDepth : 1,
  }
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

/** A file's last write, ISO; null when it cannot be read. */
async function modifiedAt(path: string): Promise<string | null> {
  try {
    return new Date((await stat(path)).mtimeMs).toISOString()
  } catch {
    return null
  }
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
  remember(metas, path, { mtimeMs, meta })
  return meta
}

/**
 * When a subagent's transcript began (its first line's time) and the first line of the prompt it was given (its first
 * user line's text), from its head; kept once both are found (a head never changes).
 */
async function readHead(path: string): Promise<{ startedAt: string | null; prompt: string | null }> {
  const known = heads.get(path)
  if (known) return known
  const handle = await open(path, 'r')
  let buf: Buffer
  let full: boolean
  try {
    buf = Buffer.allocUnsafe(HEAD_BYTES)
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0)
    buf = buf.subarray(0, bytesRead)
    full = bytesRead === HEAD_BYTES
  } finally {
    await handle.close()
  }
  let startedAt: string | null = null
  let prompt: string | null = null
  for (let from = 0; from < buf.length && prompt === null; ) {
    const nl = buf.indexOf(NEWLINE, from)
    if (nl === -1) break
    const e = parseJsonObject<Entry>(buf.subarray(from, nl).toString('utf8'))
    from = nl + 1
    if (!e) continue
    if (startedAt === null && typeof e.timestamp === 'string' && !Number.isNaN(Date.parse(e.timestamp))) startedAt = e.timestamp
    if (e.type === 'user' && !blocks(e.message?.content).some((b) => b.type === 'tool_result')) prompt = textLine(firstLine(textOf(e.message?.content)))
  }
  const head = { startedAt, prompt }
  // Kept once its prompt is found, or when the window is full without one (a prompt longer than the window never will
  // be); a head whose prompt is not written yet is read again next time.
  if (prompt !== null || full) remember(heads, path, head)
  return head
}

const firstLine = (text: string): string => text.trim().split('\n', 1)[0] ?? ''

/**
 * When a subagent's transcript was last written (its newest line's time) and its latest step (stepOf), from its tail;
 * read again only when the file changed. Null when it has no transcript.
 */
async function readTail(path: string): Promise<{ lastActiveAt: string | null; step: SessionStep | null } | null> {
  let size: number
  let mtimeMs: number
  try {
    ;({ size, mtimeMs } = await stat(path))
  } catch {
    return null
  }
  const known = tails.get(path)
  if (known && known.size === size && known.mtimeMs === mtimeMs) return known
  const read = await readTailLines(path, TAIL_BYTES)
  if (!read) return null
  let lastActiveAt: string | null = null
  let step: SessionStep | null = null
  for (let i = read.lines.length - 1; i >= 0 && (lastActiveAt === null || step === null); i--) {
    const e = parseJsonObject<Entry>(read.lines[i]!.text)
    if (!e) continue
    if (lastActiveAt === null && typeof e.timestamp === 'string' && !Number.isNaN(Date.parse(e.timestamp))) lastActiveAt = e.timestamp
    step ??= stepOf(e)
  }
  // A newest line longer than the window leaves no whole line to read: the file's own last write stands in.
  const tail = { size, mtimeMs, lastActiveAt: lastActiveAt ?? new Date(mtimeMs).toISOString(), step }
  remember(tails, path, tail)
  return tail
}

/**
 * How the session's subagents ended, as its transcript says: each `<task-notification>` by task id (a background
 * agent's id) with its status, each completed Agent call result by its agent's id and its call id (a foreground agent's
 * `toolUseId`), and each resume by the resumed agent's id. Scanned once, FOLD_CHUNK_BYTES at a time, then only what was
 * written since; a transcript that shrank is scanned again. Lines that hold none of MARKS are not parsed. Null when it
 * cannot be read.
 */
function sessionEndings(path: string): Promise<EndScan | null> {
  const pending = scanning.get(path)
  if (pending) return pending
  const scan = scanEndings(path).finally(() => scanning.delete(path))
  scanning.set(path, scan)
  return scan
}

async function scanEndings(path: string): Promise<EndScan | null> {
  const known = ends.get(path)
  const fresh = (): EndScan => ({ next: 0, size: 0, byTask: new Map(), byCall: new Map() })
  let scan = known ?? fresh()
  try {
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
  remember(ends, path, scan)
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
  return pageOf(record.thread.items, cursor)
}

/** The page of `items` ending before the item `cursor` names (the newest page for null), and the cursor of the page before it. */
export function pageOf(items: readonly ThreadItem[], cursor: string | null, size = SUBAGENT_PAGE_ITEMS): SubagentPage {
  const end = cursor === null ? items.length : items.findIndex((i) => i.id === cursor)
  if (end === -1) return { messages: [], earlier: null }
  const start = Math.max(0, end - size)
  return { messages: items.slice(start, end), earlier: start > 0 ? items[start]!.id : null }
}
