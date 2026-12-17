import { Button, HoverTooltip, Search, Tag, Text, VisuallyHidden } from '@orbit/design-system'
import { Check, ChevronRight, GitPullRequest, Laptop, MessageSquare, RotateCcw, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  claudeProjectThreadGroups,
  claudeProjectUrl,
  type ClaudeProjectArtifact,
  type ClaudeProjectThread,
  type ClaudeProjectThreadGroup,
} from '../../shared/claudeProjects'
import type { StatusKind } from '../../shared/types'
import { msFromIso } from '../../shared/dates'
import { formatAgo } from '../../shared/status'
import { StatusIcon } from '../board/status'
import { useProjectArtifacts } from '../state/useProjectArtifacts'
import type { ResolveNotice } from '../state/useThreadResolve'
import sideStyles from '../board/sideSessions.module.css'
import styles from './ProjectPanel.module.css'

export interface ProjectPanelProps {
  projectId: string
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
 * A Claude Project's side panel, as Claude Desktop lays it out: its project chat pinned on top, a search over its threads'
 * titles, then its threads grouped as claude.ai groups them (claudeProjectThreadGroups), the ones that are over folded.
 * Opening a row changes only the conversation beside it: the panel stays where it is.
 */
export function ProjectPanel({
  projectId,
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
  const [query, setQuery] = useState('')
  const artifacts = useProjectArtifacts(readArtifacts, projectId)
  const groups = useMemo(() => claudeProjectThreadGroups(threads ?? [], projectId, query), [threads, projectId, query])
  const chatOpen = openThreadId === null
  return (
    <aside className={styles.panel} aria-label="Project">
      <button type="button" className={styles.chat} aria-current={chatOpen || undefined} onClick={() => onOpen(null)}>
        <span className={styles.chatIcon}>
          <MessageSquare size={16} aria-hidden />
        </span>
        <Text variant="body-emphasis-sm" as="span" tone="inherit" className={styles.grow}>
          Project chat
        </Text>
        {chatRunsHere && <RunsHere />}
        {unseen(null) && <Unseen />}
      </button>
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
      {artifacts && artifacts.length > 0 && (
        <Artifacts artifacts={artifacts} now={now} onOpenExternal={onOpenExternal} viewAll={claudeProjectUrl({ projectId, threadId: null })} />
      )}
      <Search aria-label="Search threads" placeholder="Search threads" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className={styles.groups}>
        {groups.map((group) => (
          <Group
            key={group.label}
            group={group}
            openThreadId={openThreadId}
            unseen={unseen}
            now={now}
            onOpen={onOpen}
            onOpenExternal={onOpenExternal}
            onResolve={onResolve}
            resolveBusy={resolveBusy}
            searching={query.trim() !== ''}
          />
        ))}
        {threads && groups.length === 0 && (
          <Text variant="body-sm" tone="tertiary" as="p" className={styles.empty}>
            {query.trim() ? 'No threads match' : 'No threads yet'}
          </Text>
        )}
      </div>
    </aside>
  )
}

/** A laptop for a conversation a session on this Mac runs, as Claude Desktop marks it. */
function RunsHere() {
  return (
    <HoverTooltip content="Runs on this Mac" inline focusable={false} role="img" aria-label="Runs on this Mac" className={styles.runsHere}>
      <Laptop size={12} aria-hidden />
    </HoverTooltip>
  )
}

/** A dot for something not yet seen, read out as "Unread". */
function Unseen() {
  return (
    <>
      <span className={styles.dot} aria-hidden />
      <VisuallyHidden>Unread</VisuallyHidden>
    </>
  )
}

/** One group: its name and count, then its threads. A folded group opens on click; a search shows every match. */
function Group({
  group,
  openThreadId,
  unseen,
  now,
  onOpen,
  onOpenExternal,
  onResolve,
  resolveBusy,
  searching,
}: Pick<ProjectPanelProps, 'openThreadId' | 'unseen' | 'now' | 'onOpen' | 'onOpenExternal' | 'onResolve' | 'resolveBusy'> & { group: ClaudeProjectThreadGroup; searching: boolean }) {
  // A folded group shows while it holds the open thread, so the open row is always in view.
  const [opened, setOpened] = useState(!group.folded)
  const holdsOpen = group.threads.some((t) => t.id === openThreadId)
  const open = opened || searching || holdsOpen
  const heading = (
    <>
      <Text variant="body-emphasis-sm" as="span" tone="inherit">
        {group.label}
      </Text>
      <Text variant="body-xs" as="span" tone="tertiary">
        {group.threads.length}
      </Text>
    </>
  )
  return (
    <section className={styles.group} aria-label={group.label}>
      {group.folded ? (
        <button type="button" className={styles.heading} aria-expanded={open} onClick={() => setOpened(!opened)} disabled={searching || holdsOpen}>
          <ChevronRight size={12} aria-hidden className={open ? sideStyles.chevronOpen : sideStyles.chevron} />
          {heading}
        </button>
      ) : (
        <div className={styles.heading}>{heading}</div>
      )}
      {open && (
        <ul className={styles.rows}>
          {group.threads.map((t) => (
            <ThreadRow
              key={t.id}
              thread={t}
              look={group.look}
              open={t.id === openThreadId}
              unseen={unseen(t.id)}
              now={now}
              onOpen={onOpen}
              onOpenExternal={onOpenExternal}
              onResolve={onResolve}
              resolveBusy={resolveBusy}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * One thread: its status, title (bold while unseen), unread dot and age, then its latest line; highlighted while open.
 * Its pull requests follow as chips that open on GitHub, apart from the row so they are not buttons inside a button.
 * What claude.ai sends shows as plain text.
 */
function ThreadRow({
  thread,
  look,
  open,
  unseen,
  now,
  onOpen,
  onOpenExternal,
  onResolve,
  resolveBusy,
}: { thread: ClaudeProjectThread; look: StatusKind; open: boolean; unseen: boolean } & Pick<ProjectPanelProps, 'now' | 'onOpen' | 'onOpenExternal' | 'onResolve' | 'resolveBusy'>) {
  // An archived thread takes no change.
  const resolved = thread.status === 'resolved'
  const action = onResolve && thread.status !== 'archived' ? `${resolved ? 'Reopen' : 'Resolve'} ${thread.title}` : null
  return (
    <li className={styles.thread}>
      {action && (
        <HoverTooltip content={resolved ? 'Reopen' : 'Resolve'} focusable={false} className={styles.rowAction}>
          <Button
            hierarchy="ghost"
            size="xs"
            iconOnly
            startIcon={resolved ? <RotateCcw /> : <Check />}
            aria-label={action}
            disabled={resolveBusy}
            onClick={() => onResolve?.(thread.id, !resolved)}
          />
        </HoverTooltip>
      )}
      <button type="button" className={styles.row} aria-current={open || undefined} onClick={() => onOpen(thread.id)}>
        <span className={styles.rowIcon}>
          <StatusIcon status={look} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowTop}>
            <Text variant="body-sm" as="span" tone="inherit" className={styles.title} data-unseen={unseen || undefined}>
              {thread.title}
            </Text>
            {thread.localRef && <RunsHere />}
            {unseen && <Unseen />}
            {thread.lastActivityAt && (
              <Text variant="body-xs" as="span" tone="tertiary" className={styles.age}>
                {formatAgo(thread.lastActivityAt, now)}
              </Text>
            )}
          </span>
          {thread.latestLine && (
            <Text variant="body-xs" as="span" tone="tertiary" className={styles.latest}>
              {thread.latestLine}
            </Text>
          )}
        </span>
      </button>
      {thread.pullRequests.length > 0 && (
        <ul className={styles.prs} aria-label={`Pull requests of ${thread.title}`}>
          {thread.pullRequests.map((pr) => (
            <li key={pr.url}>
              <button type="button" className={styles.pr} title={pr.url} onClick={() => onOpenExternal(pr.url)}>
                <GitPullRequest size={12} aria-hidden />
                <Text variant="body-xs" as="span" tone="inherit">
                  #{pr.number}
                </Text>
                <VisuallyHidden>on GitHub</VisuallyHidden>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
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
