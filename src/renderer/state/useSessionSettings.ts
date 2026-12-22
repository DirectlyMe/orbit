import { useCallback, useRef, useState } from 'react'
import type { ClaudeProjectConversationRef, ClaudeProjectSessionChange, ClaudeProjectSessionSettings } from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { usePollWhileShown } from './usePollWhileShown'

/**
 * The model and effort of the claude.ai session behind a Claude Project's chat or thread: read when the view opens and
 * at the usual pace while it can be seen (one read per open conversation, never per thread in the panel), and changed by
 * a person's pick (`change`) and nothing else. A pick shows at once; claude.ai's answer replaces it, and a failure puts
 * the last value back and rejects with why in one sentence (RunSettings says it). Null until the first read lands.
 */
export function useSessionSettings(
  bridge: Required<Pick<OrbitBridge, 'claudeProjects'>>,
  { projectId, threadId }: ClaudeProjectConversationRef,
): { settings: ClaudeProjectSessionSettings | null; change(change: ClaudeProjectSessionChange): Promise<void> } {
  const [settings, setSettings] = useState<ClaudeProjectSessionSettings | null>(null)
  /** What was last read or answered: what is shown, under the picks still under way. */
  const known = useRef<ClaudeProjectSessionSettings | null>(null)
  /** The picks under way, by when they were made: each shows over what is known until its own answer lands. */
  const pending = useRef(new Map<number, ClaudeProjectSessionChange>())
  /** Bumped by every pick: a read that started before the newest pick may predate it, so it is dropped. */
  const generation = useRef(0)
  const show = useCallback(() => {
    setSettings(known.current && [...pending.current.values()].reduce((s, c) => ({ ...s, ...c }), known.current))
  }, [])
  const read = useCallback(async () => {
    const at = generation.current
    const read = await bridge.claudeProjects.sessionSettings({ projectId, threadId })
    if (at !== generation.current) return
    known.current = read
    show()
  }, [bridge, projectId, threadId, show])
  usePollWhileShown(read)

  // Main runs a session's changes one at a time in the order they arrive.
  const change = useCallback(
    async (change: ClaudeProjectSessionChange): Promise<void> => {
      const gen = ++generation.current
      pending.current.set(gen, change)
      show()
      try {
        const result = await bridge.claudeProjects.changeSession({ projectId, threadId }, change)
        if (!result.ok) throw new Error(result.error)
        // Taken, but not read back: the pick stands until the next read.
        known.current = result.settings ?? (known.current && { ...known.current, ...change })
      } catch (err) {
        throw new Error(errorMessage(err))
      } finally {
        // A poll started during the write can still return the old settings.
        generation.current++
        pending.current.delete(gen)
        show()
      }
    },
    [bridge, projectId, threadId, show],
  )
  return { settings, change }
}
