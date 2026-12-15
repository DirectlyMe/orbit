import type { DatabaseSync } from 'node:sqlite'
import { msFromIso } from '../shared/dates'
import { capacityKey, capacityMs, capacityToDateMs, parseCapacity, weekHours, weekStart, type WeekHours } from '../shared/schedule'
import { OUTSIDE_STALE_AFTER_MS } from '../shared/status'
import type { Provider } from '../shared/types'
import { inBatches, watchedLastTurn } from './outside/observe'
import type { ProviderHistory } from './providers/types'
import {
  execution,
  markTurnsRead,
  pruneAgentTurns,
  sessionsToScan,
  upsertBackground,
  upsertOutsideTurns,
  type BackgroundBlock,
  type OutsideTurn,
  type SessionToScan,
} from './store/agentTurns'
import { stmt, transaction } from './store/db'
import { getSetting } from './store/settings'

/**
 * The normal ledger horizon covers a full week plus a day for daylight-saving shifts. A late rollover temporarily
 * extends the scan through the closing week, then restores normal retention once its ratio is saved.
 */
export const HOURS_HORIZON_MS = 8 * 24 * 60 * 60_000

/** How long a get() answers with the last result, while capacity and the week's start are unchanged. */
export const HOURS_REUSE_MS = 30_000

/**
 * What the hours scan reads of a session's record: its turns, oldest first, whether another process runs its last, and
 * the background work it ran beside them.
 */
export type TurnsRecord = Pick<ProviderHistory, 'turns' | 'openElsewhere' | 'background'> & {
  /** Its background work could not all be read (a Codex sub-agent listing failed): what was read is stored, unmarked. */
  readAgain?: true
  /** Stable coverage gap. Recheck only when activity advances. */
  partial?: boolean
}

/**
 * Reads a provider's record of an outside session, with what it knows of its work since `since` (epoch ms, the scan's
 * horizon); null when no record is found for it.
 */
export type ReadTurns = (provider: Provider, nativeRef: string, since: number) => Promise<TurnsRecord | null>

/** An unfinished turn can only use its own last observation. A later session write may belong to a child. */
function ledgerTurns(record: TurnsRecord, activity: number): OutsideTurn[] {
  const running = watchedLastTurn(record) === 'in_progress'
  const out: OutsideTurn[] = []
  for (const [i, t] of record.turns.entries()) {
    const startedAt = msFromIso(t.startedAt)
    if (startedAt === null) continue
    const last = i === record.turns.length - 1
    const recorded = msFromIso(t.endedAt)
    const seen = msFromIso(t.abandonedAt ?? t.lastAt)
    const open = last && running && recorded === null
    const interrupted = t.status === 'interrupted' || t.status === 'failed'
    const abandoned = interrupted && recorded !== null && recorded - (seen ?? startedAt) >= OUTSIDE_STALE_AFTER_MS
    const endedAt = open ? null : recorded ?? seen ?? startedAt
    const timing = {
      ...(t.pauses?.length ? { pauses: t.pauses } : {}),
      ...(open ? { last: seen ?? activity } : {}),
      ...(abandoned ? { cutoff: seen ?? startedAt } : {}),
      ...(!open && (recorded === null || abandoned) ? { partial: true } : {}),
    }
    out.push({ startedAt, endedAt, turnKey: t.turnId, timing: Object.keys(timing).length ? timing : undefined })
  }
  return out
}

/** No grace period or activity borrowed from the parent. Keep each worker separate until the final union. */
function backgroundBlocks(record: TurnsRecord): BackgroundBlock[] {
  const blocks: BackgroundBlock[] = []
  for (const span of record.background ?? []) {
    const startedAt = msFromIso(span.startedAt)
    const endedAt = msFromIso(span.endedAt ?? span.lastAt)
    if (startedAt === null || endedAt === null || endedAt <= startedAt) continue
    blocks.push({ key: span.id, startedAt, endedAt, timing: { worker: span.worker, pauses: span.pauses } })
  }
  return blocks
}

/** Keep unreadable sessions due. A failure can affect either side of a rollover. */
export async function scanOutsideTurns(deps: {
  db: DatabaseSync
  readHistory: ReadTurns
  now?: number
  horizon?: number
  closing?: { start: number; end: number }
  log?: (message: string) => void
  onGap?: (activity: number) => void
}): Promise<boolean> {
  const { db, readHistory } = deps
  const now = deps.now ?? Date.now()
  const horizon = deps.horizon ?? now - HOURS_HORIZON_MS
  const log = deps.log ?? console.warn
  let closingComplete = true
  const read: { session: SessionToScan; turns: OutsideTurn[]; blocks: BackgroundBlock[]; readAgain: boolean; partial: boolean }[] = []
  await inBatches(sessionsToScan(db, horizon), () => false, async (session) => {
    let incomplete = true
    try {
      const record = await readHistory(session.provider, session.nativeRef, horizon)
      if (record) {
        const turns = ledgerTurns(record, session.activity)
        incomplete = !!record.readAgain
        const partial = !!record.partial || turns.length !== record.turns.length ||
          (record.background ?? []).some((b) => !b.startedAt || (!b.endedAt && !b.lastAt))
        read.push({ session, turns, blocks: backgroundBlocks(record), readAgain: incomplete, partial })
      }
    } catch {
      log(`[orbit] agent hours: could not read a ${session.provider} record`)
    }
    if (incomplete) {
      deps.onGap?.(session.mark)
      if (deps.closing) {
        const row = stmt(db, 'SELECT session_started_at FROM external_sessions WHERE provider = ? AND native_ref = ?')
          .get(session.provider, session.nativeRef)
        if (!row?.session_started_at || Number(row.session_started_at) < deps.closing.end) closingComplete = false
      }
    }
  })
  transaction(db, () => {
    for (const { session: s, turns, blocks, readAgain, partial } of read) {
      upsertOutsideTurns(db, s.provider, s.nativeRef, turns)
      upsertBackground(db, s.provider, s.nativeRef, blocks)
      if (!readAgain) markTurnsRead(db, s.provider, s.nativeRef, s.mark, partial)
    }
    pruneAgentTurns(db, horizon)
  })
  return closingComplete
}

// Never compare the old schedule/reset snapshots with active execution.
const VERSION = 2

interface SavedWeek {
  start: number
  /** Full week, even if Orbit last ran early in the week. */
  capacity: number
  previousRatio: number | null
}

export function createHours(deps: {
  db: DatabaseSync
  discoverOutsideSessions?(): Promise<boolean>
  readHistory: ReadTurns
  now?: () => number
  log?: (message: string) => void
}): { get(): Promise<WeekHours> } {
  const { db } = deps
  const clock = deps.now ?? Date.now
  const log = deps.log ?? console.warn
  let saved = db.prepare(`SELECT week_start AS start, capacity_ms AS capacity, previous_ratio AS previousRatio
    FROM weekly_hours WHERE version=?`).get(VERSION) as SavedWeek | undefined
  let pending: Promise<WeekHours> | null = null
  let last: { at: number; capacity: number; hours: WeekHours } | null = null

  async function read(now: number, start: number, capacity: number, throughToday: number): Promise<WeekHours> {
    const closing = saved?.start === weekStart(start - 1) ? saved : null
    const horizon = now - HOURS_HORIZON_MS
    let previousRatio = saved?.start === start ? saved.previousRatio : null
    let partial = false
    try {
      const discovered = !closing || (await deps.discoverOutsideSessions?.()) !== false
      const complete = await scanOutsideTurns({
        db, readHistory: deps.readHistory, now, horizon: Math.min(horizon, closing?.start ?? horizon), log,
        closing: closing ? { start: closing.start, end: start } : undefined,
        onGap: (at) => { if (at >= start) partial = true },
      })
      if (closing && discovered && complete && closing.capacity > 0) {
        const prior = execution(db, closing.start, start, now)
        if (!prior.partial) previousRatio = prior.agentMs / closing.capacity
      }
      if (discovered && complete && (saved?.start !== start || saved.capacity !== capacity)) {
        transaction(db, () => {
          stmt(db, `INSERT OR REPLACE INTO weekly_hours (id,week_start,schedule,version,capacity_ms,previous_ratio)
            VALUES (1,?,'{}',?,?,?)`).run(start, VERSION, capacity, previousRatio)
          if (closing && closing.start < horizon) pruneAgentTurns(db, horizon)
        })
        saved = { start, capacity, previousRatio }
      }
      if (!discovered) partial = true
    } catch {
      partial = true
      log('[orbit] agent hours: incomplete weekly refresh')
    }
    const current = execution(db, start, now, now)
    const hours = weekHours(current.agentMs, throughToday, start, previousRatio)
    if (partial || current.partial) {
      hours.partial = true
      hours.previousRatio = null
    }
    last = { at: now, capacity, hours }
    return hours
  }

  return {
    async get() {
      const now = clock()
      const start = weekStart(now)
      const capacity = capacityMs(parseCapacity(getSetting(db, capacityKey(start))))
      const throughToday = capacityToDateMs(capacity, now)
      while (pending) await pending
      if (last && now >= last.at && now - last.at < HOURS_REUSE_MS &&
          start === last.hours.weekStart && capacity === last.capacity && throughToday === last.hours.humanMs) return last.hours
      pending = read(now, start, capacity, throughToday).finally(() => (pending = null))
      return pending
    },
  }
}
