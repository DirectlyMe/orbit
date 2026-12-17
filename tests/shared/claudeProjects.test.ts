import { describe, expect, it } from 'vitest'
import { boardFamilies, oneRowPerCard } from '../../src/shared/board'
import type { OutsideRow } from '../../src/shared/types'
import { claudeProjectRows, claudeProjectThreadGroups, claudeProjectUrl, conversationItems, mergeMessages, type ClaudeProject, type ClaudeProjectMessage, type ClaudeProjectsStatus, type ClaudeProjectThread } from '../../src/shared/claudeProjects'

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
  latestLine: null,
  pullRequests: [],
  ...over,
})

const ready = (projects: ClaudeProject[], threads: ClaudeProjectThread[]): ClaudeProjectsStatus => ({ state: 'ready', projects, threads })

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
    expect(rows.map((r) => [r.id, r.title, r.parentId, r.remote && claudeProjectUrl(r.remote.conversation)])).toEqual([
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
    expect(claudeProjectUrl({ projectId: 'chan a', threadId: 'cmsg/1' })).toBe('https://claude.ai/code/project/chan%20a?thread=cmsg%2F1')
  })
})

const msg = (id: string, at: string | null, over: Partial<ClaudeProjectMessage> = {}): ClaudeProjectMessage => ({ id, from: 'claude', text: `Text ${id}`, at, links: [], files: [], ...over })

describe('a Claude Project conversation', () => {
  it("shows a person's words as theirs and Claude's with its links after them", () => {
    expect(
      conversationItems([
        msg('a', ago(3), { from: 'person', files: ['notes.pdf'] }),
        msg('b', ago(2), { text: 'Done.', links: [{ title: 'PR [3]', url: 'https://github.com/x/y/pull/3' }] }),
      ]),
    ).toEqual([
      { kind: 'user', id: 'a', text: 'Text a', at: ago(3), files: ['notes.pdf'] },
      { kind: 'assistant', id: 'b', text: 'Done.\n\n- [PR \\[3\\]](<https://github.com/x/y/pull/3>)', at: ago(2) },
    ])
  })

  it('merges reads oldest first, each message once, the newer copy winning', () => {
    const merged = mergeMessages([msg('a', ago(5)), msg('b', ago(4))], [msg('c', ago(1)), msg('b', ago(4), { text: 'edited' }), msg('x', null)])
    expect(merged.map((m) => [m.id, m.text])).toEqual([
      ['a', 'Text a'],
      ['b', 'edited'],
      ['c', 'Text c'],
      ['x', 'Text x'],
    ])
  })

  it('gives back what it had when a read found nothing new, keeping unchanged messages as they were', () => {
    const shown = [msg('a', ago(5)), msg('b', ago(4))]
    expect(mergeMessages(shown, [msg('b', ago(4))])).toBe(shown)
    const grown = mergeMessages(shown, [msg('b', ago(4)), msg('c', ago(1))])
    expect(grown.map((m) => m.id)).toEqual(['a', 'b', 'c'])
    expect(grown[1]).toBe(shown[1])
  })

  it('names the conversation on each row: the project chat for its card, the thread for each side session', () => {
    const rows = claudeProjectRows(ready([project()], [thread('cmsg_1', 'idle')]))
    expect(rows.map((r) => r.remote?.conversation)).toEqual([
      { projectId: 'chan_a', threadId: null },
      { projectId: 'chan_a', threadId: 'cmsg_1' },
    ])
  })

  it('folds the local session that runs a thread into that thread: one row, its side sessions moved to the thread', () => {
    const rows = claudeProjectRows(ready([project()], [thread('cmsg_1', 'idle', { localRef: 'ref-1' }), thread('cmsg_2', 'idle')]))
    expect(rows.map((r) => r.remote?.local)).toEqual([undefined, 'claude:ref-1', undefined])
    const local = (id: string, cardKey: string, parentId: string | null, kind: OutsideRow['kind'] = 'outside') => ({ ...rows[0]!, remote: undefined, id, cardKey, parentId, kind })
    const all = [local('o1', 'claude:ref-1', null), local('o2', 'claude:side', 'o1'), local('o3', 'claude:other', null), ...rows]
    expect(oneRowPerCard(all).map((r) => [r.id, r.parentId])).toEqual([
      ['o2', 'claudeai:cmsg_1'],
      ['o3', null],
      ['claudeai:chan_a', null],
      ['claudeai:cmsg_1', 'claudeai:chan_a'],
      ['claudeai:cmsg_2', 'claudeai:chan_a'],
    ])
    // A run Orbit drives of it keeps its own row, with its controls, in the thread's place.
    const driven = oneRowPerCard([local('r1', 'claude:ref-1', null, 'run'), ...rows]).map((r) => r.id)
    expect(driven).toEqual(['r1', 'claudeai:chan_a', 'claudeai:cmsg_2'])
  })
})

describe("a Claude Project's side panel groups", () => {
  const threads = [
    thread('t1', 'idle'),
    thread('t2', 'failed', { title: 'Migrate the tax table' }),
    thread('t3', 'working'),
    thread('t4', 'resolved'),
    thread('t5', 'needs_input', { title: 'Pick the TAX layout' }),
    thread('t6', 'archived'),
    thread('t7', 'unknown'),
    thread('t8', 'idle', { working: true }),
    thread('x1', 'working', { projectId: 'chan_b' }),
  ]
  const shape = (groups: ReturnType<typeof claudeProjectThreadGroups>) => groups.map((g) => [g.label, g.look, g.folded, g.threads.map((t) => t.id)])

  it("groups one project's threads in claude.ai's order, failed with needs input, resolved and archived folded", () => {
    expect(shape(claudeProjectThreadGroups(threads, 'chan_a'))).toEqual([
      ['Needs you', 'needs_you', false, ['t2', 't5']],
      ['Working', 'working', false, ['t3', 't8']],
      ['Idle', 'ready', false, ['t1', 't7']],
      ['Resolved', 'done', true, ['t4']],
      ['Archived', 'done', true, ['t6']],
    ])
  })

  it('keeps only titles that hold the search, ignoring case and spaces around it, and drops empty groups', () => {
    expect(shape(claudeProjectThreadGroups(threads, 'chan_a', '  tax '))).toEqual([['Needs you', 'needs_you', false, ['t2', 't5']]])
    expect(claudeProjectThreadGroups(threads, 'chan_a', 'nothing')).toEqual([])
  })
})
