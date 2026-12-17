import { Button, Text } from '@orbit/design-system'
import { Check, Laptop, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CLAUDE_PROJECTS_POLL_MS,
  CLAUDE_PROJECTS_QUICK_FOR_MS,
  CLAUDE_PROJECTS_QUICK_MS,
  conversationItems,
  mergeMessages,
  type ClaudeProjectConversation,
  type ClaudeProjectConversationRef,
  type ClaudeProjectMessage,
  type ClaudeProjectSendResult,
  type ClaudeProjectSessionSettings,
} from '../../shared/claudeProjects'
import { baseModelId, effortLabel, effortsFor, listedModels, modelLabel } from '../../shared/models'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { useModels } from '../state/useModels'
import { useSessionSettings } from '../state/useSessionSettings'
import { RunSettings, type RunAgent } from '../composer/RunSettings'
import { PendingUserMessage } from './ThreadView'
import { ConversationView, useConversationPages } from './ConversationView'
import { putOutgoing, updateOutgoing, useOutgoing, type Outgoing } from '../state/projectOutgoing'
import { DeliveryActions } from './DeliveryActions'
import { LiveStatus } from './LiveStatus'
import { ProjectComposer } from './ProjectComposer'
import shared from '../shared.module.css'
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
  /**
   * Whether it is archived (its project, or a thread on its own): it takes no messages, so it has no message box. Null
   * while not known (the projects not read yet): no box either, and nothing said.
   */
  archived?: boolean | null
  /** Opens another conversation of the same project, where a stray reply went: its chat (`null`) or a thread. */
  onOpenConversation?(threadId: string | null): void
  /** Whether a session on this Mac runs this conversation, as the side panel marks it. */
  runsHere?: boolean
  /** Opens that session in Orbit's own session view; absent while Orbit does not list it. */
  onOpenLocal?(): void
  onOpenExternal(url: string): void
  /** A read of its newest messages showed: what happened before `upTo`, when that read was sent, has been seen. */
  onRead?(upTo: string): void
  /** A thread's: whether it is resolved, as the board read it (null while not read). */
  resolved?: boolean | null
  /** Resolves the thread, or reopens it, on the person's click on its header's action; absent: no action. */
  onResolve?(resolved: boolean): void
  /** A change of a thread is under way: the action waits for it. */
  resolveBusy?: boolean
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

/** Where an outgoing message that is not shown yet stands, in a line under it. */
function outgoingNote(o: Exclude<Outgoing, { state: 'sent' }>): string {
  if (o.state === 'sending') return 'Sending'
  if (o.unsure) return `May not have been sent: ${o.error}`
  if (o.strayed) return `Sent elsewhere: ${o.error}`
  return `Not sent: ${o.error}`
}

/**
 * A Claude Project's conversation: its project chat (the coordinator's) or a thread's, as claude.ai shows it, in the
 * thread view's own items. Its newest messages are read when it opens and again every CLAUDE_PROJECTS_POLL_MS while it
 * is in view (at once on coming back into view when that much time has passed); Show earlier reads back a page at a
 * time. What it reads lives only in this view: nothing is kept when it closes. The chat and each thread of a live
 * project have a message box (a thread's sends a reply into that thread): what the person sends shows at once as
 * sending, then as their message once claude.ai accepts it (and the conversation is read again once), or stays as not
 * sent with why, Send again (its Retry) and Dismiss. Nothing is resent unless the person asks. After a send that went
 * (or may have), the conversation is read every CLAUDE_PROJECTS_QUICK_MS while it is in view, until Claude's answer is in
 * and nothing works on it, and for CLAUDE_PROJECTS_QUICK_FOR_MS at most: then the usual pace again. Meanwhile its end
 * says Claude is at work (a thread's step, when claude.ai names it), and the board's read of the project is made again
 * as the answer comes, so the side panel follows. Everything else is done on claude.ai.
 */
export function RemoteThreadView({
  bridge,
  conversation,
  title,
  url,
  needsYou,
  archived = false,
  onOpenConversation,
  runsHere = false,
  onOpenLocal,
  onOpenExternal,
  onRead,
  resolved = null,
  onResolve,
  resolveBusy = false,
}: RemoteThreadViewProps) {
  const { projectId, threadId } = conversation
  const readPage = useCallback((cursor: string | null) => bridge.claudeProjects.conversation({ projectId, threadId }, cursor), [bridge, projectId, threadId])
  const rules = useMemo(() => ({ merge: mergeMessages, gapBetween: (shown: ClaudeProjectConversation, page: ClaudeProjectConversation) => gapBetween(shown, page, threadId !== null) }), [threadId])
  /**
   * When a send that went (or may have) was made: an answer is expected. Cleared once it is in and nothing works on it,
   * or CLAUDE_PROJECTS_QUICK_FOR_MS after the send.
   */
  const [expectingSince, setExpectingSince] = useState<number | null>(null)
  const expect = useCallback(() => setExpectingSince(Date.now()), [])
  // Read at once, then every poll while the view can be seen (sooner after a failure, quicker while an answer is
  // expected); Try again reads now.
  const { pages: read, loadError, readNow, showEarlier, older, earlierJoined } = useConversationPages(readPage, rules, {
    everyMs: expectingSince === null ? CLAUDE_PROJECTS_POLL_MS : CLAUDE_PROJECTS_QUICK_MS,
    onRead,
  })
  const outgoing = useOutgoing(conversation)
  const session = useSessionSettings(bridge, conversation)
  const { shown: modelsShown } = useModels()
  /** claude.ai answered a send that the project is archived: the box goes, as it does for one read as archived. */
  const refusedArchived = outgoing.some((o) => o.state === 'failed' && o.refusal === 'archived')
  const readMessages = read?.messages ?? null
  // What claude.ai accepted from this view joins what was read until a read brings claude.ai's own copy, which wins.
  const messages = useMemo(() => {
    const read = new Set(readMessages?.map((m) => m.id))
    const sent = outgoing.flatMap((o) => (o.state === 'sent' && !read.has(o.message.id) ? [o.message] : []))
    return sent.length === 0 ? readMessages : mergeMessages(sent, readMessages ?? [])
  }, [outgoing, readMessages])
  // Once a read shows a message, it is no longer outgoing: an accepted one by its id, and one whose send could not tell
  // whether it landed by the person's same words.
  useEffect(() => {
    if (!readMessages || outgoing.length === 0) return
    const ids = new Set(readMessages.map((m) => m.id))
    const words = new Set(readMessages.flatMap((m) => (m.from === 'person' ? [m.text] : [])))
    const shown = (o: Outgoing) => (o.state === 'sent' && ids.has(o.message.id)) || (o.state === 'failed' && o.unsure && words.has(o.text))
    if (outgoing.some(shown)) updateOutgoing({ projectId, threadId }, (list) => list.filter((o) => !shown(o)))
  }, [readMessages, outgoing, projectId, threadId])

  const working = read?.working === true
  // Answered: Claude wrote after the person's newest message. A message sent from here shows as theirs at once, so an
  // earlier page read back, or the answer to an earlier send, does not count; one that may not have landed is answered
  // as soon as a read shows it did not (Claude's newest message is after their newest).
  const answered = useMemo(() => {
    if (expectingSince === null || !messages) return false
    const last = (from: ClaudeProjectMessage['from']) => messages.findLastIndex((m) => m.from === from)
    return last('claude') > last('person')
  }, [expectingSince, messages])
  const settled = expectingSince === null || (answered && !working)
  useEffect(() => {
    if (expectingSince === null) return
    if (settled) {
      setExpectingSince(null)
      return
    }
    const timer = setTimeout(() => setExpectingSince(null), expectingSince + CLAUDE_PROJECTS_QUICK_FOR_MS - Date.now())
    return () => clearTimeout(timer)
  }, [expectingSince, settled])
  // The board's read (the side panel's thread status) is made again as the work starts and as it ends, not on every
  // quick read: those read only this conversation.
  const phase = settled ? 'settled' : working ? 'working' : 'waiting'
  const lastPhase = useRef(phase)
  useEffect(() => {
    if (phase === lastPhase.current) return
    lastPhase.current = phase
    if (phase !== 'waiting') void bridge.claudeProjects.refresh().catch(() => {})
  }, [phase, bridge])


  /** Sends one message (a new one, or a Retry of one not sent, with its own id), once; never again on its own. */
  const deliver = useCallback(
    async ({ id, text }: Pick<Outgoing, 'id' | 'text'>) => {
      const ref = { projectId, threadId }
      const update = (o: Outgoing) => putOutgoing(ref, o)
      update({ id, text, state: 'sending' })
      let result: ClaudeProjectSendResult
      try {
        result = await bridge.claudeProjects.send(ref, id, text)
      } catch (err) {
        result = { ok: false, error: errorMessage(err) }
      }
      if (!result.ok) {
        const { ok: _, unsure, ...why } = result
        update({ id, text, state: 'failed', ...why, unsure: unsure === true })
        // One that may have landed shows once a read brings it (the effect above), and may be answered.
        if (result.unsure) {
          expect()
          void readNow().catch(() => {})
        }
        return
      }
      update({ id, text, state: 'sent', message: result.message })
      expect()
      void readNow().catch(() => {})
    },
    [bridge, projectId, threadId, readNow, expect],
  )
  const shownArchived = archived === true || refusedArchived
  const canSend = archived === false && !refusedArchived

  const items = useMemo(() => (messages ? conversationItems(messages) : null), [messages])
  // The design system capitalizes button labels, which would read "Claude.Ai": the label stays short, the name says where.
  const openOnClaude = (
    <Button hierarchy="link" size="xs" aria-label="Open it on claude.ai" onClick={() => onOpenExternal(url)}>
      Open
    </Button>
  )

  return (
    <ConversationView
      bridge={bridge}
      title={title ?? (threadId ? 'Thread' : 'Project chat')}
      meta={`${threadId ? 'A Claude Project thread' : 'Claude Project chat'}${shownArchived ? ' · archived, read only' : ''}`}
      items={items}
      earlier={read?.earlier != null}
      showEarlier={showEarlier}
      earlierBusy={older.busy}
      earlierError={older.error}
      earlierJoined={earlierJoined}
      loadError={loadError}
      onRetry={() => void readNow()}
      openElsewhere={{ label: 'Open it on claude.ai', open: () => onOpenExternal(url) }}
      actions={
        // A live thread read by the board can be resolved, or reopened once resolved.
        threadId &&
        onResolve &&
        resolved !== null &&
        archived === false && (
          <Button hierarchy="secondary" size="sm" startIcon={resolved ? <RotateCcw /> : <Check />} disabled={resolveBusy} onClick={() => onResolve(!resolved)}>
            {resolved ? 'Reopen' : 'Resolve'}
          </Button>
        )
      }
      header={
        <>
          {runsHere && (
            <Text variant="body-sm" tone="tertiary" as="p" className={styles.runsHere}>
              <Laptop size={14} aria-hidden />
              Runs on this Mac
              {onOpenLocal && (
                <>
                  {' · '}
                  <Button hierarchy="link" size="xs" className={shared.verbatimControl} onClick={onOpenLocal}>
                    Open the session
                  </Button>
                </>
              )}
            </Text>
          )}
          {session.settings && <SessionSettings settings={session.settings} shown={modelsShown} disabled={!canSend} onChange={session.change} />}
        </>
      }
      live={
        // A thread's session at work, or an answer awaited after a send: the project chat's reads cannot tell whether the
        // coordinator works, so it is at work until its answer comes.
        (working || (expectingSince !== null && !answered)) && <LiveStatus provider="claude" step={{ tool: null, text: read?.step ?? null }} />
      }
      after={outgoing.map((o) => {
        if (o.state === 'sent') return null
        const strayed = o.state === 'failed' ? o.strayed : undefined
        return (
          <PendingUserMessage
            key={o.id}
            label={o.state === 'sending' ? 'Sending' : strayed ? 'Sent elsewhere' : 'Not sent'}
            text={o.text}
            tone={o.state === 'failed' ? 'system-destructive' : 'tertiary'}
            note={outgoingNote(o)}
          >
            {strayed && onOpenConversation && (
              <Button hierarchy="link" size="xs" onClick={() => onOpenConversation(strayed.threadId)}>
                {strayed.threadId ? 'Open the thread it went to' : 'Open the project chat'}
              </Button>
            )}
            {o.state === 'failed' && (
              <DeliveryActions
                // A refused message cannot go, and a stray one already exists where it went.
                canResend={!o.refusal && !o.strayed}
                whyNot={null}
                onResolve={async (action) => (action === 'resend' ? deliver(o) : updateOutgoing(conversation, (list) => list.filter((x) => x.id !== o.id)))}
              />
            )}
          </PendingUserMessage>
        )
      })}
      pending={outgoing.length > 0}
      note={
        needsYou && (
          <Text variant="body-sm" tone="system-warning" role="note">
            {canSend ? 'Waiting on you: reply below.' : <>{'Waiting on you: answer on claude.ai. '}{openOnClaude}</>}
          </Text>
        )
      }
      dock={canSend && <ProjectComposer placeholder={threadId ? 'Reply in this thread' : 'Message the project'} onSend={(text) => void deliver({ id: crypto.randomUUID(), text })} />}
    />
  )
}

/**
 * The model and effort the conversation's session runs on, each a menu of Orbit's Claude models and the model's levels
 * (RunSettings, as a running session's own, without Fast: claude.ai's sessions keep no speed), and when a pick applies:
 * from the next message. When the last answer came from another model (a change since, or claude.ai's own fallback), it
 * says which. Picking what is already in force sends nothing. Read only (`disabled`) where nothing can be sent.
 */
function SessionSettings({
  settings,
  shown,
  disabled,
  onChange,
}: {
  settings: ClaudeProjectSessionSettings
  shown: Record<string, boolean>
  disabled: boolean
  onChange(change: { model: string } | { effort: string }): Promise<void>
}) {
  if (!settings.model) return null
  const model = baseModelId(settings.model)
  const wide = settings.model !== model
  const label = (id: string) => modelLabel(baseModelId(id), 'claude')
  const answeredBy = settings.answeredBy && label(settings.answeredBy)
  const agent: RunAgent = {
    provider: 'claude',
    model,
    fast: false,
    effort: settings.effort,
    models: listedModels('claude', shown, model).map((m) => m.id),
    onModel: (m) => (m === model ? Promise.resolve() : onChange({ model: m })),
    onEffort: (e) => (e === settings.effort ? Promise.resolve() : onChange({ effort: e })),
  }
  const notes = [
    // claude.ai's long-context variant (`[1m]`) has no entry of its own in Orbit's list, so picking another model ends it.
    wide && 'Long context',
    // A model outside Orbit's list has no effort picker: its effort is said instead.
    settings.effort && effortsFor(model, 'claude').length === 0 && `Effort: ${effortLabel(settings.effort)}`,
    answeredBy && answeredBy !== label(model) && `Last answer: ${answeredBy}`,
    !disabled && 'Changes apply from the next message',
  ].filter(Boolean)
  return (
    <div className={styles.sessionRow}>
      <RunSettings agent={agent} disabled={disabled} />
      {notes.length > 0 && (
        <Text variant="body-sm" tone="tertiary" as="span">
          {notes.join(' · ')}
        </Text>
      )}
    </div>
  )
}
