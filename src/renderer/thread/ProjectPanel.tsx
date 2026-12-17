import { Search, Text, VisuallyHidden } from '@orbit/design-system'
import { ChevronRight, MessageSquare } from 'lucide-react'
import { useMemo, useState } from 'react'
import { claudeProjectThreadGroups, type ClaudeProjectThread, type ClaudeProjectThreadGroup } from '../../shared/claudeProjects'
import type { StatusKind } from '../../shared/types'
import { formatAgo } from '../../shared/status'
import { StatusIcon } from '../board/status'
import sideStyles from '../board/sideSessions.module.css'
import styles from './ProjectPanel.module.css'

export interface ProjectPanelProps {
  projectId: string
  /** Every read thread (the panel keeps the project's own); null until Claude Projects are first read. */
  threads: readonly ClaudeProjectThread[] | null
  /** The thread open beside the panel, or null for the project chat. */
  openThreadId: string | null
  /** Whether the project chat, or a thread by id, has something not yet seen. */
  unseen(threadId: string | null): boolean
  now: number
  onOpen(threadId: string | null): void
}

/**
 * A Claude Project's side panel, as Claude Desktop lays it out: its project chat pinned on top, a search over its threads'
 * titles, then its threads grouped as claude.ai groups them (claudeProjectThreadGroups), the ones that are over folded.
 * Opening a row changes only the conversation beside it: the panel stays where it is.
 */
export function ProjectPanel({ projectId, threads, openThreadId, unseen, now, onOpen }: ProjectPanelProps) {
  const [query, setQuery] = useState('')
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
        {unseen(null) && <Unseen />}
      </button>
      <Search aria-label="Search threads" placeholder="Search threads" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className={styles.groups}>
        {groups.map((group) => (
          <Group key={group.label} group={group} openThreadId={openThreadId} unseen={unseen} now={now} onOpen={onOpen} searching={query.trim() !== ''} />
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
  searching,
}: Pick<ProjectPanelProps, 'openThreadId' | 'unseen' | 'now' | 'onOpen'> & { group: ClaudeProjectThreadGroup; searching: boolean }) {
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
            <ThreadRow key={t.id} thread={t} look={group.look} open={t.id === openThreadId} unseen={unseen(t.id)} now={now} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** One thread: its status, title (bold while unseen), unread dot and age; highlighted while open. */
function ThreadRow({
  thread,
  look,
  open,
  unseen,
  now,
  onOpen,
}: { thread: ClaudeProjectThread; look: StatusKind; open: boolean; unseen: boolean } & Pick<ProjectPanelProps, 'now' | 'onOpen'>) {
  return (
    <li>
      <button type="button" className={styles.row} aria-current={open || undefined} onClick={() => onOpen(thread.id)}>
        <StatusIcon status={look} />
        <Text variant="body-sm" as="span" tone="inherit" className={styles.title} data-unseen={unseen || undefined}>
          {thread.title}
        </Text>
        {unseen && <Unseen />}
        {thread.lastActivityAt && (
          <Text variant="body-xs" as="span" tone="tertiary" className={styles.age}>
            {formatAgo(thread.lastActivityAt, now)}
          </Text>
        )}
      </button>
    </li>
  )
}
