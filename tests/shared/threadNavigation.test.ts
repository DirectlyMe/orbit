import { describe, expect, it } from 'vitest'
import { boardFamilies, childPinKey, EMPTY_LAYOUT, groupCardKey } from '../../src/shared/board'
import { PREVIOUS_MS, RECENT_MS } from '../../src/shared/outside'
import { threadNeighbors } from '../../src/shared/threadNavigation'
import type { OutsideRow } from '../../src/shared/types'
import { fakeJobs } from '../fakeJobs'
import { outsideRow } from '../renderer/helpers'

const now = Date.parse('2026-12-18T12:00:00Z')
const at = (age: number) => new Date(now - age).toISOString()
const key = (id: string) => `claude:${id}`
const row = (id: string, age: number, fields: Partial<OutsideRow> = {}) => outsideRow({
  id, lastActivityAt: at(age), seenAt: at(0), ...fields,
})

describe('thread navigation order', () => {
  it('leads with every waiting session, then picks one useful session from each remaining family', () => {
    const rows = [
      row('parent', 100, { needsYou: true, waitingReason: 'text' }),
      row('start-child', 200, { parentId: 'parent' }),
      row('approval-child', 300, { parentId: 'parent', needsYou: true, waitingReason: 'approval' }),
      row('second-child', 400, { parentId: 'approval-child', needsYou: true, waitingReason: 'question' }),
      row('idle', 50),
      row('finished', 2_000, { seenAt: null }),
      row('working', 1_000, { lastTurn: 'in_progress', processRunning: true }),
      row('background-parent', 1),
      ...Array.from({ length: 39 }, (_, i) => row(`background-${i}`, 2 + i, { parentId: 'background-parent', jobs: fakeJobs(1) })),
    ]
    const families = boardFamilies(rows, EMPTY_LAYOUT, now)
    expect(families.find((family) => family.row.id === 'background-parent')?.children).toHaveLength(39)
    const order = ['start-child', 'approval-child', 'parent', 'second-child', 'finished', 'working', 'background-0', 'idle']
    for (const [i, id] of order.entries()) {
      const neighbors = threadNeighbors(families, EMPTY_LAYOUT, now, key(id), key(order[0]))
      expect(neighbors.next?.id).toBe(order[(i + 1) % order.length])
      expect(neighbors.previous?.id).toBe(order[(i + order.length - 1) % order.length])
    }
    // A regular non-waiting representative also heads to Needs you on entry.
    expect(threadNeighbors(families, EMPTY_LAYOUT, now, key('working')).next?.id).toBe('approval-child')
  })

  it('reuses the pinned group and its waiting destination, dedupes filed sessions, and omits Previous work', () => {
    const layout = {
      groups: [{ id: 'ops', label: 'Operations' }],
      groupOf: { [key('member')]: 'ops', [key('waiting')]: 'ops' },
      pinned: [groupCardKey('ops'), childPinKey(key('old-child'))],
    }
    const families = boardFamilies([
      row('start', 10),
      row('previous', RECENT_MS + 1, { seenAt: null }),
      row('history-only', PREVIOUS_MS + 1),
      row('member', PREVIOUS_MS + 2),
      row('old-child', PREVIOUS_MS + 3, { parentId: 'history-only' }),
      row('waiting', 4, { needsYou: true, waitingReason: 'text' }),
      row('other-waiting', 1, { needsYou: true, waitingReason: 'approval' }),
      row('filed', 3, { cardKey: key('waiting'), kind: 'run' }),
      row('group-child', 2, { parentId: 'waiting', needsYou: true, waitingReason: 'approval' }),
    ], layout, now)
    const order = ['group-child', 'other-waiting', 'member', 'old-child', 'start']
    // A history-only session can enter the queue but never becomes an arrow destination.
    expect(threadNeighbors(families, layout, now, key('history-only')).next?.id).toBe(order[0])
    for (const [i, id] of order.entries()) {
      expect(threadNeighbors(families, layout, now, key(id), key('start')).next?.id).toBe(order[(i + 1) % order.length])
    }
  })

  it('holds the rank of output opened by an arrow, while admitting newly waiting sessions and dropping done ones', () => {
    const start = row('start', 200)
    const finished = row('finished', 300, { seenAt: null })
    const active = row('active', 100, { lastTurn: 'in_progress', processRunning: true })
    const before = boardFamilies([start, finished, active], EMPTY_LAYOUT, now)
    expect(threadNeighbors(before, EMPTY_LAYOUT, now, start.cardKey).next?.id).toBe('finished')

    const seen = { ...finished, seenAt: at(0) }
    const opened = new Map([[finished.cardKey, finished.lastActivityAt]])
    const after = boardFamilies([start, seen, active, row('just-waiting', 50, { needsYou: true })], EMPTY_LAYOUT, now)
    const atFinished = threadNeighbors(after, EMPTY_LAYOUT, now, finished.cardKey, start.cardKey, opened)
    expect(atFinished.next?.id).toBe('active')
    expect(atFinished.previous?.id).toBe('just-waiting')
    expect(threadNeighbors(after, EMPTY_LAYOUT, now, start.cardKey).next?.id).toBe('just-waiting')

    const done = boardFamilies([start, { ...seen, markedDoneAt: at(0) }], EMPTY_LAYOUT, now)
    expect(threadNeighbors(done, EMPTY_LAYOUT, now, start.cardKey)).toEqual({ waiting: [], previous: undefined, next: undefined })
  })
})
