import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClaudeProjectResolveResult } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'

/** A thread the person resolves or reopens: claude.ai's ids. */
export type ResolvedThreadRef = { projectId: string; threadId: string }

/** What the last Resolve, Reopen or Undo says: claude.ai's notice (with its Undo while that can still be pressed), or why it failed. */
export type ResolveNotice = { text: string; failed: boolean; undo?: { label: string; run(): void } }

/** How long a notice that went well stays, as claude.ai's own does; one that failed stays until the next change or Dismiss. */
export const RESOLVE_NOTICE_MS = 8_000

/**
 * Resolving and reopening Claude Project threads, each by a person's click (Resolve, Reopen, Undo) and nothing else:
 * `change` sends one change, and `notice` is what it said, in claude.ai's words when it sent them. The thread itself
 * moves at once wherever it shows (main changes the read status and puts it back on failure).
 */
export function useThreadResolve(bridge: Pick<OrbitBridge, 'claudeProjects'>): {
  notice: ResolveNotice | null
  busy: boolean
  change(ref: ResolvedThreadRef, resolved: boolean): void
  dismiss(): void
} {
  const [notice, setNotice] = useState<ResolveNotice | null>(null)
  const [busy, setBusy] = useState(false)
  // Only the newest change's answer is shown.
  const seq = useRef(0)
  useEffect(() => {
    if (!notice || notice.failed) return
    const timer = setTimeout(() => setNotice(null), RESOLVE_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const change = useCallback(
    (ref: ResolvedThreadRef, resolved: boolean) => {
      // `undone`: this change is an Undo, which says claude.ai's words for it once done, with no Undo of its own.
      const run = async (resolved: boolean, undone?: string | null) => {
        const mine = ++seq.current
        setNotice(null)
        setBusy(true)
        let result: ClaudeProjectResolveResult
        try {
          result = await bridge.claudeProjects.resolve(ref, resolved)
        } catch (err) {
          result = { ok: false, error: errorMessage(err) }
        }
        if (mine !== seq.current) return
        setBusy(false)
        if (!result.ok) return setNotice({ text: result.error, failed: true })
        if (undone !== undefined) return setNotice(undone ? { text: undone, failed: false } : null)
        const n = result.notice
        setNotice(n && { text: n.text, failed: false, undo: { label: n.undoLabel, run: () => void run(!resolved, n.undoneText) } })
      }
      void run(resolved)
    },
    [bridge],
  )
  const dismiss = useCallback(() => setNotice(null), [])
  return { notice, busy, change, dismiss }
}
