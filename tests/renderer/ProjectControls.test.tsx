import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createFixtureBridge, sampleSeed, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import { ProjectView, projectSelection } from '../../src/renderer/thread/ProjectView'
import type { ClaudeProjectsStatus, ClaudeProjectSessionChangeResult } from '../../src/shared/claudeProjects'
import { deferred } from '../deferred'

const REF = { projectId: 'chan_fixture_app', threadId: 'cmsg_fixture_1' }
const READY_SETTINGS = { model: 'claude-sonnet-5-5', effort: 'medium', answeredBy: 'claude-opus-5-5' }
type Ready = Extract<ClaudeProjectsStatus, { state: 'ready' }>
const rebound = (status: Ready): Ready => ({
  ...status,
  threads: status.threads.map((t) => t.id === REF.threadId ? { ...t, sessionId: 'cse_replacement' } : t),
})
const archivedThread = (status: Ready): Ready => ({
  ...status,
  threads: status.threads.map((t) => t.id === REF.threadId ? { ...t, status: 'archived' } : t),
})
const archivedProject = (status: Ready): Ready => ({
  ...status,
  projects: status.projects.map((p) => p.id === REF.projectId ? { ...p, archivedAt: '2026-12-22T00:00:00Z' } : p),
})

async function setup() {
  const seed = withClaudeProjectsPreview(sampleSeed(), 'ready')
  const fixture = createFixtureBridge(seed)
  const bridge = { ...fixture, claudeProjects: fixture.claudeProjects! }
  const ready = await bridge.claudeProjects.status()
  if (ready.state !== 'ready') throw new Error('Expected a ready Projects fixture')
  const readBack = bridge.claudeProjects.status
  const status = vi.spyOn(bridge.claudeProjects, 'status')
  const retry = vi.fn(async () => {})
  const drafts = new Map()
  const view = (status: ClaudeProjectsStatus, generation = 0) => {
    const projects = { status, generation, rows: [], retry, readBack, drafts, markSeen: vi.fn() }
    return <ProjectView bridge={bridge} projects={projects} selection={projectSelection(projects, REF)}
      conversation={REF} localRows={[]} now={0} open={vi.fn()} openLocal={vi.fn()} openExternal={vi.fn()} />
  }
  const { rerender } = render(view(ready))
  return { api: bridge.claudeProjects, status, ready, show: (status: ClaudeProjectsStatus, generation = 0) => rerender(view(status, generation)) }
}

async function pick(menu: RegExp, option: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: menu }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: option }))
}

describe('Project controls', () => {
  it.each([
    ['the thread gets a new session', rebound],
    ['the thread is archived', archivedThread],
    ['the project is archived', archivedProject],
    ['access is disabled', (): ClaudeProjectsStatus => ({ state: 'off' })],
  ] as const)('drops queued settings picks when %s before dispatch', async (_label, transition) => {
    const { api, ready, show } = await setup()
    const first = deferred<ClaudeProjectSessionChangeResult>()
    const change = vi.spyOn(api, 'changeSession').mockReturnValueOnce(first.promise)
    await pick(/^Model:/, /^Sonnet 5\.5/)
    await pick(/^Effort:/, /^High/)
    expect(change.mock.calls).toEqual([[REF, { model: 'claude-sonnet-5-5' }]])

    show(transition(ready))
    await act(async () => first.resolve({ ok: true, settings: READY_SETTINGS }))
    expect(change).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Model: Sonnet 5.5' })).toBeNull()
  })

  it.each([
    ['a new session', rebound],
    ['a newly archived project', archivedProject],
    ['disabled access', (): ClaudeProjectsStatus => ({ state: 'off' })],
  ] as const)('checks for %s before dispatch even while the old listing still renders', async (_label, transition) => {
    const { api, status, ready } = await setup()
    const first = deferred<ClaudeProjectSessionChangeResult>()
    const checking = deferred<ClaudeProjectsStatus>()
    const change = vi.spyOn(api, 'changeSession').mockReturnValueOnce(first.promise)
    await pick(/^Model:/, /^Sonnet 5\.5/)
    status.mockReturnValueOnce(checking.promise)
    await pick(/^Effort:/, /^High/)
    await pick(/^Effort:/, /^Max/)
    await act(async () => first.resolve({ ok: true, settings: READY_SETTINGS }))
    expect(status).toHaveBeenCalledTimes(2)
    expect(change).toHaveBeenCalledTimes(1)
    await act(async () => checking.resolve(transition(ready)))
    expect(await screen.findByRole('alert')).toHaveTextContent('The settings change was skipped')
    expect(change).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledTimes(2)
  })

  it('shows the readback settings when a pick is unconfirmed', async () => {
    const { api } = await setup()
    const change = vi.spyOn(api, 'changeSession').mockResolvedValue({ ok: true, settings: null })
    await pick(/^Effort:/, /^High/)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the settings change.')
    expect(screen.getByRole('button', { name: 'Effort: Medium' })).toBeInTheDocument()
    expect(change).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a new session', rebound],
    ['thread archival', archivedThread],
    ['project archival', archivedProject],
    ['an access reset', (status: Ready) => status],
  ] as const)('discards Undo after %s even if the old listing returns', async (label, transition) => {
    const { api, ready, show } = await setup()
    const resolve = vi.spyOn(api, 'resolve')
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve' }))
    await screen.findByRole('button', { name: 'Undo' })
    const generation = label === 'an access reset' ? 1 : 0
    show(transition(ready), generation)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    show(ready, generation)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(resolve.mock.calls).toEqual([[REF, true]])
  })

  it('rejects Undo when validation finds a different session before the listing rerenders', async () => {
    const { api, status, ready } = await setup()
    const resolve = vi.spyOn(api, 'resolve')
    status.mockResolvedValueOnce(rebound(ready))
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Undo was skipped')
    expect(resolve.mock.calls).toEqual([[REF, true]])
  })

  it('drops a pending Undo if access ends before its validation returns', async () => {
    const { api, status, ready, show } = await setup()
    const resolve = vi.spyOn(api, 'resolve')
    const checking = deferred<ClaudeProjectsStatus>()
    status.mockReturnValueOnce(checking.promise)
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(status).toHaveBeenCalledTimes(1)
    show({ state: 'off' }, 1)
    show(ready, 1)
    await act(async () => checking.resolve(ready))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(resolve.mock.calls).toEqual([[REF, true]])
  })
})
