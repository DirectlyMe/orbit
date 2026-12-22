import { Text } from '@orbit/design-system'
import { useMemo, useState } from 'react'
import { claudeProjectRowId, claudeProjectUrl, type ClaudeProjectConversationRef, type ClaudeProjectThreadRef, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import type { Visit } from '../state/history'
import type { useClaudeProjects } from '../state/useClaudeProjects'
import { ProjectSessionAccess } from '../state/useSessionSettings'
import { useThreadResolve } from '../state/useThreadResolve'
import { projectKey } from '../state/projectOutgoing'
import { draftFor } from '../composer/drafts'
import { ProjectPanel } from './ProjectPanel'
import { RemoteThreadView } from './RemoteThreadView'
import { ClaudeProjectsNotice } from '../board/ClaudeProjectsNotice'
import styles from '../App.module.css'

type Projects = ReturnType<typeof useClaudeProjects>

export function projectSelection({ status, rows }: Projects, ref: ClaudeProjectConversationRef) {
  const read = status?.state === 'ready' || status?.state === 'error' ? status : null
  const project = read?.projects.find((p) => p.id === ref.projectId)
  const thread = read?.threads.find((t) => t.projectId === ref.projectId && t.id === ref.threadId)
  const row = rows.find((r) => r.remote?.conversation.projectId === ref.projectId && r.remote.conversation.threadId === ref.threadId)
  return { read, project, thread, row }
}

// Undefined means the conversation cannot be changed. A writable thread can have no session yet.
function writableSession(status: ClaudeProjectsStatus | null, { projectId, threadId }: ClaudeProjectConversationRef) {
  if (status?.state !== 'ready') return undefined
  const project = status.projects.find((project) => project.id === projectId)
  if (!project || project.threadReadFailed || project.archivedAt) return undefined
  if (threadId === null) return project.coordinatorSessionId
  const thread = status.threads.find((thread) => thread.projectId === projectId && thread.id === threadId)
  if (!thread || thread.status === 'archived') return undefined
  return thread.sessionId
}

/** Only a bridge that supplies Projects can render a project conversation. */
export function ProjectView({ visit, bridge, projects, selection, conversation, localRows, now, open, openLocal, openExternal }: {
  bridge: Required<Pick<OrbitBridge, 'claudeProjects' | 'openLink'>>
  visit?: Visit
  projects: Projects
  selection: ReturnType<typeof projectSelection>
  conversation: ClaudeProjectConversationRef
  localRows: OutsideRow[]
  now: number
  open(threadId: string | null): void
  openLocal(row: OutsideRow): void
  openExternal(url: string): void
}) {
  const { projectId, threadId } = conversation
  const { read, project, thread, row } = selection
  const { generation } = projects
  const sessionId = threadId === null ? project?.coordinatorSessionId : thread?.sessionId
  const available = read?.state === 'ready' && !!project && !project.threadReadFailed
  const writable = available && !project.archivedAt
  const canChangeSettings = writable && thread?.status !== 'archived' && sessionId != null
  const access = useMemo(() => ({
    writable: canChangeSettings,
    matches: (status: ClaudeProjectsStatus) => writableSession(status, { projectId, threadId }) === sessionId,
  }), [canChangeSettings, generation, projectId, threadId, sessionId])
  // A failed listing can replace the entire panel, including the action's own notice.
  const [unconfirmed, setUnconfirmed] = useState(false)
  if (available && unconfirmed) setUnconfirmed(false)
  const resolve = useThreadResolve(bridge, (ref: ClaudeProjectThreadRef, status) => {
    if (ref.projectId !== projectId) return undefined
    const id = writableSession(status ?? read, ref)
    return id === undefined ? undefined : JSON.stringify([generation, id])
  }, async () => {
    const latest = await projects.readBack()
    if (!latest || latest.state === 'error' || (latest.state === 'ready' && latest.projects.some((p) => p.id === projectId && p.threadReadFailed))) {
      setUnconfirmed(true)
    }
    return latest
  })
  const warning = <>
    {unconfirmed && <Text role="alert">Could not confirm the thread change.</Text>}
    <ClaudeProjectsNotice status={projects.status} projectId={projectId} onRetry={projects.retry} />
  </>
  if (!read) return <Text role="status">Loading project…</Text>
  if (!project || (threadId !== null && !thread)) {
    if (read.state === 'error' || project?.threadReadFailed) return warning
    return <Text role="status">{project ? 'This thread is unavailable.' : 'This project is unavailable.'}</Text>
  }
  const localKey = row?.remote?.local
  const local = localKey && localRows.find((r) => r.cardKey === localKey)
  const archived = available ? !!project.archivedAt || thread?.status === 'archived' : null
  const unseen = new Set(projects.rows.filter((r) => r.seenAt === null).map((r) => r.id))
  const change = (id: string, resolved: boolean) => resolve.change({ projectId, threadId: id }, resolved)
  return (
    <div className={styles.projectView}>
      <div className={styles.projectConversation}>
        <ProjectSessionAccess.Provider value={access}>
          <RemoteThreadView
            key={claudeProjectRowId(conversation)}
            visit={visit}
            generation={generation}
            draft={draftFor(projects.drafts, projectKey(conversation))}
            bridge={bridge}
            conversation={conversation}
            title={thread?.title ?? project.name}
            url={claudeProjectUrl(conversation)}
            needsYou={row?.needsYou ?? false}
            archived={archived}
            onOpenConversation={open}
            runsHere={!!row?.remote?.local}
            onOpenLocal={local ? () => openLocal(local) : undefined}
            onOpenExternal={openExternal}
            onRead={(at) => projects.markSeen(claudeProjectRowId(conversation), at)}
            resolved={thread ? thread.status === 'resolved' : null}
            onResolve={(resolved) => threadId && change(threadId, resolved)}
            resolveBusy={resolve.busy}
          />
        </ProjectSessionAccess.Provider>
      </div>
      <ProjectPanel
        projectId={projectId}
        threads={read.threads}
        chatRunsHere={!!project.localRef}
        openThreadId={threadId}
        unseen={(id) => unseen.has(claudeProjectRowId({ projectId, threadId: id }))}
        now={now}
        onOpen={open}
        readArtifacts={bridge.claudeProjects.artifacts}
        onOpenExternal={openExternal}
        onResolve={writable ? change : undefined}
        resolveBusy={resolve.busy}
        notice={writable ? resolve.notice : null}
        onDismissNotice={resolve.dismiss}
        warning={warning}
      />
    </div>
  )
}
