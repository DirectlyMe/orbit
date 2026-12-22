import { realpathSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { parseOrbitUrl, runLink } from '../../shared/orbitLinks'
import { isOrbitDriven } from '../../shared/outside'
import { isCliProvider, type Run } from '../../shared/types'
import { MAX_QUERY } from '../outside/sessionSearch'
import { runTitle as displayTitle } from '../sessions'
import { titleCandidates } from '../store/sessionIndex'
import { directoryIdentity } from '../paths'
import { stmt } from '../store/db'
import { getRun, newestRunOf, runTitle } from '../store/runs'
import { assertNotWorker, isDelegatedWorker } from './delegation'
import { currentComposerRequest, ownWords } from './directedChild'

type Session = Run & { nativeRef: string }
type Request = NonNullable<ReturnType<typeof currentComposerRequest>>

// Only the destination of a direct request counts. A link elsewhere in the message,
// a quoted example or a previous turn (even before "yes") grants no send.
const REQUEST = /^(?:(?:can|could|would|will) you )?(?:please )?(?:(?:send|forward|pass|hand|relay)\b[^.!?\n]{0,180}?\bto|message|tell|ask)\s+(.+)$/iu
const QUALIFIED = /\b(?:never|not|don['’]t|instead|unless|except|if|without|wait until|or|(?:a|the) link to)\b/iu
const WITHDRAWN = /\b(?:cancel|scratch that|never mind|nevermind|hold off|(?:do not|don['’]t|never)(?:\s+\w+){0,4}\s+(?:send|forward|pass|hand|relay|message|tell|ask|do it))\b/iu

function destination(text: string) {
  const words = ownWords(text).trim()
  // A later sentence can withdraw the send. Other qualifications may describe the
  // recipient's task, so check them only in the delivery request.
  if (WITHDRAWN.test(words)) return
  const request = words.split(/[\n]|[.!?](?:\s|$)/u, 1)[0]!.replace(/[ \t]+/g, ' ')
  if (QUALIFIED.test(request.replace(/\b(?:do not|don['’]t) wait\b/giu, ''))) return
  const to = REQUEST.exec(request)?.[1]?.replace(/^(?:(?:my|the|this) )?(?:existing )?(?:session(?: called| named)?[: ]+)?/iu, '')
  if (!to) return
  const token = to.replace(/^\[[^\]]*\]\(|^</u, '').split(/\s/u, 1)[0]!.replace(/[)>,:]+$/u, '')
  const link = parseOrbitUrl(token)
  if (link) return { link }
  const title = (/^["“]([^"”]+)["”]/u.exec(to) ?? /^(.+?) session(?:[,:]|$)/iu.exec(to))?.[1]
  if (title) return { title }
}

/** Capture both directory identities before checking reach. Neither path may be
 * redirected while the destination is reopened. */
function pinWorkspace(path: string) {
  const resolved = realpathSync.native(path)
  const identity = directoryIdentity(resolved)
  return () => {
    if (!identity || realpathSync.native(path) !== resolved || directoryIdentity(resolved) !== identity) {
      throw new Error('The handoff workspace changed. Reply to the session in Orbit.')
    }
  }
}

function uniqueSessionTitle(db: DatabaseSync, title: string) {
  if (title.length > MAX_QUERY) return
  let found: Session | undefined
  for (const hit of titleCandidates(db, title, runTitle(title))) {
    if (hit.kind !== 'run') return
    const run = getRun(db, hit.id)
    if (!run?.nativeRef) return
    if (newestRunOf(db, run.provider, run.nativeRef)?.id !== run.id) continue
    if (displayTitle(db, run) !== title) continue
    if (found) return
    found = run as Session
  }
  return found
}

/** Match the agent's address against the destination the user actually requested.
 * Resolve a title before family routing so naming a child preserves its normal rules. */
export function requestedSession(db: DatabaseSync, request: Request, address: string) {
  const to = destination(request.text)
  if (!to) return
  const target = to.link ? newestRunOf(db, to.link.provider, to.link.ref) : uniqueSessionTitle(db, to.title)
  if (!target?.nativeRef) return
  if (runLink(target) !== address && to.title !== address) return
  return { target: target as Session, turn: request.turnSeq, title: to.title }
}

export function namedHandoff(db: DatabaseSync, caller: Session, requested: NonNullable<ReturnType<typeof requestedSession>>) {
  const { target, title, turn } = requested
  if (runLink(caller) === runLink(target)) return
  assertNotWorker(db, caller.id)
  if (!isCliProvider(target.provider) || !isOrbitDriven(target) || isDelegatedWorker(db, target.id)) {
    throw new Error('Choose an existing session Orbit runs that is not an automatic worker.')
  }
  if (stmt(db, 'SELECT 1 FROM side_workspaces WHERE run_id = ?').get(target.id)) {
    throw new Error('Only its parent can message a Scratch session.')
  }
  if (target.extraFolders.length || target.extraFoldersError) {
    throw new Error('That session has additional workspace access. Reply to it in Orbit.')
  }
  const sourceWorkspace = pinWorkspace(caller.folder)
  const destinationWorkspace = pinWorkspace(target.folder)
  const check = (dispatch = false) => {
    const source = getRun(db, caller.id)
    const live = newestRunOf(db, target.provider, target.nativeRef)
    if (!source || source.nativeRef !== caller.nativeRef || source.folder !== caller.folder ||
        source.permissionProfile !== caller.permissionProfile || currentComposerRequest(db, source)?.turnSeq !== turn ||
        !live || live.id !== target.id || !isOrbitDriven(live) || live.folder !== target.folder ||
        live.permissionProfile !== target.permissionProfile || live.extraFolders.length || live.extraFoldersError ||
        isDelegatedWorker(db, live.id) || isDelegatedWorker(db, source.id)) {
      throw new Error('The request or session access changed before the handoff.')
    }
    sourceWorkspace()
    destinationWorkspace()
    if (dispatch && title && uniqueSessionTitle(db, title)?.id !== target.id) {
      throw new Error('The session name changed. Ask for its link.')
    }
  }
  return { turn, check }
}
