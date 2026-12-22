import { Button, HoverTooltip, Text } from '@orbit/design-system'
import { ArrowUpRight } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '../../shared/errors'
import { mergeById, pageGap, type ConversationPage } from '../../shared/pages'
import type { ThreadItem } from '../../shared/thread'
import type { OrbitBridge, Provider } from '../../shared/types'
import type { Visit } from '../state/history'
import { useDocumentVisible } from '../state/attended'
import { useCovered } from '../state/covered'
import { useAction } from '../state/useAction'
import { usePollWhileShown } from '../state/usePollWhileShown'
import { Item, nearEnd } from './ThreadView'
import styles from './ThreadView.module.css'

/** How a caller's pages join: what two reads hold together, and whether a newest page leaves a gap after what is shown. */
export interface PageRules<M> {
  merge(older: readonly M[], newer: readonly M[]): M[]
  gapBetween(shown: ConversationPage<M>, page: ConversationPage<M>): boolean
}

/**
 * A conversation read a page at a time from its newest back, through `read` (the newest page for a null cursor): read at
 * once, then every `everyMs` while it can be seen (usePollWhileShown), each newest page joined to what is shown unless
 * it leaves a gap, when what is shown is set aside for it. Show earlier reads the page before what is shown; a page
 * read back from before what a newer page set aside is dropped. `onRead` is told, after each newest read lands, when
 * that read was sent. `read` should be stable: a new one starts over.
 */
export function useConversationPages<P extends ConversationPage<unknown>>(
  read: (cursor: string | null) => Promise<P>,
  rules: PageRules<P['messages'][number]>,
  options: { everyMs?: number; onRead?(sentAt: string): void } = {},
) {
  /**
   * What has been read (null until the first read lands; `earlier` is the cursor of the page before the first shown),
   * for which reader, and how many pages read back have joined (so the view keeps the reader's place rather than
   * following the end). A new reader starts over: nothing read through the last one is shown.
   */
  const [state, setState] = useState<{ read: typeof read; pages: P | null; joins: number; loadError: string | null }>({ read, pages: null, joins: 0, loadError: null })
  /** The newest read started last: an older one that lands after it, or one through a reader since replaced, is dropped. */
  const seq = useRef(0)
  if (state.read !== read) {
    seq.current++
    setState({ read, pages: null, joins: 0, loadError: null })
  }
  // A read that completes after leaving a conversation cannot mark its new output as seen.
  useLayoutEffect(() => () => { seq.current++ }, [])
  const older = useAction()
  const onRead = useRef(options.onRead)
  onRead.current = options.onRead
  const rulesRef = useRef(rules)
  rulesRef.current = rules

  const readNewest = useCallback(async () => {
    const mine = ++seq.current
    const sent = Date.now()
    const mineOnly = (update: (s: typeof state) => typeof state) => setState((s) => (s.read === read ? update(s) : s))
    try {
      const page = await read(null)
      if (mine !== seq.current) return
      const { merge, gapBetween } = rulesRef.current
      mineOnly((s) => ({
        ...s,
        loadError: null,
        pages: s.pages && !gapBetween(s.pages, page) ? { ...page, messages: merge(s.pages.messages, page.messages), earlier: s.pages.earlier } : page,
      }))
      onRead.current?.(new Date(sent).toISOString())
    } catch (err) {
      if (mine !== seq.current) return
      mineOnly((s) => ({ ...s, loadError: errorMessage(err) }))
      throw err
    }
  }, [read])
  const readNow = usePollWhileShown(readNewest, options.everyMs)

  const earlier = state.pages?.earlier ?? null
  const showEarlier = useCallback(() => {
    if (!earlier) return
    void older.run(async () => {
      const page = await read(earlier)
      // What is shown was set aside for a newer page while this read (more came in than a page holds), or belongs to
      // another reader now: it does not join on.
      setState((s) =>
        s.read === read && s.pages?.earlier === earlier
          ? { ...s, joins: s.joins + 1, pages: { ...s.pages, messages: rulesRef.current.merge(page.messages, s.pages.messages), earlier: page.earlier } }
          : s,
      )
    })
  }, [earlier, older, read])

  return { pages: state.pages, loadError: state.loadError, readNow, showEarlier, older, earlierJoined: state.joins }
}

/** What the view needs of useConversationPages. */
export type ConversationPages = Pick<ReturnType<typeof useConversationPages>, 'pages' | 'loadError' | 'readNow' | 'showEarlier' | 'older' | 'earlierJoined'>

export interface ConversationViewProps {
  visit?: Visit
  generation?: number
  provider?: Provider
  bridge: Pick<OrbitBridge, 'openLink'>
  /** Its heading. */
  title: string
  /** The line under the heading, saying what it is. */
  meta: string
  /** Its items, oldest first; null until first read. */
  items: readonly ThreadItem[] | null
  /** Its reads (useConversationPages): Show earlier, why a read failed and Try again, and the reader's place kept. */
  pages: ConversationPages
  /**
   * Opens it elsewhere, said as where it opens ("on claude.ai"): a button beside the heading, and a way out in a read
   * error. Absent: neither.
   */
  openElsewhere?: { where: string; open(): void }
  /** Controls beside the heading before Open elsewhere (a thread's Resolve). */
  actions?: ReactNode
  /** Lines under the meta line (runs on this Mac, the model a session runs on). */
  header?: ReactNode
  /** After the items, inside the list (the line saying it is at work). */
  live?: ReactNode
  /** After the list (messages being sent), then a note (waiting on you, cannot be answered from here). */
  after?: ReactNode
  /** Says no messages when there are none and nothing is pending. */
  pending?: boolean
  note?: ReactNode
  /** The box at the bottom (a composer); absent: none. */
  dock?: ReactNode
}

/**
 * A conversation read in Orbit, in the thread view's own items: a heading with what it is, its items with Show earlier
 * above them, then what the caller adds (a live line, pending messages, a note, a composer). It shows what it is given
 * and reads nothing itself (useConversationPages reads). The reader keeps their place: at the end, new items (and a
 * size change: a long message laid out, the window resized) keep them there; reading back, a page added above does not
 * move what they read.
 */
export function ConversationView({
  visit,
  generation = 0,
  provider,
  bridge,
  title,
  meta,
  items,
  pages: { pages, loadError, readNow, showEarlier, older, earlierJoined },
  openElsewhere,
  actions,
  header,
  live,
  after,
  pending = false,
  note,
  dock,
}: ConversationViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const restore = useRef(visit?.conversation?.generation === generation ? visit.conversation : undefined)
  const atBottom = useRef(restore.current?.top === undefined)
  const visible = useDocumentVisible()
  const covered = useCovered()
  // Replay only pages the reader requested. A failed page waits for an explicit retry.
  const restoring = !!pages?.earlier && earlierJoined < (restore.current?.earlier ?? 0)
  useEffect(() => {
    if (restoring && visible && !covered && !loadError && !older.busy && !older.error) showEarlier()
  }, [restoring, visible, covered, loadError, older.busy, older.error, showEarlier])
  /** How far the reader is from the end, kept as they scroll and as items land, for a page joining above. */
  const fromEnd = useRef(0)
  const joined = useRef(earlierJoined)
  const links = useAction()

  const place = useCallback(() => {
    const el = scrollRef.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !items || restoring || (restore.current && !pages)) return
    const saved = restore.current
    restore.current = undefined
    if (saved?.top !== undefined) {
      el.scrollTop = saved.top
      atBottom.current = nearEnd(el)
    } else if (!saved && joined.current !== earlierJoined) el.scrollTop = el.scrollHeight - fromEnd.current
    else place()
    if (visit) visit.conversation = { generation, earlier: earlierJoined, top: atBottom.current ? undefined : el.scrollTop }
    joined.current = earlierJoined
    fromEnd.current = el.scrollHeight - el.scrollTop
  }, [items, pages, earlierJoined, place, visit, generation, restoring])
  useEffect(() => {
    const observer = new ResizeObserver(place)
    for (const el of [scrollRef.current, contentRef.current]) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [place])

  const { run: runLink } = links
  const openLink = useCallback((href: string) => void runLink(() => bridge.openLink(href, null)), [bridge, runLink])
  const earlier = pages?.earlier != null
  const where = openElsewhere?.where

  return (
    <div className={styles.view}>
      <div
        ref={scrollRef}
        className={`${styles.scroll} ${styles.unbarred}`}
        onScroll={(e) => {
          if (restore.current) return
          atBottom.current = nearEnd(e.currentTarget)
          if (visit?.conversation) visit.conversation.top = atBottom.current ? undefined : e.currentTarget.scrollTop
          fromEnd.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop
        }}
      >
        <div ref={contentRef} className={styles.measure}>
          <header className={styles.header}>
            <div className={styles.titleRow}>
              <Text variant="heading-h3" as="h1" className={styles.title}>
                {title}
              </Text>
              {actions}
              {openElsewhere && (
                <HoverTooltip content={`Open ${where}`} focusable={false}>
                  <Button hierarchy="ghost" size="sm" iconOnly startIcon={<ArrowUpRight />} aria-label={`Open ${where}`} onClick={openElsewhere.open} />
                </HoverTooltip>
              )}
            </div>
            <Text variant="body-sm" tone="tertiary" as="p" className={styles.meta}>
              {meta}
            </Text>
            {header}
          </header>
          {loadError && (
            <Text variant="body-sm" tone="system-destructive" role="alert">
              {openElsewhere ? `${loadError} You can still open it ${where}. ` : `${loadError} `}
              <Button hierarchy="link" size="xs" onClick={() => void readNow()}>
                Try again
              </Button>
              {openElsewhere && (
                <>
                  {' '}
                  <OpenElsewhere {...openElsewhere} />
                </>
              )}
            </Text>
          )}
          {earlier && (
            <Button hierarchy="secondary" size="xs" disabled={older.busy} onClick={showEarlier}>
              Show earlier messages
            </Button>
          )}
          {(older.error || links.error) && (
            <Text variant="body-sm" tone="system-destructive" role="alert">
              {older.error ?? links.error}
            </Text>
          )}
          {items && (
            <ol className={styles.items} aria-label="Thread">
              {items.map((item) => (
                <Item key={item.id} item={item} provider={provider ?? 'claude'} folder={null} onOpenLink={openLink} webOnly={!provider} />
              ))}
              {live}
            </ol>
          )}
          {after}
          {items?.length === 0 && !pending && !earlier && !loadError && (
            <Text variant="body-sm" tone="tertiary">
              No messages yet
            </Text>
          )}
          {note}
        </div>
      </div>
      {dock && (
        <div className={styles.dock}>
          <div className={styles.measure}>{dock}</div>
        </div>
      )}
    </div>
  )
}

/** Thread items join by id in the order read; a newest page joins unless it leaves a gap. */
const ITEM_RULES: PageRules<ThreadItem> = { merge: (older, newer) => mergeById(older, newer), gapBetween: (shown, page) => pageGap(shown, page) }

/**
 * A link that opens a conversation elsewhere, named for where ("Open it on claude.ai"). The design system capitalizes
 * button labels, which would read "Claude.Ai": the label stays short, the name says where.
 */
export function OpenElsewhere({ where, open }: NonNullable<ConversationViewProps['openElsewhere']>) {
  return (
    <Button hierarchy="link" size="xs" aria-label={`Open it ${where}`} onClick={open}>
      Open
    </Button>
  )
}

export interface ReadOnlyConversationViewProps extends Pick<ConversationViewProps, 'bridge' | 'title' | 'meta' | 'header' | 'note' | 'openElsewhere'> {
  provider: Provider
  /** Reads a page of its items from the newest back (the newest for a null cursor). Should be stable: a new one starts over. */
  read(cursor: string | null): Promise<ConversationPage<ThreadItem>>
  /** How often its newest page is read again while it can be seen; the usual poll when absent. */
  everyMs?: number
  /** Its newest page is read again at once whenever this changes (a status, say), whatever the pace. */
  readAgainOn?: unknown
  /** A line at its end saying it is at work; absent: none. */
  live?: ReactNode
}

/**
 * A conversation that cannot be answered from Orbit, read through the caller's reader: no message box, no controls
 * that act on it, and nothing said of any service the caller does not name.
 */
export function ReadOnlyConversationView({ read, everyMs, readAgainOn, ...view }: ReadOnlyConversationViewProps) {
  const pages = useConversationPages(read, ITEM_RULES, { everyMs })
  const { readNow } = pages
  const previous = useRef(readAgainOn)
  useEffect(() => {
    if (previous.current !== readAgainOn) void readNow()
    previous.current = readAgainOn
  }, [readAgainOn, readNow])
  return <ConversationView {...view} items={pages.pages?.messages ?? null} pages={pages} />
}
