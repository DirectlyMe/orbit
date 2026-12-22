import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import type { FixtureProjectAccess } from '../../src/renderer/fixtures/projectAccess.fixture'
import type { ClaudeProjectResolveResult } from '../../src/shared/claudeProjects'
import type { ProjectListingSource } from '../../src/shared/projectListing'
import { deferred } from '../deferred'

const ref = { projectId: 'chan_fixture_app', threadId: 'cmsg_fixture_4' }
const seed = withClaudeProjectsPreview({ settings: { 'ui.selected': 'claude-project:chan_fixture_app:cmsg_fixture_4' } }, 'ready')
const initial = seed.claudeProjects!
if (initial.state !== 'ready') throw new Error('Expected the ready fixture')
const { projects, threads } = initial

function setup(projectReads?: ProjectListingSource) {
  const current = vi.fn<FixtureProjectAccess['current']>(() => ({ accountId: 'one', organizationId: 'A' }))
  const check = vi.fn<FixtureProjectAccess['check']>().mockResolvedValue('ready')
  const renew = vi.fn<FixtureProjectAccess['renew']>().mockResolvedValue(true)
  const bridge = createFixtureBridge(seed, { projectReads, projectAccess: { current, check, renew } })
  return { current, check, renew, bridge, api: bridge.claudeProjects! }
}

it('renews once before dispatch for the same account and organization', async () => {
  const { api, renew, check } = setup()
  check.mockResolvedValueOnce(401)
  expect(await api.send(ref, 'id', 'Just once')).toMatchObject({ ok: true, deduplicated: false })
  expect(renew).toHaveBeenCalledOnce()
  const page = await api.conversation(ref, null)
  expect(page.messages.filter((m) => m.text === 'Just once')).toHaveLength(1)
})

it.each([{ accountId: 'one', organizationId: 'B' }, { accountId: 'two', organizationId: 'A' }, null])(
  'ends access instead of dispatching after renewal switches to %j', async (identity) => {
    const { api, bridge, current, renew, check } = setup()
    check.mockResolvedValueOnce(401)
    renew.mockImplementationOnce(async () => { current.mockReturnValue(identity); return true })
    const change = vi.fn()
    bridge.onChange(change)
    expect(await api.send(ref, 'id', 'Never delivered')).toMatchObject({ ok: false })
    expect(renew).toHaveBeenCalledOnce()
    expect(change.mock.calls).toEqual([[{ kind: 'claudeProjects', accessEnded: true }]])
    expect(await api.status()).toEqual({ state: 'off' })
    await expect(api.conversation(ref, null)).rejects.toThrow('The Projects preview is off.')
  },
)

it('clears cached messages and settings on sign-out even if the access check would still pass', async () => {
  const { api, bridge, check, current } = setup()
  const before = await api.sessionSettings(ref)
  await api.send(ref, 'cached', 'Old reply')
  await api.changeSession(ref, { effort: 'high' })
  current.mockReturnValue(null)
  expect(await api.resolve(ref, true)).toMatchObject({ ok: false })
  expect(check).toHaveBeenCalledTimes(2)
  current.mockReturnValue({ accountId: 'two', organizationId: 'A' })
  expect(await api.status()).toEqual({ state: 'off' })
  bridge.setClaudeProjects(initial)
  expect(await api.sessionSettings(ref)).toEqual(before)
  expect((await api.conversation(ref, null)).messages.map((m) => m.text)).not.toContain('Old reply')
})

it('invalidates the listing when renewal is refused', async () => {
  const { api, check, renew } = setup()
  check.mockResolvedValueOnce(401)
  renew.mockResolvedValueOnce(false)
  expect(await api.changeSession(ref, { effort: 'high' })).toMatchObject({ ok: false })
  expect(await api.status()).toEqual({ state: 'off' })
})

it('starts no thread requests if the identity changes during discovery', async () => {
  const read = vi.fn(async () => ({ rows: threads }))
  const discovery = deferred<{ rows: typeof projects }>()
  const started = deferred()
  const { api, current } = setup({ projects: () => { started.resolve(); return discovery.promise }, threads: read })
  const refresh = api.refresh()
  await started.promise
  current.mockReturnValue(null)
  discovery.resolve({ rows: projects })
  expect(await refresh).toEqual({ state: 'off' })
  expect(read).not.toHaveBeenCalled()
})

it('aborts the waiting send and ignores its completion even after enabling again', async () => {
  const { api, bridge, check } = setup()
  const waiting = deferred<'ready'>()
  check.mockReturnValueOnce(waiting.promise)
  const sent = api.send(ref, 'id', 'Not sent')
  const signal = check.mock.calls[0]![0]
  bridge.setClaudeProjects({ state: 'off' })
  expect(signal.aborted).toBe(true)
  expect(await api.send(ref, 'disabled', 'No')).toMatchObject({ ok: false })
  expect(check).toHaveBeenCalledOnce()
  bridge.setClaudeProjects(initial)
  waiting.resolve('ready')
  expect(await sent).toMatchObject({ ok: false })
  expect((await api.conversation(ref, null)).messages.map((m) => m.text)).not.toContain('Not sent')
})

it('does not apply a pending write to a replacement thread session', async () => {
  const { api, bridge, check } = setup()
  const waiting = deferred<'ready'>()
  check.mockReturnValueOnce(waiting.promise)
  const change = api.resolve(ref, true)
  bridge.setClaudeProjects({ state: 'ready', projects, threads: threads.map(t => ({ ...t, sessionId: 'replacement' })) })
  waiting.resolve('ready')
  expect(await change).toMatchObject({ ok: false })
})

it('drops optimistic resolution and Undo across a rapid disable and fresh listing', async () => {
  const { api, bridge } = setup()
  const pending = deferred<ClaudeProjectResolveResult>()
  const resolve = vi.spyOn(api, 'resolve').mockReturnValueOnce(pending.promise)
  render(<App bridge={bridge} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Resolve' }))
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce())
  act(() => {
    bridge.setClaudeProjects({ state: 'off' })
    bridge.setClaudeProjects(initial)
  })
  await screen.findByRole('button', { name: 'Resolve' })
  await act(async () => pending.resolve({ ok: true, notice: { text: 'Thread resolved', undoLabel: 'Undo', undoneText: 'Thread reopened' } }))
  expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(resolve).toHaveBeenCalledOnce()
})
