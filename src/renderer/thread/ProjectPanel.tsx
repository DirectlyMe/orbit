import { Search, Text, VisuallyHidden } from '@orbit/design-system'
import { ChevronRight, MessageSquare } from 'lucide-react'
import { useMemo, useState } from 'react'
import { claudeProjectThreadGroups, type ClaudeProjectThread, type ClaudeProjectThreadGroup } from '../../shared/claudeProjects'
import { formatAgo } from '../../shared/status'
import { StatusIcon } from '../board/status'
import styles from './ProjectPanel.module.css'

export interface ProjectPanelProps {
  projectId: string
  /** Every read thread (the panel keeps the project's own). */
  threads: readonly ClaudeProjectThread[]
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
  const groups = useMemo(() => claudeProjectThreadGroups(threads, projectId, query), [threads, projectId, query])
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
        {groups.length === 0 && (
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
  // A folded group holding the open thread starts open, so the open row is always in view.
  const [opened, setOpened] = useState(() => !group.folded || group.threads.some((t) => t.id === openThreadId))
  const open = opened || searching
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
        <button type="button" className={styles.heading} aria-expanded={open} onClick={() => setOpened(!opened)} disabled={searching}>
          <ChevronRight size={12} aria-hidden className={open ? styles.chevronOpen : styles.chevron} />
          {heading}
        </button>
      ) : (
        <div className={styles.heading}>{heading}</div>
      )}
      {open && (
        <ul className={styles.rows}>
          {group.threads.map((t) => (
            <li key={t.id}>
              <button type="button" className={styles.row} aria-current={t.id === openThreadId || undefined} onClick={() => onOpen(t.id)}>
                <StatusIcon status={group.look} />
                <Text variant="body-sm" as="span" tone="inherit" className={styles.title} data-unseen={unseen(t.id) || undefined}>
                  {t.title}
                </Text>
                {unseen(t.id) && <Unseen />}
                {t.lastActivityAt && (
                  <Text variant="body-xs" as="span" tone="tertiary" className={styles.age}>
                    {formatAgo(t.lastActivityAt, now)}
                  </Text>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
