import { appendFile, cp, mkdtemp, readdir, readFile, rm, utimes, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseClaudeSubagentThread } from '../../../../src/main/outside/thread/claude'
import { readClaudeSubagentPage, readClaudeSubagents } from '../../../../src/main/providers/claude/subagents'
import { pageOf } from '../../../../src/shared/pages'
import type { ThreadItem } from '../../../../src/shared/thread'

const FIXTURE = join(__dirname, '../../../fixtures/claude/subagents')
const SESSION = 'eeeeeeee-0000-4000-8000-000000000001'
/** The running agent's last line is at 10:40; the session's transcript is dated 10:30. */
const NOW = Date.parse('2026-12-17T10:45:00Z')

let dir: string
let transcript: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orbit-subagents-'))
  await cp(FIXTURE, dir, { recursive: true })
  transcript = join(dir, `${SESSION}.jsonl`)
  // The checkout's own file times would make every subagent look recently written: each is dated by its last line.
  for (const name of await readdir(dir, { recursive: true })) {
    if (!name.endsWith('.jsonl')) continue
    const path = join(dir, name)
    const last = (await readFile(path, 'utf8')).trim().split('\n').at(-1)!
    const at = new Date(path === transcript ? '2026-12-17T10:30:00Z' : (JSON.parse(last) as { timestamp: string }).timestamp)
    await utimes(path, at, at)
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

const byId = (list: Awaited<ReturnType<typeof readClaudeSubagents>>) => Object.fromEntries(list.map((s) => [s.id, s]))

describe('readClaudeSubagents', () => {
  it('lists every subagent, running and finished, with a name, a status and its times, the same identities on a second read', async () => {
    const list = await readClaudeSubagents(transcript, NOW)
    const s = byId(list)
    expect(Object.keys(s).sort()).toEqual(['acutoff06', 'afinished01', 'anometa04', 'arunning02', 'astopped03', 'wfrun01/awork05'])
    expect(s['afinished01']).toMatchObject({ name: 'Survey the readers', status: 'finished', startedAt: '2026-12-17T10:01:00.000Z', lastActiveAt: '2026-12-17T10:05:00.000Z', step: null, depth: 1 })
    // Its notification in the session is on a sidechain line, which is not the session's: it is still at work.
    expect(s['arunning02']).toMatchObject({ name: 'Write the panel tests', status: 'working', lastActiveAt: '2026-12-17T10:40:00.000Z' })
    expect(s['arunning02']!.step?.tool).toEqual({ name: 'Read', summary: '/src/panel.tsx' })
    expect(s['astopped03']!.status).toBe('stopped')
    // No metadata: named by its prompt's first line, finished by its notification.
    expect(s['anometa04']).toMatchObject({ name: 'Check the old CLI layout', status: 'finished', startedAt: '2026-12-17T10:14:00.000Z' })
    // Its notification line is cut short, so nothing says it ended: at work while its session was written lately.
    expect(s['acutoff06']!.status).toBe('working')
    expect(s['wfrun01/awork05']).toMatchObject({ name: 'Plan step one', status: 'finished', workflowRunId: 'wfrun01' })
    expect(list.map((a) => a.id)[0]).toBe('arunning02') // newest started first
    expect((await readClaudeSubagents(transcript, NOW)).map((a) => a.id)).toEqual(list.map((a) => a.id))
  })

  it('reads nothing as working once neither it nor its session was written for six hours', async () => {
    const later = NOW + 7 * 3_600_000
    const s = byId(await readClaudeSubagents(transcript, later))
    expect([s['arunning02']!.status, s['acutoff06']!.status]).toEqual(['unfinished', 'unfinished'])
    expect(s['afinished01']!.status).toBe('finished')
  })

  it('follows how the session says its subagents ended since: a resume, a failure, a foreground call completed', async () => {
    const line = (o: object) => `${JSON.stringify({ type: 'user', uuid: `p-${Math.random()}`, timestamp: '2026-12-17T10:44:00.000Z', ...o })}\n`
    await appendFile(transcript, [
      line({ toolUseResult: { status: 'completed', resumedAgentId: 'astopped03' }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_r', content: 'sent' }] } }),
      line({ message: { content: '<task-notification><task-id>anometa04</task-id><status>failed</status></task-notification>' } }),
      line({ toolUseResult: { status: 'completed', agentId: 'acutoff06' }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_p6x', content: 'done' }] } }),
    ].join(''))
    const at = new Date('2026-12-17T10:44:00Z')
    await utimes(transcript, at, at)
    const s = byId(await readClaudeSubagents(transcript, NOW))
    expect([s['astopped03']!.status, s['anometa04']!.status, s['acutoff06']!.status]).toEqual(['working', 'stopped', 'finished'])
  })

  it('returns [] for a session with no subagents, a missing folder, or one it cannot read', async () => {
    const lone = join(dir, 'ffffffff-0000-4000-8000-000000000002.jsonl')
    await writeFile(lone, '')
    expect(await readClaudeSubagents(lone, NOW)).toEqual([])
    await mkdir(join(dir, 'ffffffff-0000-4000-8000-000000000002'))
    await writeFile(join(dir, 'ffffffff-0000-4000-8000-000000000002', 'subagents'), 'not a folder')
    expect(await readClaudeSubagents(lone, NOW)).toEqual([])
  })

  it("follows a subagent that finishes: its metadata's finish is read on the next read", async () => {
    expect(byId(await readClaudeSubagents(transcript, NOW))['arunning02']!.status).toBe('working')
    const meta = join(dir, SESSION, 'subagents', 'agent-arunning02.meta.json')
    await writeFile(meta, JSON.stringify({ description: 'Write the panel tests', finished: true }))
    const later = new Date(Date.now() + 5_000)
    await utimes(meta, later, later)
    expect(byId(await readClaudeSubagents(transcript, NOW))['arunning02']!.status).toBe('finished')
  })
})

describe('readClaudeSubagentPage', () => {
  const text = (items: ThreadItem[]) => items.map((i) => (i.kind === 'user' || i.kind === 'assistant' ? `${i.kind}: ${i.text}` : i.kind))

  it('reads a conversation as thread items from the prompt it was given on, skipping a line cut short', async () => {
    const page = await readClaudeSubagentPage(transcript, 'arunning02', null)
    expect(page?.earlier).toBeNull()
    expect(text(page!.messages)).toEqual(['user: Write the panel tests.', 'tools'])
  })

  it("reads a workflow agent's, and one whose transcript opens on context lines, and none for an id that is not one", async () => {
    expect(text((await readClaudeSubagentPage(transcript, 'wfrun01/awork05', null))!.messages)).toEqual(['user: Plan step one of the workflow.', 'assistant: Planned.'])
    expect(text((await readClaudeSubagentPage(transcript, 'anometa04', null))!.messages)[0]).toBe('user: Check the old CLI layout\nwith more detail on a second line.')
    expect(await readClaudeSubagentPage(transcript, '../escape', null)).toBeNull()
    expect(await readClaudeSubagentPage(transcript, 'nosuch', null)).toBeNull()
  })

  it('shows what a running subagent writes next on the next read', async () => {
    const path = join(dir, SESSION, 'subagents', 'agent-arunning02.jsonl')
    await readClaudeSubagentPage(transcript, 'arunning02', null)
    const line = { isSidechain: true, type: 'assistant', uuid: 'arunning02-new', timestamp: '2026-12-17T10:44:00.000Z', message: { id: 'msg_new', content: [{ type: 'text', text: 'Tests written.' }] } }
    await appendFile(path, `${JSON.stringify(line)}\n`)
    const page = await readClaudeSubagentPage(transcript, 'arunning02', null)
    expect(text(page!.messages).at(-1)).toBe('assistant: Tests written.')
  })

  it("takes a meta user line for the prompt only at the record's start: a later piece of a long record shows none", () => {
    const meta = (offset: number) => ({ offset, text: JSON.stringify({ isSidechain: true, type: 'user', isMeta: true, uuid: `m${offset}`, timestamp: '2026-12-17T10:00:00.000Z', message: { content: 'Skill instructions' } }) })
    expect(text(parseClaudeSubagentThread([meta(0)]).items)).toEqual(['user: Skill instructions'])
    expect(parseClaudeSubagentThread([meta(9_000_000)]).items).toEqual([])
  })
})

describe('pageOf', () => {
  const items = Array.from({ length: 5 }, (_, i): ThreadItem => ({ kind: 'assistant', id: `i${i}`, text: `${i}`, at: null }))
  it('pages from the newest back, reaching the first item', () => {
    const newest = pageOf(items, null, 2)
    expect(newest).toEqual({ messages: items.slice(3), earlier: 'i3' })
    const before = pageOf(items, newest.earlier, 2)
    expect(before).toEqual({ messages: items.slice(1, 3), earlier: 'i1' })
    expect(pageOf(items, before.earlier, 2)).toEqual({ messages: items.slice(0, 1), earlier: null })
    expect(pageOf(items, 'gone', 2)).toEqual({ messages: [], earlier: null })
  })
})
