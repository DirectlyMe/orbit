import { Button, HoverTooltip, Text } from '@orbit/design-system'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CLAUDE_PROJECTS_POLL_MS,
  conversationItems,
  mergeMessages,
  type ClaudeProjectConversationRef,
  type ClaudeProjectMessage,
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
  onBack(): void
  onOpenExternal(url: string): void
  /** Shows another conversation of the project: from a thread, its project chat. */
  onShow(conversation: ClaudeProjectConversationRef): void
}

/**
 * A Claude Project's conversation, read only: its project chat (the coordinator's) or a thread's, as claude.ai shows it,
 * in the thread view's own items. Its newest messages are read when it opens and again every CLAUDE_PROJECTS_POLL_MS
 * while it is in view; Show earlier reads back a page at a time. What it reads lives only in this view: nothing is kept
 * when it closes. Nothing here acts on the conversation: answering, and everything else, happens on claude.ai.
 */
export function RemoteThreadView({ bridge, conversation, title, url, needsYou, onBack, onOpenExternal, onShow }: RemoteThreadViewProps) {
  const [messages, setMessages] = useState<ClaudeProjectMessage[] | null>(null)
  /** The cursor for the page before the earliest shown; null at the start, undefined until the first read. */
  const [earlier, setEarlier] = useState<string | null | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const older = useAction()
  const links = useAction()
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  /** Set while a page of earlier messages lands: how far the reader was from the end, kept as they are added above. */
  const fromEnd = useRef<number | null>(null)
  const { projectId, threadId } = conversation

  const readNewest = useCallback(async () => {
    try {
      const page = await bridge.claudeProjects.conversation({ projectId, threadId }, null)
      setMessages((prev) => mergeMessages(prev ?? [], page.messages))
      setEarlier((prev) => (prev === undefined ? page.earlier : prev))
      setLoadError(null)
    } catch (err) {
      setLoadError(errorMessage(err))
    }
  }, [bridge, projectId, threadId])

  // Read at once, then every poll while the view can be seen (not covered by Settings, the window not hidden).
  const visible = useDocumentVisible()
  const covered = useCovered()
  const shown = visible && !covered
  useEffect(() => {
    if (!shown) return
    void readNewest()
    const timer = setInterval(() => void readNewest(), CLAUDE_PROJECTS_POLL_MS)
    return () => clearInterval(timer)
  }, [readNewest, shown])

  const showEarlier = () => {
    if (!earlier) return
    void older.run(async () => {
      const page = await bridge.claudeProjects.conversation({ projectId, threadId }, earlier)
      const el = scrollRef.current
      fromEnd.current = el ? el.scrollHeight - el.scrollTop : null
      setMessages((prev) => mergeMessages(page.messages, prev ?? []))
      setEarlier(page.earlier)
    })
  }

  // The reader keeps their place: at the end, new messages keep them there; reading back, a page added above does not
  // move what they read.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !messages) return
    if (fromEnd.current !== null) {
      el.scrollTop = el.scrollHeight - fromEnd.current
      fromEnd.current = null
    } else if (atBottom.current) el.scrollTop = el.scrollHeight
  }, [messages])

  const items = useMemo(() => (messages ? conversationItems(messages) : []), [messages])
  const { run: runLink } = links
  const openLink = useCallback((href: string) => void runLink(() => bridge.openLink(href, null)), [bridge, runLink])
  const name = title ?? (threadId ? 'Thread' : 'Project chat')

  return (
    <div className={styles.view}>
      <div className={styles.bar}>
        <div className={styles.measure}>
          <div className={styles.topRow}>
            <Button hierarchy="ghost" size="xs" startIcon={<ArrowLeft />} onClick={onBack}>
              Home
            </Button>
            {threadId && (
              <Button hierarchy="ghost" size="xs" onClick={() => onShow({ projectId, threadId: null })}>
                Project chat
              </Button>
            )}
          </div>
        </div>
      </div>
      <div ref={scrollRef} className={styles.scroll} onScroll={(e) => (atBottom.current = nearEnd(e.currentTarget))}>
        <div className={styles.measure}>
          <header className={styles.header}>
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
              <Button hierarchy="link" size="xs" aria-label="Open it on claude.ai" onClick={() => onOpenExternal(url)}>
                Open
              </Button>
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
                <Item key={item.id} item={item} provider="claude" folder={null} onOpenLink={openLink} />
              ))}
            </ol>
          )}
          {messages?.length === 0 && !loadError && (
            <Text variant="body-sm" tone="tertiary">
              No messages yet
            </Text>
          )}
          {needsYou && (
            <Text variant="body-sm" tone="system-warning" role="note">
              {'Waiting on you: answer on claude.ai. '}
              <Button hierarchy="link" size="xs" aria-label="Answer on claude.ai" onClick={() => onOpenExternal(url)}>
                Open
              </Button>
            </Text>
          )}
        </div>
      </div>
    </div>
  )
}
