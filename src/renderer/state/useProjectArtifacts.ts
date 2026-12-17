import { useCallback, useRef, useState } from 'react'
import type { ClaudeProjectArtifact } from '../../shared/claudeProjects'
import { usePollWhileShown } from './usePollWhileShown'

/**
 * A Claude Project's artifacts, newest first: read when its view opens, then every poll while the view can be seen.
 * Null until the first read of this project lands; a read that fails keeps what was last read (the strip is extra, so
 * it says nothing of the failure). Only the newest read lands. Held here only, as a conversation is.
 */
export function useProjectArtifacts(read: (projectId: string) => Promise<ClaudeProjectArtifact[]>, projectId: string): ClaudeProjectArtifact[] | null {
  const [held, setHeld] = useState<{ projectId: string; artifacts: ClaudeProjectArtifact[] } | null>(null)
  const seq = useRef(0)
  const poll = useCallback(async () => {
    const mine = ++seq.current
    const artifacts = await read(projectId)
    if (mine === seq.current) setHeld({ projectId, artifacts })
  }, [read, projectId])
  usePollWhileShown(poll)
  return held?.projectId === projectId ? held.artifacts : null
}
