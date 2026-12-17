import { useEffect, useState } from 'react'
import { CLAUDE_PROJECTS_POLL_MS, type ClaudeProjectArtifact } from '../../shared/claudeProjects'
import { useDocumentVisible } from './attended'
import { useCovered } from './covered'

/**
 * A Claude Project's artifacts, newest first: read when its view opens, then every CLAUDE_PROJECTS_POLL_MS while the
 * view can be seen. Null until the first read lands; a read that fails keeps what was last read (the strip is extra, so
 * it says nothing of the failure). Held here only, as a conversation is.
 */
export function useProjectArtifacts(read: (projectId: string) => Promise<ClaudeProjectArtifact[]>, projectId: string): ClaudeProjectArtifact[] | null {
  const [artifacts, setArtifacts] = useState<ClaudeProjectArtifact[] | null>(null)
  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    let live = true
    const poll = () =>
      void read(projectId).then(
        (next) => live && setArtifacts(next),
        () => {},
      )
    poll()
    const timer = setInterval(poll, CLAUDE_PROJECTS_POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [read, projectId, shown])
  return artifacts
}
