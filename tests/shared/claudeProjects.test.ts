import { describe, expect, it } from 'vitest'
import { boardFamilies } from '../../src/shared/board'
import { claudeProjectRows, claudeProjectUrl, type ClaudeProject, type ClaudeProjectsStatus, type ClaudeProjectThread } from '../../src/shared/claudeProjects'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const NO_LAYOUT = { groups: [], groupOf: {}, pinned: [] }

const project = (over: Partial<ClaudeProject> = {}): ClaudeProject => ({
  id: 'chan_a',
  name: 'Ship billing',
  topic: 'The billing page',
  archivedAt: null,
  lastActivityAt: ago(30),
  hasUnread: false,
  coordinatorSessionId: 'cse_a',
  ...over,
})

const thread = (id: string, status: ClaudeProjectThread['status'], over: Partial<ClaudeProjectThread> = {}): ClaudeProjectThread => ({
  id,
  projectId: 'chan_a',
  title: `Thread ${id}`,
  status,
  replyCount: 1,
  lastActivityAt: ago(10),
  hasUnread: false,
  working: status === 'working',
  sessionId: `cse_${id}`,
  ...over,
})

const ready = (projects: ClaudeProject[], threads: ClaudeProjectThread[]): ClaudeProjectsStatus => ({ state: 'ready', projects, threads, readAt: NOW })

/** Where each thread's row sits on the board, by thread id, and the coordinator card's column. */
function placed(status: ClaudeProjectsStatus) {
  const [family, ...others] = boardFamilies(claudeProjectRows(status), NO_LAYOUT, NOW)
  expect(others).toEqual([])
  return { card: family!, threads: Object.fromEntries(family!.children.map((c) => [c.row.id.replace('claudeai:', ''), c.placement])) }
}

describe('claudeProjectRows', () => {
  it('has no rows while off or loading', () => {
    expect(claudeProjectRows({ state: 'off' })).toEqual([])
    expect(claudeProjectRows({ state: 'loading' })).toEqual([])
  })

  it('makes each live project one card, named for it, with its threads as side sessions that open on claude.ai', () => {
    const rows = claudeProjectRows(ready([project(), project({ id: 'chan_old', name: 'Old', archivedAt: ago(100) })], [thread('cmsg_1', 'idle')]))
    expect(rows.map((r) => [r.id, r.title, r.parentId, r.remote?.url])).toEqual([
      ['claudeai:chan_a', 'Ship billing', null, 'https://claude.ai/code/project/chan_a'],
      ['claudeai:cmsg_1', 'Thread cmsg_1', 'claudeai:chan_a', 'https://claude.ai/code/project/chan_a?thread=cmsg_1'],
    ])
    expect(rows.every((r) => r.provider === 'claude' && r.folder === null && r.opensIn === null && r.resumeCommand === null)).toBe(true)
  })

  it('places threads by status: needs input and failed in Needs you, working in Working, resolved and archived done', () => {
    const { card, threads } = placed(
      ready(
        [project()],
        [
          thread('ask', 'needs_input'),
          thread('fail', 'failed'),
          thread('work', 'working'),
          thread('idle', 'idle'),
          thread('done', 'resolved'),
          thread('gone', 'archived'),
          thread('odd', 'unknown'),
        ],
      ),
    )
    expect(threads['ask']).toMatchObject({ column: 'needs_you', reason: 'question' })
    expect(threads['fail']).toMatchObject({ column: 'needs_you' })
    expect(threads['work']).toMatchObject({ column: 'working' })
    expect(threads['idle']).toMatchObject({ column: 'recent', done: false })
    expect(threads['done']).toMatchObject({ column: 'previous', done: true })
    expect(threads['gone']).toMatchObject({ column: 'previous', done: true })
    expect(threads['odd']).toMatchObject({ column: 'recent' })
    // The card sits in Needs you, naming the thread with a question (a failure gives no reason; its tag says Failed).
    expect(card.placement).toMatchObject({ column: 'needs_you', reason: 'question' })
    expect(card.waitingOn?.id).toBe('claudeai:ask')
    expect(card.children.find((c) => c.row.id === 'claudeai:fail')!.row).toMatchObject({ needsYou: true, lastTurn: 'failed' })
  })

  it('reads a thread at work by its working flag too, and unread as new output', () => {
    const { threads } = placed(ready([project()], [thread('busy', 'idle', { working: true }), thread('new', 'idle', { hasUnread: true })]))
    expect(threads['busy']).toMatchObject({ column: 'working' })
    expect(threads['new']).toMatchObject({ column: 'recent', unseen: true })
  })

  it("keeps the coordinator on the board while any thread is, by the newest thread's activity", () => {
    const rows = claudeProjectRows(ready([project({ lastActivityAt: null })], [thread('t', 'idle', { lastActivityAt: ago(5) })]))
    expect(rows[0]!.lastActivityAt).toBe(ago(5))
    expect(boardFamilies(rows, NO_LAYOUT, NOW)).toHaveLength(1)
  })

  it("dates a thread claude.ai gives no time by its project's own, not by its siblings'", () => {
    const rows = claudeProjectRows(ready([project({ lastActivityAt: ago(30) })], [thread('undated', 'idle', { lastActivityAt: null }), thread('busy', 'idle', { lastActivityAt: ago(1) })]))
    expect(rows.find((r) => r.id === 'claudeai:undated')!.lastActivityAt).toBe(ago(30))
  })

  it('keeps what was last read when a read failed', () => {
    expect(claudeProjectRows({ state: 'error', error: 'No.', projects: [project()], threads: [] })).toHaveLength(1)
  })

  it('escapes ids in its links', () => {
    expect(claudeProjectUrl('chan a', 'cmsg/1')).toBe('https://claude.ai/code/project/chan%20a?thread=cmsg%2F1')
  })
})
