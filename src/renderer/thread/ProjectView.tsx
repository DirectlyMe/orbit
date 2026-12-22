import { claudeProjectRowId, claudeProjectUrl, type ClaudeProjectConversationRef } from '../../shared/claudeProjects'
import type { OrbitBridge, OutsideRow } from '../../shared/types'
import type { useClaudeProjects } from '../state/useClaudeProjects'
import { useThreadResolve } from '../state/useThreadResolve'
import { ProjectPanel } from './ProjectPanel'
import { RemoteThreadView } from './RemoteThreadView'
import { ClaudeProjectsNotice } from '../board/ClaudeProjectsNotice'
import styles from '../App.module.css'

type Projects = ReturnType<typeof useClaudeProjects>

export function projectSelection({ status, rows }: Projects, ref: ClaudeProjectConversationRef) {
  const read = status?.state === 'ready' || status?.state === 'error' ? status : null
  const project = read?.projects.find((p) => p.id === ref.projectId)
  const thread = read?.threads.find((t) => t.projectId === ref.projectId && t.id === ref.threadId)
  const row = rows.find((r) => r.id === claudeProjectRowId(ref))
  return { read, project, thread, row }
}

/** Only a bridge that supplies Projects can render a project conversation. */
export function ProjectView({ bridge, projects, conversation, localRows, now, open, openLocal, openExternal }: {
  bridge: Required<Pick<OrbitBridge, 'claudeProjects' | 'openLink'>>
  projects: Projects
  conversation: ClaudeProjectConversationRef
  localRows: OutsideRow[]
  now: number
  open(threadId: string | null): void
  openLocal(row: OutsideRow): void
  openExternal(url: string): void
}) {
  const { projectId, threadId } = conversation
  const { read, project, thread, row } = projectSelection(projects, conversation)
  const resolve = useThreadResolve(bridge)
  const local = localRows.find((r) => r.cardKey === row?.remote?.local)
  const available = read?.state === 'ready' && project && (!threadId || thread)
  const archived = available ? !!project.archivedAt || thread?.status === 'archived' : null
  const unseen = new Set(projects.rows.filter((r) => r.seenAt === null).map((r) => r.id))
  const change = (id: string, resolved: boolean) => resolve.change({ projectId, threadId: id }, resolved)
  return (
    <div className={styles.projectView}>
      <div className={styles.projectConversation}>
        <RemoteThreadView
          key={claudeProjectRowId(conversation)}
          bridge={bridge}
          conversation={conversation}
          title={row?.title ?? null}
          url={claudeProjectUrl(conversation)}
          needsYou={row?.needsYou ?? false}
          archived={archived}
          onOpenConversation={open}
          runsHere={!!row?.remote?.local}
          onOpenLocal={local && (() => openLocal(local))}
          onOpenExternal={openExternal}
          onRead={(at) => projects.markSeen(claudeProjectRowId(conversation), at)}
          resolved={thread ? thread.status === 'resolved' : null}
          onResolve={(resolved) => threadId && change(threadId, resolved)}
          resolveBusy={resolve.busy}
        />
      </div>
      <ProjectPanel
        projectId={projectId}
        threads={read?.threads ?? null}
        chatRunsHere={!!project?.localRef}
        openThreadId={threadId}
        unseen={(id) => unseen.has(claudeProjectRowId({ projectId, threadId: id }))}
        now={now}
        onOpen={open}
        readArtifacts={bridge.claudeProjects.artifacts}
        onOpenExternal={openExternal}
        onResolve={read?.state === 'ready' && project && !project.archivedAt ? change : undefined}
        resolveBusy={resolve.busy}
        notice={resolve.notice}
        onDismissNotice={resolve.dismiss}
        warning={<ClaudeProjectsNotice status={projects.status} onRetry={bridge.claudeProjects.refresh} />}
      />
    </div>
  )
}
