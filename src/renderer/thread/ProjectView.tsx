import { Text } from '@orbit/design-system'
import { claudeProjectRowId, claudeProjectUrl, type ClaudeProjectConversationRef } from '../../shared/claudeProjects'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import type { useClaudeProjects } from '../state/useClaudeProjects'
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

/** Only a bridge that supplies Projects can render a project conversation. */
export function ProjectView({ bridge, projects, selection, conversation, localRows, now, open, openLocal, openExternal }: {
  bridge: Required<Pick<OrbitBridge, 'claudeProjects' | 'openLink'>>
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
  const resolve = useThreadResolve(bridge)
  const warning = <ClaudeProjectsNotice status={projects.status} onRetry={projects.retry} />
  if (!read) return <Text role="status">Loading project…</Text>
  if (!project || (threadId !== null && !thread)) {
    if (read.state === 'error') return warning
    return <Text role="status">{project ? 'This thread is unavailable.' : 'This project is unavailable.'}</Text>
  }
  const localKey = row?.remote?.local
  const local = localKey && localRows.find((r) => r.cardKey === localKey)
  const writable = read.state === 'ready' && !project.archivedAt
  const archived = read.state === 'ready' ? !!project.archivedAt || thread?.status === 'archived' : null
  const unseen = new Set(projects.rows.filter((r) => r.seenAt === null).map((r) => r.id))
  const change = (id: string, resolved: boolean) => resolve.change({ projectId, threadId: id }, resolved)
  return (
    <div className={styles.projectView}>
      <div className={styles.projectConversation}>
        <RemoteThreadView
          key={claudeProjectRowId(conversation)}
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
