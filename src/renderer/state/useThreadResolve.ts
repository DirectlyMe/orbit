import { useCallback, useEffect, useState } from 'react'
import type { ClaudeProjectResolveResult, ClaudeProjectThreadRef } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { useAction } from './useAction'

/** What the last Resolve, Reopen or Undo says: claude.ai's notice (with its Undo while that can still be pressed), or why it failed. */
export type ResolveNotice = { projectId: string; text: string; failed: boolean; undo?: { label: string; run(): void } }

/** How long a notice that went well stays, as claude.ai's own does; one that failed stays until the next change or Dismiss. */
export const RESOLVE_NOTICE_MS = 8_000

/**
 * Resolving and reopening Claude Project threads, each by a person's click (Resolve, Reopen, Undo) and nothing else,
 * one change at a time (useAction): `change` sends one, and `notice` is what it said, in claude.ai's words when it sent
 * them. The thread itself moves at once wherever it shows (main changes the read status and puts it back on failure).
 */
export function useThreadResolve(bridge: Required<Pick<OrbitBridge, 'claudeProjects'>>): {
  notice: ResolveNotice | null
  busy: boolean
  change(ref: ClaudeProjectThreadRef, resolved: boolean): void
  dismiss(): void
} {
  const [notice, setNotice] = useState<ResolveNotice | null>(null)
  const { run, busy } = useAction()
  useEffect(() => {
    if (!notice || notice.failed) return
    const timer = setTimeout(() => setNotice(null), RESOLVE_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const change = useCallback(
    (ref: ClaudeProjectThreadRef, resolved: boolean) => {
      // `undone`: this change is an Undo, which says claude.ai's words for it once done, with no Undo of its own.
      const send = (resolved: boolean, undone?: string | null) =>
        void run(async () => {
          setNotice(null)
          let result: ClaudeProjectResolveResult
          try {
            result = await bridge.claudeProjects.resolve(ref, resolved)
          } catch (err) {
            result = { ok: false, error: errorMessage(err) }
          }
          const { projectId } = ref
          if (!result.ok) return setNotice({ projectId, text: result.error, failed: true })
          if (undone !== undefined) return setNotice(undone ? { projectId, text: undone, failed: false } : null)
          const n = result.notice
          setNotice(n && { projectId, text: n.text, failed: false, undo: { label: n.undoLabel, run: () => send(!resolved, n.undoneText) } })
        })
      send(resolved)
    },
    [bridge, run],
  )
  const dismiss = useCallback(() => setNotice(null), [])
  return { notice, busy, change, dismiss }
}
