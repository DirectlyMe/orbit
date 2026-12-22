import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isProjectRefusal, type ClaudeProjectConversationRef, type ClaudeProjectSessionChange, type ClaudeProjectSessionSettings, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import { isRecord, trimmedText } from '../../shared/guards'
import { baseModelId } from '../../shared/models'
import type { OrbitBridge } from '../../shared/types'
import { usePollWhileShown } from './usePollWhileShown'

/** The selected session and its write access, supplied by the project listing. */
export const ProjectSessionAccess = createContext<{
  writable: boolean
  matches(status: ClaudeProjectsStatus): boolean
} | null>(null)

const SKIPPED = 'The settings change was skipped because the session could no longer be verified.'
const UNCONFIRMED = 'Could not confirm the settings change.'

function newScope() {
  return {
    known: null as ClaudeProjectSessionSettings | null,
    pending: new Set<ClaudeProjectSessionChange>(),
    revision: 0,
    invalidThrough: 0,
    tail: Promise.resolve(),
  }
}

function validSettings(settings: unknown): settings is ClaudeProjectSessionSettings {
  return isRecord(settings) && [settings.model, settings.effort, settings.answeredBy]
    .every((value) => value === null || trimmedText(value) !== null)
}

function confirmed(settings: ClaudeProjectSessionSettings, change: ClaudeProjectSessionChange) {
  return 'model' in change
    ? settings.model !== null && baseModelId(settings.model) === baseModelId(change.model)
    : settings.effort === change.effort
}

/** Poll the selected session and layer pending picks over the last answer while writes run in click order. */
export function useSessionSettings(
  { claudeProjects }: Required<Pick<OrbitBridge, 'claudeProjects'>>,
  { projectId, threadId }: ClaudeProjectConversationRef,
): { settings: ClaudeProjectSessionSettings | null; change(change: ClaudeProjectSessionChange): Promise<void> } {
  const access = useContext(ProjectSessionAccess)
  const ref = useMemo(() => ({ projectId, threadId }), [projectId, threadId])
  const scope = useMemo(newScope, [claudeProjects, ref, access])
  const active = useRef<typeof scope | null>(null)
  const [shown, setShown] = useState<{ scope: typeof scope; settings: ClaudeProjectSessionSettings | null } | null>(null)
  useLayoutEffect(() => {
    active.current = scope
    return () => { active.current = null }
  }, [scope])

  const show = useCallback(() => {
    const { known, pending } = scope
    const settings = known && [...pending].reduce((settings, pick) => ({ ...settings, ...pick }), known)
    setShown({ scope, settings })
  }, [scope])

  const read = useCallback(async () => {
    const revision = scope.revision
    const writing = scope.pending.size > 0
    const settings = await claudeProjects.sessionSettings(ref)
    // A poll overlapping any pick can predate its result, including a failed pick's rollback.
    if (active.current !== scope || writing || revision !== scope.revision) return
    if (!validSettings(settings)) throw new Error('Could not read session settings.')
    scope.known = settings
    show()
  }, [claudeProjects, ref, scope, show])
  usePollWhileShown(read)

  const matchesSession = useCallback(async () => {
    if (!access) return true
    try {
      const status = await claudeProjects.status()
      return !!status && access.matches(status)
    } catch {
      return false
    }
  }, [access, claudeProjects])

  const change = useCallback(async (pick: ClaudeProjectSessionChange) => {
    if (active.current !== scope) return
    if (access && !access.writable) throw new Error('This session is read-only.')
    const entry = { ...pick }
    scope.pending.add(entry)
    const revision = ++scope.revision
    show()

    const write = async () => {
      try {
        if (active.current !== scope) return
        if (revision <= scope.invalidThrough) throw new Error(SKIPPED)
        if (access) {
          // The listing can change before its next render. Check it again before sending a waiting pick.
          const matches = await matchesSession()
          if (active.current !== scope) return
          if (!matches) {
            scope.invalidThrough = scope.revision
            throw new Error(SKIPPED)
          }
        }

        let result: unknown
        let detail = ''
        try {
          result = await claudeProjects.changeSession(ref, entry)
        } catch (err) {
          detail = ' ' + errorMessage(err)
        }
        if (active.current !== scope) return
        if (isProjectRefusal(result)) throw new Error(result.error)
        if (isRecord(result) && result.ok === true && !result.unsure && result.statusCode === undefined
          && validSettings(result.settings) && result.settings.model && confirmed(result.settings, entry)) {
          scope.known = result.settings
          return
        }

        let settings: unknown
        try {
          settings = await claudeProjects.sessionSettings(ref)
        } catch {
          // The last verified settings are all we have.
        }
        if (active.current !== scope) return
        if (access) {
          // The read can finish after the conversation has been rebound while the old listing still renders.
          const matches = await matchesSession()
          if (active.current !== scope) return
          if (!matches) {
            scope.invalidThrough = scope.revision
            throw new Error(UNCONFIRMED + ' The session could no longer be verified.')
          }
        }
        // Losing the model here would also remove the control that displays the error.
        if (!validSettings(settings) || !settings.model) throw new Error(UNCONFIRMED + detail)
        scope.known = settings
        if (!confirmed(settings, entry)) {
          throw new Error(UNCONFIRMED + ' The session reported a different setting than the one selected.')
        }
      } finally {
        scope.pending.delete(entry)
        if (active.current === scope) show()
      }
    }

    const done = scope.tail.then(write)
    scope.tail = done.catch(() => {})
    await done
  }, [access, claudeProjects, matchesSession, ref, scope, show])

  return { settings: shown?.scope === scope ? shown.settings : null, change }
}
