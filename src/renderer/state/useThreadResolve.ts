import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ClaudeProjectsStatus, ClaudeProjectThreadRef } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'

/** What the last Resolve, Reopen or Undo says, with Undo while the action can still be reversed. */
export type ResolveNotice = { projectId: string; text: string; failed: boolean; undo?: { label: string; run(): void } }

/** Successful notices expire. Failures stay until the next change or Dismiss. */
export const RESOLVE_NOTICE_MS = 8_000

type Binding = (ref: ClaudeProjectThreadRef, status?: ClaudeProjectsStatus) => string | undefined
type ProjectsApi = NonNullable<OrbitBridge['claudeProjects']>
type Action = { ref: ClaudeProjectThreadRef; binding: string; api: ProjectsApi; notice?: ResolveNotice }

/** Keep each action and its Undo tied to the writable thread session it was made for. */
export function useThreadResolve(
  { claudeProjects }: Required<Pick<OrbitBridge, 'claudeProjects'>>,
  binding: Binding,
) {
  const [action, setAction] = useState<Action | null>(null)
  const current = useRef<Action | null>(null)
  const access = useRef<{ claudeProjects: typeof claudeProjects; binding: Binding } | null>(null)
  const update = useCallback((next: Action | null) => {
    current.current = next
    setAction(next)
  }, [])

  useLayoutEffect(() => {
    access.current = { claudeProjects, binding }
    const previous = current.current
    if (previous && (previous.api !== claudeProjects || previous.binding !== binding(previous.ref))) update(null)
    return () => { access.current = null }
  }, [binding, claudeProjects, update])

  useEffect(() => {
    if (!action?.notice || action.notice.failed) return
    const timer = setTimeout(() => {
      if (current.current === action) update(null)
    }, RESOLVE_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [action, update])

  const change = (ref: ClaudeProjectThreadRef, resolved: boolean) => {
    const bound = binding(ref)
    if (bound === undefined || access.current?.claudeProjects !== claudeProjects || access.current.binding(ref) !== bound) return
    if (current.current && !current.current.notice) return

    const send = async (resolved: boolean, undoneText?: string | null) => {
      const pending: Action = { ref, binding: bound, api: claudeProjects }
      update(pending)
      const stillCurrent = () => current.current === pending && access.current?.binding(ref) === bound
      const settle = (text: string, failed: boolean, undo?: ResolveNotice['undo']) => {
        const settled: Action = { ...pending, notice: { projectId: ref.projectId, text, failed, ...(undo && { undo }) } }
        update(settled)
        return settled
      }

      if (undoneText !== undefined) {
        let status: ClaudeProjectsStatus | undefined
        try {
          status = await claudeProjects.status()
        } catch {
          // With no current listing there is no safe target for Undo.
        }
        if (!stillCurrent()) return
        if (!status || access.current?.binding(ref, status) !== bound) {
          settle('Undo was skipped because the thread could no longer be verified.', true)
          return
        }
      }

      try {
        const result = await claudeProjects.resolve(ref, resolved)
        if (!stillCurrent()) return
        if (!result.ok) {
          settle(result.error, true)
        } else if (undoneText !== undefined || !result.notice) {
          if (undoneText) settle(undoneText, false)
          else update(null)
        } else {
          const { text, undoLabel, undoneText } = result.notice
          const settled = settle(text, false, {
            label: undoLabel,
            run: () => {
              if (current.current === settled && access.current?.binding(ref) === bound) void send(!resolved, undoneText)
            },
          })
        }
      } catch (err) {
        if (stillCurrent()) settle(`Could not confirm the thread change. ${errorMessage(err)}`, true)
      }
    }
    void send(resolved)
  }

  const valid = action?.api === claudeProjects && binding(action.ref) === action.binding ? action : null
  return {
    notice: valid?.notice ?? null,
    busy: !!valid && !valid.notice,
    change,
    dismiss: () => update(null),
  }
}
