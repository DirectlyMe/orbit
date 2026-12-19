import { existsSync, realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { sessionRefKey } from '../../shared/board'
import { SOURCE_LABEL } from '../../shared/commands'
import { maskCredentials } from '../../shared/contextualReply'
import { parseModelId } from '../../shared/modelFamilies'
import { catalog, findModel } from '../../shared/models'
import { expandHome, isOrbitDriven } from '../../shared/outside'
import { escapeRegExp } from '../../shared/text'
import type { AgentChoice, Run } from '../../shared/types'
import { tooBroad } from '../approvals/protocol'
import { mayTouchInBackground } from '../backgroundAccess'
import { directoryIdentity, isInside, orbitHome, realOrSelf } from '../paths'
import type { DeliveryGuard } from '../providers/types'
import { recentFolders } from '../sessions'
import { stmt } from '../store/db'
import { getRun } from '../store/runs'
import { assertNotWorker } from './delegation'

export interface ChildRequestIntent {
  agent: string | null
  project: string | null
}

/** The host's separate, tool-free judgment, given only the marked composer request. */
export type JudgeChildRequest = (input: string, check: () => void) => Promise<ChildRequestIntent | null>

// Case and word separators let "Field Notes" name "field-notes". Folder contents and activity do not vote.
const projectKey = (name: string) => name.normalize('NFC').toLowerCase().replace(/[\s_-]+/g, '')

export function resolveChildProject(db: DatabaseSync, folder: string, home: string): string {
  const path = expandHome(folder, home)
  if (isAbsolute(path)) return path
  const key = projectKey(folder)
  if (folder.includes('/') || !key) throw new Error('Use an absolute path or a project folder name.')
  const matches = [...new Set(recentFolders(db, 'background', Infinity, (path) => projectKey(basename(path)) === key)
    .map((path) => mayTouchInBackground(path) ? realOrSelf(path) : path))]
  if (matches.length === 1) return matches[0]!
  throw new Error(matches.length
    ? `More than one project in session history is named "${folder}". Ask the user for its absolute path.`
    : `No project in session history is named "${folder}". Use the project’s absolute path.`)
}

/** Only a Mac composer message that began the current turn can authorize a start. A steer supersedes it without
 * granting a new start, since some providers may queue steers or continue on their own. */
export function currentComposerRequest(db: DatabaseSync, run: Run) {
  if (run.status !== 'running' || run.stopping || !isOrbitDriven(run)) return
  const events = stmt(db, `SELECT seq, type, json_extract(payload, '$.composerRequest') AS request,
      json_extract(payload, '$.steer') AS steer, json_extract(payload, '$.replayed') AS replayed FROM events
    WHERE run_id = ? AND (type IN ('turn.started', 'turn.completed', 'run.failed', 'delivery.uncertain')
      OR (type = 'message' AND json_extract(payload, '$.role') = 'user' AND json_extract(payload, '$.historical') IS NULL))
    ORDER BY seq DESC LIMIT 2`).all(run.id) as { seq: number; type: string; request: string | null; steer: number | null; replayed: number | null }[]
  const [start, message] = events
  if (start?.type === 'turn.started' && !start.replayed && message?.type === 'message' && !message.steer && message.request?.trim()) {
    return { seq: message.seq, turnSeq: start.seq, text: message.request }
  }
}

interface ProjectGrant {
  folder: string
  identity: string
}

function projectIdentity(folder: string): string | null {
  try {
    return realpathSync.native(folder) === folder ? directoryIdentity(folder) : null
  } catch {
    return null
  }
}

/** Verify the exact project again before creating the child or delivering any turn to it. */
function checkProject(grant: ProjectGrant) {
  if (projectIdentity(grant.folder) !== grant.identity) throw new Error('The approved project folder changed. Choose the folder again in Orbit.')
}

// Avoid truncating away a condition, and bound the data sent to the model.
const MAX_INTENT_TEXT = 12_000

// These characters join identifiers and path components. A period also joins when followed by an identifier,
// as in a model version or a file extension, and can otherwise end a sentence.
const MENTION_CHAR = String.raw`[\p{L}\p{M}\p{N}\p{Pd}_+/~@%\\]`
function wholeMentions(text: string, mention: string) {
  if (!mention.trim() || mention !== mention.trim()) return []
  const literal = escapeRegExp(mention)
  const pattern = new RegExp(`(?<!${MENTION_CHAR})(?<!${MENTION_CHAR}\\.)${literal}(?!${MENTION_CHAR}|\\.${MENTION_CHAR})`, 'gu')
  return [...text.matchAll(pattern)]
}

const CLOSE_QUOTE = new Map([['"', '"'], ["'", "'"], ['`', '`'], ['“', '”'], ['‘', '’']])
function requestedProject(db: DatabaseSync, text: string, project: string, home: string): boolean {
  return wholeMentions(text, project).some(({ index }) => {
    const close = CLOSE_QUOTE.get(text.charAt(index - 1))
    const after = text.slice(index + project.length)
    if (close) return after.startsWith(close)
    if (/^[ \t]*(?:$|[.,;:!?\n)\]}])/u.test(after)) return true
    // A connector may also belong to a longer project (e.g. "Notes for Work"). Refuse a truncated
    // extraction when the longer name is in session history, even if the shorter one is unique.
    if (!/^[ \t]+(?:to|and|for|with|using|on|in|from|under|so|then|repo|repository|project|folder|directory)\b/iu.test(after)) return false
    const path = expandHome(project, home)
    if (isAbsolute(path)) {
      // A path need not be in history. Check only possible continuations of its last component,
      // without listing the parent folder or following the task text into another directory.
      const rest = after.slice(0, 255).split(/[/\n]/, 1)[0]!
      for (const end of rest.matchAll(/\S(?=\s|[.,;:!?)]|$)/gu)) {
        if (existsSync(path + rest.slice(0, end.index + 1))) return false
      }
      return true
    }
    const key = projectKey(basename(project))
    const continuation = projectKey(after.slice(0, 512))
    return !recentFolders(db, 'background', 1, (path) => {
      const other = projectKey(basename(path))
      return other.length > key.length && other.startsWith(key) && continuation.startsWith(other.slice(key.length))
    }).length
  })
}

// A family name or provider returned on its own cannot discard an adjacent version, including an undiscovered one.
const VERSION_BEFORE = /\d[\s\[("'“‘`*]+$/u
const VERSION_AFTER = /^[\s\[("'“‘`*,]+(?:(?:gpt|gemini)[ -]|v(?:ersion\s+)?)?\d/iu
const modelSpelling = (name: string) => name.toLowerCase().replace(/\s+/g, '-')

function requestedAgent(text: string, agent: string, choice: AgentChoice): boolean {
  const mentions = wholeMentions(text, agent)
  if (!mentions.length || mentions.some(({ index }) =>
    VERSION_BEFORE.test(text.slice(0, index)) || VERSION_AFTER.test(text.slice(index + agent.length)))) return false

  const name = modelSpelling(agent)
  const model = findModel(choice.model, choice.provider)
  if (name === modelSpelling(choice.model) || (model && name === modelSpelling(model.label))) return true
  if (model?.route) return false
  if (name === choice.provider || name === modelSpelling(SOURCE_LABEL[choice.provider]) ||
      (choice.provider === 'claude' && name === 'claude-code')) {
    // Do not infer a model from the task subject (e.g. "review the GPT release notes"). A model
    // selection in the launch instructions requires a model verdict, even without a version.
    const families = new Set(['gpt', 'gemini'])
    for (const { provider, id } of catalog()) {
      const parsed = parseModelId(provider, id)
      if (parsed) families.add(parsed.family)
    }
    const models = [...families].map(escapeRegExp).join('|')
    const selection = new RegExp(String.raw`\b(?:using|use|with|on|via|model|${escapeRegExp(agent)})[\s:=("'“‘\x60]+(?:${models})\b(?!['’]s\b)`, 'iu')
    return !selection.test(text)
  }
  const parsed = parseModelId(choice.provider, choice.model)
  if (parsed && (name === parsed.family || name === `${parsed.family}-${parsed.version.join('.')}`)) return true
  return /^\p{L}{3,}$/u.test(name) && model?.label.toLowerCase().split(/\s+/).includes(name) === true
}

export async function approveChildProject(
  db: DatabaseSync,
  parent: Run & { nativeRef: string },
  choice: AgentChoice,
  accepted: NonNullable<ReturnType<typeof currentComposerRequest>>,
  folder: string,
  home: string,
  judge: JudgeChildRequest,
  signal?: AbortSignal,
) {
  if (accepted.text.length > MAX_INTENT_TEXT || isInside(realOrSelf(orbitHome()), folder)) return
  const identity = projectIdentity(folder)
  if (!identity) return
  const grant = { folder, identity }
  let creation: 'pending' | 'creating' | 'cancelled' = 'pending'
  const check = () => {
    signal?.throwIfAborted()
    if (creation === 'cancelled') throw new Error('The earlier side session launch ended before creation.')
    const live = getRun(db, parent.id)
    const current = live && currentComposerRequest(db, live)
    if (!live || live.nativeRef !== parent.nativeRef || live.folder !== parent.folder ||
        live.permissionProfile !== parent.permissionProfile || current?.turnSeq !== accepted.turnSeq ||
        current.seq !== accepted.seq || stmt(db, 'SELECT 1 FROM shift_items WHERE run_id = ?').get(parent.id)) {
      throw new Error('The user request changed before the side session started.')
    }
    assertNotWorker(db, parent.id)
    checkProject(grant)
  }
  check()
  const intent = await judge(JSON.stringify({ composerRequest: maskCredentials(accepted.text) }), check).catch(() => null)
  check()
  const { agent, project } = intent ?? {}
  if (typeof agent !== 'string' || !requestedAgent(accepted.text, agent, choice) ||
      typeof project !== 'string' || !requestedProject(db, accepted.text, project, home)) return
  try {
    const reference = resolveChildProject(db, project, home)
    if (tooBroad(reference, home) || await realpath(reference) !== folder) return
  } catch {
    return
  }
  let reserved: string | undefined
  const guard: DeliveryGuard = Object.assign(check, {
    requiresFreshInputs: true,
    onNativeCreate: () => { creation = 'creating' },
  })
  return {
    guard,
    claim(child: Run) {
      // Consume this launch for the requested provider and project even if the provider's delivery is uncertain.
      const inserted = stmt(db, `INSERT INTO directed_child_projects
        (run_id, parent_key, request_run_id, request_seq, provider, folder, identity) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (request_run_id, request_seq, provider, folder) DO NOTHING`)
        .run(child.id, sessionRefKey(parent.provider, parent.nativeRef), parent.id, accepted.seq, child.provider, folder, identity)
      if (inserted.changes === 0) throw new Error('This request already started a child for this provider and project. Check its session in Orbit.')
      reserved = child.id
    },
    releaseBeforeCreate() {
      // Once the provider may have received creation, even a timeout with no native ref can be a live child.
      if (reserved && creation === 'pending' && !getRun(db, reserved)?.nativeRef) {
        // Aborted provider preparation can still reach its creation hook after the tool call has ended.
        creation = 'cancelled'
        stmt(db, 'DELETE FROM directed_child_projects WHERE run_id = ?').run(reserved)
      }
    },
  }
}

/** Only the parent can send into the approved child and only within its original project scope. */
export function directedChildGuard(db: DatabaseSync, parent: Run & { nativeRef: string }, child: Run & { nativeRef: string }) {
  const grant = stmt(db, 'SELECT folder, identity FROM directed_child_projects WHERE run_id = ? AND parent_key = ?')
    .get(child.id, sessionRefKey(parent.provider, parent.nativeRef)) as ProjectGrant | undefined
  if (!grant) return
  return () => {
    const live = getRun(db, child.id)
    if (!live || live.nativeRef !== child.nativeRef || live.folder !== grant.folder || live.extraFolders.length ||
        live.extraFoldersError || (live.permissionProfile === 'full' && parent.permissionProfile !== 'full')) {
      throw new Error('The side session’s access changed. Reply to it in Orbit.')
    }
    checkProject(grant)
  }
}
