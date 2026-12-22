import { Button, HoverTooltip, Search, Text, VisuallyHidden } from '@orbit/design-system'
import { ChevronRight, GitPullRequest, Laptop, MessageSquare } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { StatusKind } from '../../shared/types'
import { formatAgo } from '../../shared/status'
import { StatusIcon } from '../board/status'
import sideStyles from '../board/sideSessions.module.css'
import styles from './ConversationPanel.module.css'

/** One conversation the main one started, as a panel row shows it. What a caller does not supply is absent, not empty. */
export interface PanelRow {
  id: string
  title: string
  /** The board status whose icon and color it shows. */
  look: StatusKind
  lastActivityAt: string | null
  /** What it is doing or last did, as one line; null when nothing says. */
  latestLine: string | null
  /** A session on this Mac runs it (a Claude Project thread's). */
  runsHere?: boolean
  /** What kind of conversation it is, when the panel lists more than one kind: an icon, named on hover and to a screen reader. */
  mark?: { icon: ReactNode; label: string }
  /** It has something not yet seen. */
  unseen?: boolean
  /** Pull requests it opened, as chips that open outside Orbit. */
  pullRequests?: readonly { url: string; number: number }[]
  /** An action beside the row (a thread's Resolve), on a person's click. */
  action?: PanelRowAction
}

export interface PanelRowAction {
  /** Its accessible name, naming the row ("Resolve Fix login"). */
  label: string
  tooltip: string
  icon: ReactNode
  disabled?: boolean
  run(): void
}

/** A group of rows under a heading; a folded one shows only its heading until opened. */
export interface PanelGroup {
  label: string
  folded: boolean
  rows: readonly PanelRow[]
}

export interface ConversationPanelProps {
  /** The panel's accessible name ("Project"). */
  label: string
  /** The main conversation, pinned on top under the caller's label ("Project chat"). */
  pinned: { label: string; runsHere?: boolean; unseen?: boolean }
  /** The rows in the caller's groups, in order; null until first read. Empty groups are not shown. */
  groups: readonly PanelGroup[] | null
  /** The search's label and placeholder ("Search threads"), and what the list says when it has no row or no match. */
  empty?: string
  search?: { label: string; none: string; noMatch: string }
  /** The row open beside the panel, or null for the main conversation. */
  openId: string | null
  now: number
  onOpen(id: string | null): void
  /** Opens a pull request outside Orbit; needed only when rows have pull requests. */
  onOpenExternal?(url: string): void
  /** What the caller shows between the pinned row and the search (a notice, a project's artifacts). */
  top?: ReactNode
}

/**
 * A side panel beside a conversation, as Claude Desktop lays out a project: the main conversation pinned on top, a search
 * over the rows' titles, then the rows in the caller's groups, folded ones closed until opened. It shows what it is
 * given and never asks where the rows came from. Opening a row changes only the conversation beside it.
 */
export function ConversationPanel({ label, pinned, groups, empty, search, openId, now, onOpen, onOpenExternal, top }: ConversationPanelProps) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () => (groups ?? []).map((g) => ({ ...g, rows: q ? g.rows.filter((r) => r.title.toLowerCase().includes(q)) : g.rows })).filter((g) => g.rows.length > 0),
    [groups, q],
  )
  const pinnedOpen = openId === null
  return (
    <aside className={search ? styles.projectPanel : styles.panel} aria-label={label}>
      <div className={styles.header}>
        <button type="button" className={styles.chat} aria-current={pinnedOpen || undefined} onClick={() => onOpen(null)}>
          <span className={styles.chatIcon}>
            <MessageSquare size={16} aria-hidden />
          </span>
          <Text variant="body-emphasis-sm" as="span" tone="inherit" className={styles.grow}>
            {pinned.label}
          </Text>
          {pinned.runsHere && <RunsHere />}
          {pinned.unseen && <Unseen />}
        </button>
        {!search && top}
      </div>
      {search && top}
      {search && <Search aria-label={search.label} placeholder={search.label} value={query} onChange={(e) => setQuery(e.target.value)} />}
      <div className={styles.groups}>
        {shown.map((group) => (
          <Group key={group.label} group={group} openId={openId} now={now} onOpen={onOpen} onOpenExternal={onOpenExternal} searching={q !== ''} />
        ))}
        {groups && shown.length === 0 && (
          <Text variant="body-sm" tone="tertiary" as="p" className={styles.empty}>
            {search ? (q ? search.noMatch : search.none) : empty}
          </Text>
        )}
      </div>
    </aside>
  )
}

/** A laptop for a conversation a session on this Mac runs, as Claude Desktop marks it. */
const RunsHere = () => <RowMark icon={<Laptop size={12} aria-hidden />} label="Runs on this Mac" />

/** A small icon named on hover and to screen readers: a row's kind (PanelRow's `mark`), or RunsHere's laptop. */
function RowMark({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <HoverTooltip content={label} inline focusable={false} role="img" aria-label={label} className={styles.runsHere}>
      {icon}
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

/** One group: its name and count, then its rows. A folded group opens on click; a search shows every match. */
function Group({
  group,
  openId,
  now,
  onOpen,
  onOpenExternal,
  searching,
}: Pick<ConversationPanelProps, 'openId' | 'now' | 'onOpen' | 'onOpenExternal'> & { group: PanelGroup; searching: boolean }) {
  // A folded group shows while it holds the open row, so the open row is always in view.
  const [opened, setOpened] = useState(!group.folded)
  const holdsOpen = group.rows.some((r) => r.id === openId)
  const open = opened || searching || holdsOpen
  const heading = (
    <>
      <Text variant="body-emphasis-sm" as="span" tone="inherit">
        {group.label}
      </Text>
      <Text variant="body-xs" as="span" tone="tertiary">
        {group.rows.length}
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
          {group.rows.map((r) => (
            <Row key={r.id} row={r} open={r.id === openId} now={now} onOpen={onOpen} onOpenExternal={onOpenExternal} />
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * One row: its status, title (bold while unseen), unread dot and age, then its latest line; highlighted while open. Its
 * pull requests follow as chips that open outside Orbit, apart from the row so they are not buttons inside a button.
 */
function Row({ row, open, now, onOpen, onOpenExternal }: { row: PanelRow; open: boolean } & Pick<ConversationPanelProps, 'now' | 'onOpen' | 'onOpenExternal'>) {
  const { action } = row
  return (
    <li className={styles.thread}>
      {action && (
        <HoverTooltip content={action.tooltip} focusable={false} className={styles.rowAction}>
          <Button hierarchy="ghost" size="xs" iconOnly startIcon={action.icon} aria-label={action.label} disabled={action.disabled} onClick={action.run} />
        </HoverTooltip>
      )}
      <button type="button" className={styles.row} aria-current={open || undefined} onClick={() => onOpen(row.id)}>
        <span className={styles.rowIcon}>
          <StatusIcon status={row.look} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowTop}>
            <Text variant="body-sm" as="span" tone="inherit" className={styles.title} data-unseen={row.unseen || undefined}>
              {row.title}
            </Text>
            {row.mark && <RowMark {...row.mark} />}
            {row.runsHere && <RunsHere />}
            {row.unseen && <Unseen />}
            {row.lastActivityAt && (
              <Text variant="body-xs" as="span" tone="tertiary" className={styles.age}>
                {formatAgo(row.lastActivityAt, now)}
              </Text>
            )}
          </span>
          {row.latestLine && (
            <Text variant="body-xs" as="span" tone="tertiary" className={styles.latest}>
              {row.latestLine}
            </Text>
          )}
        </span>
      </button>
      {row.pullRequests && row.pullRequests.length > 0 && onOpenExternal && (
        <ul className={styles.prs} aria-label={`Pull requests of ${row.title}`}>
          {row.pullRequests.map((pr) => (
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
