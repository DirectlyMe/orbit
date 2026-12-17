import { Button, Text } from '@orbit/design-system'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { subagentLine, subagentsOfJob, SUBAGENTS_POLL_MS, type Subagent, type SubagentStatus } from '../../shared/subagents'
import type { SessionRef } from '../../shared/thread'
import type { BackgroundJob, OrbitBridge, StatusKind } from '../../shared/types'
import { inertWhen } from '../inert'
import { Covered, useCovered } from '../state/covered'
import { usePollWhileShown } from '../state/usePollWhileShown'
import { useNow } from '../state/useNow'
import { ConversationPanel, type PanelGroup, type PanelRow } from './ConversationPanel'
import { ReadOnlyConversationView } from './ConversationView'
import { LiveStatus } from './LiveStatus'
import type { JobOpener } from './TaskList'
import styles from './SubagentsPanel.module.css'

/** How often the rows' "ago" times move on. */
const AGO_TICK_MS = 30_000

/** Each status as a board status icon, and what the row says when it is no longer at work. */
const LOOK: Record<SubagentStatus, { look: StatusKind; line: string | null }> = {
  working: { look: 'working', line: null },
  finished: { look: 'done', line: null },
  stopped: { look: 'ready', line: 'Stopped' },
  unfinished: { look: 'ready', line: "Didn't finish" },
}

const rowOf = (s: Subagent): PanelRow => ({
  id: s.id,
  title: s.workflowRunId ? `${s.workflowRunId}: ${s.name}` : s.name,
  look: LOOK[s.status].look,
  lastActivityAt: s.lastActiveAt,
  latestLine: s.status === 'working' ? subagentLine(s) : LOOK[s.status].line,
})

/** A session's subagents, read again while its view can be seen; null until first read, and while `reads` is off. */
function useSubagents(bridge: OrbitBridge, session: SessionRef, reads: boolean): Subagent[] | null {
  const [list, setList] = useState<{ key: string; json: string; agents: Subagent[] } | null>(null)
  const { type, id } = session
  const key = `${type}:${id}`
  // A new object for the same session is no new read; a read that finds nothing new changes nothing.
  const read = useCallback(async () => {
    if (!reads) return
    const agents = await bridge.sessions.subagents({ type, id } as SessionRef)
    const json = JSON.stringify(agents)
    setList((last) => (last?.key === key && last.json === json ? last : { key, json, agents }))
  }, [bridge, type, id, key, reads])
  // A provider whose subagents Orbit cannot read has nothing to poll for: the usual pace keeps the no-op rare.
  usePollWhileShown(read, reads ? SUBAGENTS_POLL_MS : undefined)
  return reads && list?.key === key ? list.agents : null
}

export interface SessionSubagentsProps {
  bridge: OrbitBridge
  session: SessionRef
  /** The session's name, as its tab shows it; the open subagent's note names it. */
  sessionTitle: string | undefined
  /** Whether Orbit reads this session's provider's subagents; off: the view shows alone and nothing is read. */
  reads: boolean
  /**
   * The session's own view, given a way to open a background job's subagent here (TaskList's rows). It stays mounted
   * while a subagent is open, so its composer keeps what was typed and it keeps its place.
   */
  children(openJob: JobOpener | undefined): ReactNode
}

/**
 * A Claude session's view with its subagents beside it, laid out as a Claude Project is: the session pinned on top of
 * a panel of the subagents it started, grouped Working then Finished (folded), each opening read only where the
 * session's conversation was. A session that started none shows its view alone, as it always has. The panel shows
 * once a subagent works (or one is open) and stays as they finish, until the person hides or shows it. The session's
 * view keeps one place in the tree throughout, so subagents appearing never remount it.
 */
export function SessionSubagents({ bridge, session, sessionTitle, reads, children }: SessionSubagentsProps) {
  const agents = useSubagents(bridge, session, reads)
  const now = useNow(AGO_TICK_MS)
  const covered = useCovered()
  const [openId, setOpenId] = useState<string | null>(null)
  // null: follow the subagents (shown once any has worked while the view is open); true or false: what the person chose.
  const [chosen, setChosen] = useState<boolean | null>(null)
  // Once shown for a working subagent, the panel stays as its subagents finish, so a row does not vanish as it is read.
  const [sawWorking, setSawWorking] = useState(false)
  if (!sawWorking && agents?.some((s) => s.status === 'working')) setSawWorking(true)
  const groups = useMemo(
    (): PanelGroup[] | null =>
      agents && [
        { label: 'Working', folded: false, rows: agents.filter((s) => s.status === 'working').map(rowOf) },
        { label: 'Finished', folded: true, rows: agents.filter((s) => s.status !== 'working').map(rowOf) },
      ],
    [agents],
  )
  const open = openId !== null ? agents?.find((s) => s.id === openId) : undefined
  const any = !!agents && agents.length > 0
  // A job's row opens only once its subagent has been read.
  const openJob = useCallback(
    (job: BackgroundJob) => {
      const target = agents && subagentsOfJob(agents, job)[0]
      if (!target) return undefined
      return () => {
        setOpenId(target.id)
        setChosen(true)
      }
    },
    [agents],
  )
  // Opened from the session's own view, which then hides: focus goes to the subagent rather than being lost.
  const sessionRef = useRef<HTMLDivElement>(null)
  const subagentRef = useRef<HTMLDivElement>(null)
  const openKey = open?.id
  useEffect(() => {
    const active = document.activeElement
    if (openKey && (!active || active === document.body || sessionRef.current?.contains(active))) subagentRef.current?.focus()
  }, [openKey])
  const shown = any && (chosen ?? (open !== undefined || sawWorking))
  return (
    <div className={styles.layout}>
      <div className={styles.conversation}>
        {/* Hidden, not unmounted, while a subagent is open: it keeps its scroll and draft, and does not count as seen. */}
        <div ref={sessionRef} className={styles.session} hidden={open !== undefined} {...inertWhen(open !== undefined)}>
          <Covered.Provider value={covered || open !== undefined}>{children(any ? openJob : undefined)}</Covered.Provider>
        </div>
        {open && (
          <div ref={subagentRef} tabIndex={-1} className={styles.subagent} aria-label={`Subagent ${open.name}`} role="region">
            <SubagentConversation key={open.id} bridge={bridge} session={session} sessionTitle={sessionTitle} agent={open} />
          </div>
        )}
      </div>
      {shown ? (
        <ConversationPanel
          label="Subagents"
          pinned={{ label: 'Session' }}
          groups={groups}
          search={{ label: 'Search subagents', none: 'No subagents', noMatch: 'No subagent matches' }}
          openId={open ? open.id : null}
          now={now}
          onOpen={setOpenId}
          top={
            <Button
              hierarchy="ghost"
              size="xs"
              startIcon={<PanelRightClose />}
              className={styles.hide}
              onClick={() => {
                setChosen(false)
                setOpenId(null)
              }}
            >
              Hide subagents
            </Button>
          }
        />
      ) : (
        any && (
          <div className={styles.rail}>
            <Button hierarchy="ghost" size="xs" iconOnly startIcon={<PanelRightOpen />} aria-label="Show subagents" onClick={() => setChosen(true)} />
          </div>
        )
      )}
    </div>
  )
}

interface SubagentConversationProps {
  bridge: OrbitBridge
  session: SessionRef
  sessionTitle: string | undefined
  agent: Subagent
}

/** A subagent's conversation, read only, with a note naming its session and saying it cannot be answered from here. */
function SubagentConversation({ bridge, session, sessionTitle, agent }: SubagentConversationProps) {
  const { id } = agent
  const { type, id: sessionId } = session
  const read = useCallback(
    async (cursor: string | null) => (await bridge.sessions.subagentPage({ type, id: sessionId } as SessionRef, id, cursor)) ?? { messages: [], earlier: null },
    [bridge, type, sessionId, id],
  )
  const working = agent.status === 'working'
  // Read at the working pace until a read sent after it stopped has landed, so its last words show at once rather than
  // at the next slow read.
  const stoppedAt = useRef<string | null>(null)
  if (working) stoppedAt.current = null
  else stoppedAt.current ??= new Date().toISOString()
  const [caughtUp, setCaughtUp] = useState(!working)
  if (working && caughtUp) setCaughtUp(false)
  const onRead = useCallback((sentAt: string) => {
    if (stoppedAt.current !== null && sentAt > stoppedAt.current) setCaughtUp(true)
  }, [])
  return (
    <ReadOnlyConversationView
      bridge={bridge}
      read={read}
      everyMs={caughtUp ? undefined : SUBAGENTS_POLL_MS}
      onRead={onRead}
      title={agent.name}
      meta={agent.workflowRunId ? `Subagent in workflow ${agent.workflowRunId}` : 'Subagent'}
      live={working && <LiveStatus provider="claude" step={agent.step ?? { tool: null, text: null }} />}
      note={
        <Text variant="body-sm" tone="tertiary" as="p" className={styles.note}>
          {sessionTitle ? `A subagent of ${sessionTitle}.` : 'A subagent of this session.'} It can't be answered from here.
        </Text>
      }
    />
  )
}
