import { Button, Tag, Text } from '@orbit/design-system'
import { Check, RotateCcw, X } from 'lucide-react'
import { claudeProjectThreadGroups, claudeProjectUrl, type ClaudeProjectArtifact, type ClaudeProjectThread } from '../../shared/claudeProjects'
import type { StatusKind } from '../../shared/types'
import { msFromIso } from '../../shared/dates'
import { formatAgo } from '../../shared/status'
import { useProjectArtifacts } from '../state/useProjectArtifacts'
import type { ResolveNotice } from '../state/useThreadResolve'
import { ConversationPanel, type PanelGroup, type PanelRow } from './ConversationPanel'
import styles from './ConversationPanel.module.css'

export interface ProjectPanelProps {
  projectId: string
  warning?: React.ReactNode
  /** Every read thread (the panel keeps the project's own); null until Claude Projects are first read. */
  threads: readonly ClaudeProjectThread[] | null
  /** Whether a session on this Mac runs the project chat (its coordinator). */
  chatRunsHere?: boolean
  /** The thread open beside the panel, or null for the project chat. */
  openThreadId: string | null
  /** Whether the project chat, or a thread by id, has something not yet seen. */
  unseen(threadId: string | null): boolean
  now: number
  onOpen(threadId: string | null): void
  /** Reads the project's artifacts (the bridge's claudeProjects.artifacts). */
  readArtifacts(projectId: string): Promise<ClaudeProjectArtifact[]>
  /** Opens a page outside Orbit: a pull request on GitHub, an artifact on claude.ai. */
  onOpenExternal(url: string): void
  /** Resolves a thread, or reopens a resolved one, on a person's click on its row's action; absent: rows have none. */
  onResolve?(threadId: string, resolved: boolean): void
  /** A change of a thread is under way: the actions wait for it. */
  resolveBusy?: boolean
  /** What the last change said (claude.ai's notice, with its Undo), shown at the panel's top until it goes. */
  notice?: ResolveNotice | null
  onDismissNotice?(): void
}

/** How many artifacts the strip shows before View all. */
const ARTIFACTS_SHOWN = 4
/** An artifact changed this recently is marked New. */
const NEW_MS = 24 * 60 * 60_000

/**
 * A Claude Project's side panel (ConversationPanel), as Claude Desktop lays it out: its project chat pinned on top, a
 * notice of the last change and the project's artifacts, a search over its threads' titles, then its threads grouped
 * as claude.ai groups them (claudeProjectThreadGroups), the ones that are over folded.
 */
export function ProjectPanel({
  projectId,
  warning,
  threads,
  chatRunsHere = false,
  openThreadId,
  unseen,
  now,
  onOpen,
  readArtifacts,
  onOpenExternal,
  onResolve,
  resolveBusy = false,
  notice = null,
  onDismissNotice,
}: ProjectPanelProps) {
  const { artifacts, failed, retry } = useProjectArtifacts(readArtifacts, projectId)
  // Not memoized: the caller's `unseen` and `onResolve` are new on each render, and a project has few threads.
  const groups =
    threads &&
    claudeProjectThreadGroups(threads, projectId).map(
      (group): PanelGroup => ({ label: group.label, folded: group.folded, rows: group.threads.map((t) => threadRow(t, group.look, unseen(t.id), onResolve, resolveBusy)) }),
    )
  return (
    <ConversationPanel
      label="Project"
      pinned={{ label: 'Project chat', runsHere: chatRunsHere, unseen: unseen(null) }}
      groups={groups}
      search={SEARCH}
      openId={openThreadId}
      now={now}
      onOpen={onOpen}
      onOpenExternal={onOpenExternal}
      top={
        <>
          {warning}
          {notice && (
            <div className={styles.notice} role={notice.failed ? 'alert' : 'status'}>
              <Text variant="body-sm" as="span" tone={notice.failed ? 'system-destructive' : 'secondary'} className={styles.grow}>
                {notice.text}
              </Text>
              {notice.undo && (
                <Button hierarchy="link" size="xs" disabled={resolveBusy} onClick={notice.undo.run}>
                  {notice.undo.label}
                </Button>
              )}
              {onDismissNotice && <Button hierarchy="ghost" size="xs" iconOnly startIcon={<X />} aria-label="Dismiss" onClick={onDismissNotice} />}
            </div>
          )}
          {failed && (
            <div className={styles.notice} role="status">
              <Text variant="body-sm" as="span" tone="system-warning" className={styles.grow}>
                {artifacts ? 'Artifacts may be out of date.' : 'Artifacts are unavailable.'}
              </Text>
              <Button hierarchy="link" size="xs" onClick={() => void retry()}>Retry artifacts</Button>
            </div>
          )}
          {artifacts && artifacts.length > 0 && (
            <Artifacts artifacts={artifacts} now={now} onOpenExternal={onOpenExternal} viewAll={claudeProjectUrl({ projectId, threadId: null })} />
          )}
        </>
      }
    />
  )
}

const SEARCH = { label: 'Search threads', none: 'No threads yet', noMatch: 'No threads match' }

/**
 * A thread as a panel row: its group's look, title, age and latest line, whether it runs here or is unseen, its pull
 * requests, and Resolve (Reopen once resolved) when the panel offers it; an archived thread takes no change.
 */
function threadRow(
  thread: ClaudeProjectThread,
  look: StatusKind,
  unseen: boolean,
  onResolve: ProjectPanelProps['onResolve'],
  resolveBusy: boolean,
): PanelRow {
  const resolved = thread.status === 'resolved'
  return {
    id: thread.id,
    title: thread.title,
    look,
    lastActivityAt: thread.lastActivityAt,
    latestLine: thread.latestLine,
    runsHere: Boolean(thread.localRef),
    unseen,
    pullRequests: thread.pullRequests,
    ...(onResolve && thread.status !== 'archived'
      ? {
          action: {
            label: `${resolved ? 'Reopen' : 'Resolve'} ${thread.title}`,
            tooltip: resolved ? 'Reopen' : 'Resolve',
            icon: resolved ? <RotateCcw /> : <Check />,
            disabled: resolveBusy,
            run: () => onResolve(thread.id, !resolved),
          },
        }
      : {}),
  }
}

/**
 * The project's artifacts, newest first: up to ARTIFACTS_SHOWN as small cards with title and age, one changed within
 * NEW_MS marked New, then View all on claude.ai. Each opens on claude.ai: Orbit does not show artifacts.
 */
function Artifacts({ artifacts, now, viewAll, onOpenExternal }: { artifacts: readonly ClaudeProjectArtifact[]; now: number; viewAll: string } & Pick<ProjectPanelProps, 'onOpenExternal'>) {
  return (
    <section className={styles.artifacts} aria-label="Artifacts">
      <div className={styles.heading}>
        <Text variant="body-emphasis-sm" as="span" tone="inherit">
          Artifacts
        </Text>
        <Text variant="body-xs" as="span" tone="tertiary">
          {artifacts.length}
        </Text>
      </div>
      <ul className={styles.cards}>
        {artifacts.slice(0, ARTIFACTS_SHOWN).map((a) => {
          const at = msFromIso(a.updatedAt)
          return (
            <li key={a.url}>
              <button type="button" className={styles.card} title={a.title} onClick={() => onOpenExternal(a.url)}>
                <Text variant="body-sm" as="span" tone="inherit" className={styles.cardTitle}>
                  {a.title}
                </Text>
                {a.updatedAt !== null && at !== null && (
                  <span className={styles.cardMeta}>
                    {now - at < NEW_MS && <Tag color="lilac">New</Tag>}
                    <Text variant="body-xs" as="span" tone="tertiary">
                      {formatAgo(a.updatedAt, now)}
                    </Text>
                  </span>
                )}
              </button>
            </li>
          )
        })}
        <li>
          <button type="button" className={`${styles.card} ${styles.viewAll}`} onClick={() => onOpenExternal(viewAll)}>
            <Text variant="body-sm" as="span" tone="inherit">
              View all
            </Text>
            <Text variant="body-xs" as="span" tone="tertiary">
              on claude.ai
            </Text>
          </button>
        </li>
      </ul>
    </section>
  )
}
