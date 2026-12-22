import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ClaudeProjectConversationRef, ClaudeProjectSessionChange, ClaudeProjectSessionChangeResult, ClaudeProjectSessionSettings, ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import { baseModelId } from '../../shared/models'
import type { OrbitBridge } from '../../shared/types'
import { usePollWhileShown } from './usePollWhileShown'

/** The selected session and its write access, supplied by the project listing. */
export const ProjectSessionAccess = createContext<{
  writable: boolean
  matches(status: ClaudeProjectsStatus): boolean
} | null>(null)

const SKIPPED = 'The settings change was skipped because the session could no longer be verified.'

function newScope() {
  return {
    known: null as ClaudeProjectSessionSettings | null,
    pending: new Set<ClaudeProjectSessionChange>(),
    revision: 0,
    invalidThrough: 0,
    tail: Promise.resolve(),
  }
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
    scope.known = settings
    show()
  }, [claudeProjects, ref, scope, show])
  usePollWhileShown(read)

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
          let status: ClaudeProjectsStatus | undefined
          try {
            status = await claudeProjects.status()
          } catch {
            // A failed read cannot establish the current binding.
          }
          if (active.current !== scope) return
          if (!status || !access.matches(status)) {
            scope.invalidThrough = scope.revision
            throw new Error(SKIPPED)
          }
        }

        let result: ClaudeProjectSessionChangeResult
        try {
          result = await claudeProjects.changeSession(ref, entry)
        } catch (err) {
          if (active.current !== scope) return
          throw new Error(`Could not confirm the settings change. ${errorMessage(err)}`)
        }
        if (active.current !== scope) return
        if (!result.ok) throw new Error(result.error)
        if (!result.settings) {
          // The bridge accepted the pick. Show it provisionally until the next read supplies actual settings.
          if (scope.known) scope.known = { ...scope.known, ...entry }
          throw new Error('The change was accepted with unconfirmed session settings.')
        }
        scope.known = result.settings
        if (!confirmed(result.settings, entry)) throw new Error('The session reported a different setting than the one selected.')
      } finally {
        scope.pending.delete(entry)
        if (active.current === scope) show()
      }
    }

    const done = scope.tail.then(write)
    scope.tail = done.catch(() => {})
    await done
  }, [access, claudeProjects, ref, scope, show])

  return { settings: shown?.scope === scope ? shown.settings : null, change }
}
