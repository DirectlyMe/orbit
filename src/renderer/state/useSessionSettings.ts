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
  bridge: Pick<OrbitBridge, 'claudeProjects'>,
  { projectId, threadId }: ClaudeProjectConversationRef,
): { settings: ClaudeProjectSessionSettings | null; change(change: ClaudeProjectSessionChange): Promise<void> } {
  const [settings, setSettings] = useState<ClaudeProjectSessionSettings | null>(null)
  /** Picks under way: a read that lands meanwhile may predate them, so it waits for the pick's own answer. */
  const picking = useRef(0)
  const read = useCallback(async () => {
    const read = await bridge.claudeProjects.sessionSettings({ projectId, threadId })
    if (picking.current === 0) setSettings(read)
  }, [bridge, projectId, threadId])
  usePollWhileShown(read)

  const change = useCallback(
    async (change: ClaudeProjectSessionChange) => {
      let before: ClaudeProjectSessionSettings | null = null
      setSettings((s) => ((before = s), s && { ...s, ...change }))
      picking.current++
      try {
        const result = await bridge.claudeProjects.changeSession({ projectId, threadId }, change)
        if (!result.ok) throw new Error(result.error)
        if (result.settings) setSettings(result.settings)
      } catch (err) {
        setSettings(before)
        throw new Error(errorMessage(err))
      } finally {
        picking.current--
      }
    },
    [bridge, projectId, threadId],
  )
  return { settings, change }
}
