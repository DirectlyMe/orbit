import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import type { ProjectListingSource } from '../../src/shared/projectListing'
import { deferred } from '../deferred'

const id = 'chan_fixture_app'
const docs = 'chan_fixture_docs'
const ref = { projectId: id, threadId: 'cmsg_fixture_3' }
const seed = withClaudeProjectsPreview({ settings: { 'ui.selected': 'claude-project:' + id } }, 'ready')
const initial = seed.claudeProjects!
if (initial.state !== 'ready') throw new Error('Expected the ready fixture')
const { projects, threads } = initial
const first = projects[0]!

function setup() {
  const source = {
    projects: vi.fn<ProjectListingSource['projects']>(async () => ({ rows: projects })),
    threads: vi.fn<ProjectListingSource['threads']>(async (key) => ({ rows: threads.filter((t) => t.projectId === key) })),
  }
  const bridge = createFixtureBridge(seed, { projectReads: source })
  return { source, bridge, api: bridge.claudeProjects! }
}

afterEach(() => vi.useRealTimers())

describe('Project listing recovery', () => {
  it('retains cached rows on a broken nonempty page, then accepts a successful empty listing', async () => {
    vi.useFakeTimers()
    const { source, api } = setup()
    source.projects.mockResolvedValueOnce({ rows: [null, {}, { id, name: '' }] })
    expect(await api.refresh()).toMatchObject({ state: 'error', projects, threads })
    expect(source.threads).not.toHaveBeenCalled()
    expect(await api.send(ref, 'x', 'stale')).toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(15_000)
    source.projects.mockResolvedValueOnce({ rows: [] })
    expect(await api.refresh()).toMatchObject({ state: 'ready', projects: [], threads: [] })
    await expect(api.conversation(ref, null)).rejects.toThrow('unavailable')
  })

  it('reports incomplete project and thread pages, removing malformed, misplaced and duplicate rows', async () => {
    const { source, api } = setup()
    source.projects.mockResolvedValueOnce({ rows: [...projects, first, null], truncated: true })
    source.threads.mockResolvedValueOnce({ rows: [threads[0], threads[0], { ...threads[1], projectId: docs }, {}], truncated: true })
    const listing = await api.refresh()
    expect(listing).toMatchObject({
      state: 'ready', warning: expect.stringMatching(/omitted/),
      projects: [{ id, threadWarning: expect.stringMatching(/omitted/) }, { id: docs }],
      threads: [threads[0]],
    })
    expect(source.threads).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed project stale, accepts healthy data and scopes retries to the original project', async () => {
    vi.useFakeTimers()
    const { source, api } = setup()
    source.threads.mockResolvedValueOnce({ rows: [{ ...threads[0], pullRequests: [null] }] })
    const listing = await api.refresh()
    expect(listing).toMatchObject({ state: 'ready', projects: [{ id, threadReadFailed: true }, { id: docs }], threads })
    expect(await api.send(ref, 'stale', 'Hello')).toMatchObject({ ok: false })
    expect(await api.send({ projectId: docs, threadId: null }, 'healthy', 'Hello')).toMatchObject({ ok: true })
    await api.refresh(id)
    expect(source.threads).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15_000)
    source.threads.mockResolvedValueOnce({ rows: [] })
    expect(await api.refresh(id)).toMatchObject({ state: 'ready', projects, threads: [] })
    expect(source.projects).toHaveBeenCalledOnce()
    expect(source.threads.mock.calls).toEqual([[id], [docs], [id]])
  })

  it('evicts inaccessible data on 403, including cached reads, without removing a healthy sibling', async () => {
    const { source, api, bridge } = setup()
    const change = vi.fn()
    const off = bridge.onChange(change)
    source.threads.mockRejectedValueOnce({ statusCode: 403 })
    expect(await api.refresh()).toMatchObject({ state: 'ready', projects: [{ id: docs }], threads: [] })
    await expect(api.conversation(ref, null)).rejects.toThrow('unavailable')
    await expect(api.sessionSettings(ref)).rejects.toThrow('unavailable')
    await expect(api.artifacts(id)).rejects.toThrow('unavailable')
    expect(await api.send({ projectId: docs, threadId: null }, 'healthy', 'Hello')).toMatchObject({ ok: true })
    source.projects.mockRejectedValueOnce({ statusCode: 403 })
    expect(await api.refresh()).toMatchObject({ state: 'error', projects: [], threads: [] })
    expect(change).toHaveBeenCalledWith({ kind: 'claudeProjects', accessEnded: true })
    await expect(api.artifacts(docs)).rejects.toThrow('unavailable')
    off()
  })

  it('evicts a denied project before a slow sibling finishes loading', async () => {
    const { source, api, bridge } = setup()
    const slow = deferred<{ rows: unknown[] }>()
    const changed = deferred()
    const off = bridge.onChange((event) => { if (event.kind === 'claudeProjects') changed.resolve() })
    source.threads.mockRejectedValueOnce({ statusCode: 403 }).mockReturnValueOnce(slow.promise)
    const loading = api.refresh()
    await changed.promise
    expect(await api.status()).toMatchObject({ projects: [{ id: docs }], threads: [] })
    await expect(api.conversation(ref, null)).rejects.toThrow('unavailable')
    slow.resolve({ rows: [] })
    await loading
    off()
  })

  it('keeps both results when independent project retries finish together', async () => {
    vi.useFakeTimers()
    const { source, api } = setup()
    source.threads.mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('unavailable'))
    await api.refresh()
    await vi.advanceTimersByTimeAsync(15_000)
    await Promise.all([api.refresh(id), api.refresh(docs)])
    expect(await api.status()).toMatchObject({ state: 'ready', projects, threads })
    expect(await api.send(ref, 'billing', 'Hello')).toMatchObject({ ok: true })
    expect(await api.send({ projectId: docs, threadId: null }, 'docs', 'Hello')).toMatchObject({ ok: true })
  })

  it('coalesces refreshes, pauses scheduled reads when hidden and respects rate-limit guidance', async () => {
    vi.useFakeTimers()
    const { source, api } = setup()
    source.projects.mockRejectedValueOnce({ statusCode: 429, retryAfterMs: 125_000 })
    await api.watch()
    const blocked = await Promise.all([api.refresh(), api.refresh()])
    expect(blocked[0]).toMatchObject({ state: 'error', retryAt: Date.now() + 125_000 })
    expect(source.projects).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(source.projects).toHaveBeenCalledOnce()
    await api.unwatch()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(source.projects).toHaveBeenCalledOnce()
    await api.watch()
    await api.refresh()
    expect(source.projects).toHaveBeenCalledTimes(2)
    expect(source.threads).toHaveBeenCalledTimes(2)
    await api.unwatch()
  })

  it('never starts thread reads if access ends while discovery is in flight', async () => {
    const { source, api, bridge } = setup()
    const list = deferred<{ rows: unknown[] }>()
    source.projects.mockReturnValueOnce(list.promise)
    const result = api.refresh()
    await Promise.resolve()
    expect(source.projects).toHaveBeenCalledOnce()
    bridge.setClaudeProjects({ state: 'off' })
    list.resolve({ rows: projects })
    expect(await result).toEqual({ state: 'off' })
    expect(source.threads).not.toHaveBeenCalled()
  })

  it('limits a large listing to four concurrent reads and cancels queued requests on removal', async () => {
    const { source, api, bridge } = setup()
    const waiting = deferred<{ rows: unknown[] }>()
    const started = deferred()
    source.projects.mockResolvedValue({ rows: Array.from({ length: 80 }, (_, i) => ({ ...first, id: 'project-' + i })) })
    source.threads.mockImplementation(() => {
      if (source.threads.mock.calls.length === 4) started.resolve()
      return waiting.promise
    })
    const result = api.refresh()
    await started.promise
    const empty = { state: 'ready' as const, projects: [], threads: [] }
    bridge.setClaudeProjects(empty)
    waiting.resolve({ rows: [] })
    expect(await result).toEqual(empty)
    expect(source.threads).toHaveBeenCalledTimes(4)
  })

  it('disables retry until the project cooldown expires and then recovers', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'))
    const bridge = createFixtureBridge(withClaudeProjectsPreview(seed, 'limited'))
    await act(async () => { render(<App bridge={bridge} />) })
    expect(screen.getByText(/Thread reads are rate limited/)).toHaveTextContent('Showing the last known threads')
    expect(screen.getByRole('button', { name: 'Retry in 30s' })).toBeDisabled()
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry threads' })) })
    expect(screen.queryByText(/Thread reads are rate limited/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled()
  })
})
