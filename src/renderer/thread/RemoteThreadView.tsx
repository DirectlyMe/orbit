import { Button, HoverTooltip, Text } from '@orbit/design-system'
import { ArrowLeft, ArrowUpRight, ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CLAUDE_PROJECTS_POLL_MS,
  CLAUDE_PROJECTS_RETRY_MS,
  conversationItems,
  mergeMessages,
  type ClaudeProjectConversation,
  type ClaudeProjectConversationRef,
} from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { useDocumentVisible } from '../state/attended'
import { useCovered } from '../state/covered'
import { useAction } from '../state/useAction'
import { Item, nearEnd } from './ThreadView'
import styles from './ThreadView.module.css'

export interface RemoteThreadViewProps {
  bridge: Pick<OrbitBridge, 'claudeProjects' | 'openLink'>
  conversation: ClaudeProjectConversationRef
  /** The project's name or the thread's title, as its card shows it; null until the board has read it. */
  title: string | null
  /** Its page on claude.ai, where it is answered and acted on. */
  url: string
  /** Whether it waits on the person: the view says where to answer. */
  needsYou: boolean
  /** A thread's project, by name (null until read): its header leads back to the project chat with it. */
  projectName?: string | null
  onOpenProjectChat?(): void
  onBack(): void
  onOpenExternal(url: string): void
  /** A read of its newest messages showed: what happened before `upTo`, when that read was sent, has been seen. */
  onRead?(upTo: string): void
}

/**
 * Whether the newest page leaves a gap after what is shown: it does not reach back to the start, and none of its
 * messages is one already shown (a thread's page always opens with the thread's first message, which does not count).
 * More came in between reads than a page holds, so what is shown is set aside for the page, which reads back from there.
 */
function gapBetween(shown: ClaudeProjectConversation, page: ClaudeProjectConversation, thread: boolean): boolean {
  if (page.earlier === null) return false
  const known = new Set(shown.messages.map((m) => m.id))
  const replies = thread ? page.messages.slice(1) : page.messages
  return replies.length > 0 && !replies.some((m) => known.has(m.id))
}

/**
 * A Claude Project's conversation, read only: its project chat (the coordinator's) or a thread's, as claude.ai shows it,
 * in the thread view's own items. Its newest messages are read when it opens and again every CLAUDE_PROJECTS_POLL_MS
 * while it is in view (at once on coming back into view when that much time has passed); Show earlier reads back a page
 * at a time. What it reads lives only in this view: nothing is kept when it closes. Nothing here acts on the conversation: answering, and everything else, happens on claude.ai.
 */
export function RemoteThreadView({
  bridge,
  conversation,
  title,
  url,
  needsYou,
  projectName = null,
  onOpenProjectChat,
  onBack,
  onOpenExternal,
  onRead,
}: RemoteThreadViewProps) {
  /** What has been read: null until the first read lands. `earlier` is the cursor of the page before the first shown. */
  const [read, setRead] = useState<ClaudeProjectConversation | null>(null)
  const readDone = useRef(onRead)
  readDone.current = onRead
  const [loadError, setLoadError] = useState<string | null>(null)
  const older = useAction()
  const links = useAction()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  /**
   * Set while a page of earlier messages lands: how far the reader was from the end, kept as they are added above, and
   * the cursor the joined read has (a page that did not join leaves it unused).
   */
  const fromEnd = useRef<{ keep: number; earlier: string | null } | null>(null)
  /** The newest read started last: an older one that lands after it is dropped. */
  const seq = useRef(0)
  /** When the last newest read started, and whether it failed: what coming back into view measures a poll (or retry) from. */
  const readAt = useRef(-Infinity)
  const failed = useRef(false)
  const { projectId, threadId } = conversation
  const messages = read?.messages ?? null

  const readNewest = useCallback(async () => {
    const mine = ++seq.current
    const sent = Date.now()
    readAt.current = sent
    try {
      const page = await bridge.claudeProjects.conversation({ projectId, threadId }, null)
      if (mine !== seq.current) return
      failed.current = false
      setRead((prev) => (prev && !gapBetween(prev, page, threadId !== null) ? { ...prev, messages: mergeMessages(prev.messages, page.messages) } : page))
      setLoadError(null)
      readDone.current?.(new Date(sent).toISOString())
    } catch (err) {
      if (mine !== seq.current) return
      failed.current = true
      setLoadError(errorMessage(err))
    }
  }, [bridge, projectId, threadId])

  // Read at once, then every poll while the view can be seen (not covered by Settings, the window not hidden); seen
  // again, it reads at once only when a poll is due.
  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    const poll = () => void readNewest()
    let timer: ReturnType<typeof setInterval> | undefined
    const start = () => {
      poll()
      timer = setInterval(poll, CLAUDE_PROJECTS_POLL_MS)
    }
    const due = readAt.current + (failed.current ? CLAUDE_PROJECTS_RETRY_MS : CLAUDE_PROJECTS_POLL_MS) - Date.now()
    let wait: ReturnType<typeof setTimeout> | undefined
    if (due > 0) wait = setTimeout(start, due)
    else start()
    return () => {
      clearTimeout(wait)
      clearInterval(timer)
    }
  }, [readNewest, shown])

  const earlier = read?.earlier ?? null
  const showEarlier = () => {
    if (!earlier) return
    void older.run(async () => {
      const page = await bridge.claudeProjects.conversation({ projectId, threadId }, earlier)
      const el = scrollRef.current
      fromEnd.current = el ? { keep: el.scrollHeight - el.scrollTop, earlier: page.earlier } : null
      // What is shown was set aside for a newer page while this read (more came in than a page holds): it does not join on.
      setRead((prev) => (prev?.earlier === earlier ? { messages: mergeMessages(page.messages, prev.messages), earlier: page.earlier } : prev))
    })
  }

  // The reader keeps their place: at the end, new messages (and a size change: a long message laid out, the window
  // resized) keep them there; reading back, a page added above does not move what they read.
  const place = useCallback(() => {
    const el = scrollRef.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !messages) return
    const back = fromEnd.current
    fromEnd.current = null
    if (back && back.earlier === earlier) el.scrollTop = el.scrollHeight - back.keep
    else place()
  }, [messages, earlier, place])
  useEffect(() => {
    const observer = new ResizeObserver(place)
    for (const el of [scrollRef.current, contentRef.current]) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [place])

  const items = useMemo(() => (messages ? conversationItems(messages) : []), [messages])
  const { run: runLink } = links
  const openLink = useCallback((href: string) => void runLink(() => bridge.openLink(href, null)), [bridge, runLink])
  const name = title ?? (threadId ? 'Thread' : 'Project chat')
  // The design system capitalizes button labels, which would read "Claude.Ai": the label stays short, the name says where.
  const openOnClaude = (
    <Button hierarchy="link" size="xs" aria-label="Open it on claude.ai" onClick={() => onOpenExternal(url)}>
      Open
    </Button>
  )

  return (
    <div className={styles.view}>
      <div className={styles.bar}>
        <div className={styles.measure}>
          <div className={styles.topRow}>
            <Button hierarchy="ghost" size="xs" startIcon={<ArrowLeft />} onClick={onBack}>
              Home
            </Button>
          </div>
        </div>
      </div>
      <div ref={scrollRef} className={styles.scroll} onScroll={(e) => (atBottom.current = nearEnd(e.currentTarget))}>
        <div ref={contentRef} className={styles.measure}>
          <header className={styles.header}>
            {threadId && onOpenProjectChat && (
              <nav aria-label="Breadcrumb" className={styles.crumbs}>
                {/* A plain button: the design system's capitalizes its label, and a project's name is shown as written. */}
                <button type="button" className={styles.crumbLink} onClick={onOpenProjectChat}>
                  <Text variant="body-sm" tone="inherit" as="span">
                    {projectName ?? 'Project chat'}
                  </Text>
                </button>
                <ChevronRight size={12} aria-hidden />
                <Text variant="body-sm" tone="tertiary" as="span" aria-current="page" className={styles.crumb}>
                  Thread
                </Text>
              </nav>
            )}
            <div className={styles.titleRow}>
              <Text variant="heading-h3" as="h1" className={styles.title}>
                {name}
              </Text>
              <HoverTooltip content="Open on claude.ai" focusable={false}>
                <Button hierarchy="ghost" size="sm" iconOnly startIcon={<ArrowUpRight />} aria-label="Open on claude.ai" onClick={() => onOpenExternal(url)} />
              </HoverTooltip>
            </div>
            <Text variant="body-sm" tone="tertiary" as="p" className={styles.meta}>
              {threadId ? 'A Claude Project thread' : 'Claude Project chat'} · read only, answered on claude.ai
            </Text>
          </header>
          {loadError && (
            <Text variant="body-sm" tone="system-destructive" role="alert">
              {`${loadError} You can still open it on claude.ai. `}
              <Button hierarchy="link" size="xs" onClick={() => void readNewest()}>
                Try again
              </Button>{' '}
              {openOnClaude}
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
          {messages && (
            <ol className={styles.items} aria-label="Thread">
              {items.map((item) => (
                <Item key={item.id} item={item} provider="claude" folder={null} onOpenLink={openLink} webOnly />
              ))}
            </ol>
          )}
          {messages?.length === 0 && !earlier && !loadError && (
            <Text variant="body-sm" tone="tertiary">
              No messages yet
            </Text>
          )}
          {needsYou && (
            <Text variant="body-sm" tone="system-warning" role="note">
              {'Waiting on you: answer on claude.ai. '}
              {openOnClaude}
            </Text>
          )}
        </div>
      </div>
    </div>
  )
}
