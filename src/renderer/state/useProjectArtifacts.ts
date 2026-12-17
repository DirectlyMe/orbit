import { useCallback, useRef, useState } from 'react'
import { CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_RETRY_MS, type ClaudeProjectArtifact } from '../../shared/claudeProjects'
import { usePollWhileShown } from './usePollWhileShown'

/**
 * A Claude Project's artifacts, newest first: read when its view opens, then every CLAUDE_PROJECTS_POLL_MS while the
 * view can be seen. Null until the first read lands; a read that fails keeps what was last read (the strip is extra, so
 * it says nothing of the failure). Only the newest read lands. Held here only, as a conversation is. The panel that
 * calls it is keyed by project, so one project's artifacts never show for another.
 */
export function useProjectArtifacts(read: (projectId: string) => Promise<ClaudeProjectArtifact[]>, projectId: string): ClaudeProjectArtifact[] | null {
  const [artifacts, setArtifacts] = useState<ClaudeProjectArtifact[] | null>(null)
  const seq = useRef(0)
  const readAt = useRef(-Infinity)
  const failed = useRef(false)
  const poll = useCallback(() => {
    const mine = ++seq.current
    readAt.current = Date.now()
    return read(projectId).then(
      (next) => {
        if (mine !== seq.current) return
        failed.current = false
        setArtifacts(next)
      },
      () => {
        if (mine === seq.current) failed.current = true
      },
    )
  }, [read, projectId])
  usePollWhileShown(poll, () => readAt.current + (failed.current ? CLAUDE_PROJECTS_RETRY_MS : CLAUDE_PROJECTS_POLL_MS) - Date.now())
  return artifacts
}
