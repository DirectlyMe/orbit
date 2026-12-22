import { useCallback, useRef, useState } from 'react'
import type { ClaudeProjectArtifact } from '../../shared/claudeProjects'
import { usePollWhileShown } from './usePollWhileShown'

interface Listing {
  projectId: string
  artifacts: ClaudeProjectArtifact[] | null
  failed: boolean
}

/** Retain the last successful listing only for this project and flag stale data until a read succeeds. */
export function useProjectArtifacts(read: (projectId: string) => Promise<ClaudeProjectArtifact[]>, projectId: string) {
  const [held, setHeld] = useState<Listing | null>(null)
  const seq = useRef(0)
  const poll = useCallback(async () => {
    const mine = ++seq.current
    try {
      const artifacts = await read(projectId)
      if (mine === seq.current) setHeld({ projectId, artifacts, failed: false })
    } catch (error) {
      if (mine === seq.current) setHeld((prev) => ({
        projectId,
        artifacts: prev?.projectId === projectId ? prev.artifacts : null,
        failed: true,
      }))
      throw error
    }
  }, [read, projectId])
  const retry = usePollWhileShown(poll)
  const listing = held?.projectId === projectId ? held : null
  return { artifacts: listing?.artifacts ?? null, failed: listing?.failed ?? false, retry }
}
