import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { deferred } from '../deferred'
import type { ClaudeProjectSendResult } from '../../src/shared/claudeProjects'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import { pinnedTabs } from '../../src/renderer/tabs/pinnedTabs'
import { boardFamilies, oneRowPerCard } from '../../src/shared/board'
import { claudeProjectRows } from '../../src/shared/claudeProjects'
import { outsideRow } from './helpers'
import { findFamilyPanel, sideCount, sideRow } from './familyPanel'

const projectId = 'chan_fixture_app'
const threadId = 'cmsg_fixture_3'
const destination = { projectId, threadId }
const seed = (selected = 'board') => withClaudeProjectsPreview({ settings: { 'agent.preferred': 'claude', 'ui.selected': selected } }, 'ready')

it('confirms a lost Resolve reply from the new listing and ignores a delayed pre-write listing', async () => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app:cmsg_fixture_3'))
  const api = bridge.claudeProjects!
  const previous = await api.status()
  if (previous.state !== 'ready') throw new Error('Expected the ready fixture')
  render(<App bridge={bridge} />)
  const button = await screen.findByRole('button', { name: 'Resolve' })
  const slow = deferred<typeof previous>()
  const status = vi.spyOn(api, 'status').mockReturnValueOnce(slow.promise)
  act(() => bridge.setClaudeProjects(previous))
  expect(status).toHaveBeenCalledOnce()
  // Simulate a commit without a change broadcast. Only a fresh read can discover it.
  const updated = { ...previous, threads: previous.threads.map((t) => t.id === threadId ? { ...t, status: 'resolved' as const } : t) }
  status.mockResolvedValue(updated)
  const change = vi.spyOn(api, 'resolve').mockResolvedValue({ ok: false, error: 'Lost response', statusCode: 502 })
  fireEvent.click(button)
  await screen.findByRole('button', { name: 'Reopen' })
  await act(async () => slow.resolve(previous))
  expect(screen.getByRole('button', { name: 'Reopen' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(change.mock.calls).toEqual([[destination, true]])
})

it('offers a listing retry without repeating a write if the confirmation read fails', async () => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app:cmsg_fixture_3'))
  const api = bridge.claudeProjects!
  render(<App bridge={bridge} />)
  const button = await screen.findByRole('button', { name: 'Resolve' })
  const change = vi.spyOn(api, 'resolve').mockResolvedValue({ ok: true, notice: null })
  vi.spyOn(api, 'status').mockRejectedValueOnce(new Error('Disconnected'))
  fireEvent.click(button)
  await screen.findByText('Could not confirm the thread change.')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('button', { name: 'Resolve' })
  expect(screen.queryByText('Could not confirm the thread change.')).toBeNull()
  expect(change).toHaveBeenCalledOnce()
})

it('keeps stale rows read-only and retries only the failed project against the latest listing', async () => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app:cmsg_fixture_3'))
  const api = bridge.claudeProjects!
  const listing = await api.status()
  if (listing.state !== 'ready') throw new Error('Expected the ready fixture')
  const retry = vi.spyOn(api, 'refresh')
  render(<App bridge={bridge} />)
  await screen.findByRole('heading', { name: 'Wire the Stripe webhook' })
  const updated = listing.threads.map((t) => t.id === threadId ? { ...t, title: 'Webhook configured' } : t)
  act(() => bridge.setClaudeProjects({ ...listing, threads: updated }, [projectId]))
  await screen.findByText(/Showing the last known threads/)
  expect(screen.getByRole('heading', { name: 'Wire the Stripe webhook' })).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
  expect(await api.send(destination, 'later', 'Hello')).toMatchObject({ ok: false })
  expect(await api.changeSession(destination, { effort: 'high' })).toMatchObject({ ok: false })
  expect(await api.resolve(destination, true)).toMatchObject({ ok: false })
  expect(await api.send({ projectId: 'chan_fixture_docs', threadId: null }, 'other', 'Hello')).toMatchObject({ ok: true })
  fireEvent.click(screen.getByRole('button', { name: 'Retry threads' }))
  await screen.findByRole('heading', { name: 'Webhook configured' })
  expect(retry).toHaveBeenCalledWith(projectId)
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled()
})

it('distinguishes an unavailable first read from a complete empty list and evicts removed rows', async () => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app'))
  const api = bridge.claudeProjects!
  const listing = await api.status()
  if (listing.state !== 'ready') throw new Error('Expected the ready fixture')
  bridge.setClaudeProjects({ state: 'off' })
  bridge.setClaudeProjects(listing, [projectId])
  render(<App bridge={bridge} />)
  await screen.findByText(/Threads are unavailable/)
  expect(screen.queryByText('Wire the Stripe webhook')).toBeNull()
  act(() => bridge.setClaudeProjects({ ...listing, threads: [] }))
  await waitFor(() => expect(screen.queryByText(/Threads are unavailable/)).toBeNull())
  expect(screen.queryByRole('button', { name: 'Retry threads' })).toBeNull()
  act(() => {
    bridge.setClaudeProjects(listing, [projectId])
    bridge.setClaudeProjects({ state: 'ready', projects: [], threads: [] })
  })
  expect(await api.refresh(projectId)).toEqual({ state: 'ready', projects: [], threads: [] })
  expect(await api.send(destination, 'removed', 'Hello')).toMatchObject({ ok: false })
})

it('never restores access to a removed project when a retry is overtaken by a newer list', async () => {
  const bridge = createFixtureBridge(withClaudeProjectsPreview({}, 'error'))
  const api = bridge.claudeProjects!
  const retry = api.refresh()
  const removed = { state: 'ready' as const, projects: [], threads: [] }
  bridge.setClaudeProjects(removed)
  await retry
  expect(await api.status()).toEqual(removed)
  expect(await api.send(destination, 'late', 'Hello')).toMatchObject({ ok: false })
})

it('keeps fixture messages and thread changes isolated and validates the destination on writes', async () => {
  const source = seed()
  const first = createFixtureBridge(source).claudeProjects!
  const second = createFixtureBridge(source).claudeProjects!
  const wrong = { projectId: 'chan_fixture_docs', threadId }
  const before = await second.conversation(destination, null)
  expect(await first.send(destination, 'id', 'Hello')).toMatchObject({ ok: true, deduplicated: false })
  expect(await first.send(destination, 'id', 'Hello')).toMatchObject({ ok: true, deduplicated: true })
  expect(await first.send({ projectId, threadId: null }, 'id', 'Hello')).toMatchObject({ ok: false })
  expect(await first.send({ projectId } as typeof destination, 'missing', 'Hello')).toMatchObject({ ok: false })
  expect(await first.send({ projectId, threadId: null }, 'explicit', 'Hello')).toMatchObject({ ok: true })
  expect(await first.send(wrong, 'new', 'Hello')).toMatchObject({ ok: false })
  expect(await first.resolve(wrong, true)).toMatchObject({ ok: false })
  expect(await first.changeSession(wrong, { effort: 'low' })).toMatchObject({ ok: false })
  expect(await first.resolve(destination, true)).toMatchObject({ ok: true })
  expect(await second.status()).toEqual(source.claudeProjects)
  expect(await second.status()).not.toEqual(await first.status())
  expect(await second.conversation(destination, null)).toEqual(before)
})

it('keeps drafts per thread and retains the first page when replies overlap without repeating the root', async () => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app:cmsg_fixture_3'))
  render(<App bridge={bridge} />)
  const message = () => screen.findByRole('textbox', { name: 'Message' })
  const type = async (value: string) => fireEvent.change(await message(), { target: { value } })
  await type('unsent')
  fireEvent.click(screen.getByRole('button', { name: /^Project chat/ }))
  await screen.findByRole('heading', { name: 'Ship the billing page' })
  expect(await message()).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Navigate back' }))
  expect(await message()).toHaveValue('unsent')
  for (const text of ['first reply', 'another reply']) {
    await type(text)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(text)
    await waitFor(() => expect(screen.queryByText('Sending')).toBeNull())
  }
  await screen.findByText('another reply')
  expect(screen.getByText('Wire the Stripe webhook.')).toBeInTheDocument()
})

it('keeps a linked session pinned and opens a waiting Project child via its project route', () => {
  const source = seed()
  const listing = source.claudeProjects!
  if (listing.state !== 'ready') throw Error('Missing sample projects')
  listing.projects[0].localRef = 'local'
  const parent = outsideRow({ id: 'local', cardKey: 'claude:local' })
  const rows = oneRowPerCard([parent, ...source.outside!, ...claudeProjectRows(listing)])
  const layout = { pinned: ['claude:fixture-webhook', 'claude:local'], groups: [], groupOf: {} }
  const pins = pinnedTabs(boardFamilies(rows, layout, Date.now()), layout)
  expect(rows.find((r) => r.cardKey === 'claude:fixture-webhook')?.linkedProject?.remote?.conversation).toEqual(destination)
  expect(rows.find((r) => r.cardKey === 'claude:local')?.linkedProject?.remote?.conversation).toEqual({ projectId, threadId: null })
  expect(pins[0].opens).toEqual({ kind: 'session', ref: { type: 'outside', id: 'fixture-webhook' } })
  expect(pins[1].opens).toMatchObject({ kind: 'claude-project', ref: { projectId } })
})

it('opens a Project child from its board card and keeps native sides and Mark all done local', async () => {
  const source = seed('session:outside:local')
  const listing = source.claudeProjects!
  if (listing.state !== 'ready') throw Error('Missing sample projects')
  listing.projects[0].localRef = 'local'
  source.outside = [
    outsideRow({ id: 'local', cardKey: 'claude:local', firstMessage: 'Local parent' }),
    outsideRow({ id: 'child', cardKey: 'claude:child', parentId: 'local', firstMessage: 'Local child' }),
  ]
  const bridge = createFixtureBridge(source)
  const mark = vi.spyOn(bridge.board, 'markDone')
  render(<App bridge={bridge} />)
  await screen.findByRole('heading', { name: 'Local parent' })
  const panel = await findFamilyPanel()
  expect(sideCount(panel)).toBe(1)
  expect(sideRow(panel, 'Local child')).toBeVisible()
  expect(within(panel).queryByText('Pick the invoice PDF layout')).toBeNull()

  const trail = await screen.findByRole('navigation', { name: 'Breadcrumb' })
  fireEvent.click(within(trail).getByRole('button', { name: 'Home' }))
  const card = await screen.findByRole('listitem', { name: 'Local parent' })
  fireEvent.click(await within(card).findByRole('button', { name: 'Review Pick the invoice PDF layout' }))
  await screen.findByRole('heading', { name: 'Pick the invoice PDF layout' })
  fireEvent.click(screen.getByRole('button', { name: 'Navigate back' }))
  await screen.findByRole('region', { name: 'Needs you' })
  fireEvent.click(screen.getByRole('button', { name: 'Navigate back' }))
  await screen.findByRole('heading', { name: 'Local parent' })
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Mark all done' }))
  await waitFor(() => expect(mark).toHaveBeenCalledWith([{ type: 'outside', id: 'local' }, { type: 'outside', id: 'child' }]))
})

it.each([true, false])('discards drafts and ignores late sends across disable and re-enable (batched %s)', async (batched) => {
  const bridge = createFixtureBridge(seed('claude-project:chan_fixture_app'))
  const api = bridge.claudeProjects!
  const original = await api.status()
  const pending = deferred<ClaudeProjectSendResult>()
  const send = vi.spyOn(api, 'send').mockReturnValueOnce(pending.promise)
  render(<App bridge={bridge} />)
  const message = () => screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(await message(), { target: { value: 'old message' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(send).toHaveBeenCalledOnce()
  fireEvent.change(await message(), { target: { value: 'old draft' } })
  if (batched) {
    await act(async () => {
      bridge.setClaudeProjects({ state: 'off' })
      bridge.setClaudeProjects(original)
    })
  } else {
    await act(async () => bridge.setClaudeProjects({ state: 'off' }))
    await screen.findByRole('region', { name: 'Needs you' })
    await act(async () => bridge.setClaudeProjects(original))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Ship the billing page' }))
  }
  expect(await message()).toHaveValue('')
  await act(async () => pending.resolve({ ok: false, unsure: true, error: 'old failure' }))
  expect(screen.queryByText(/old message|old failure/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
  expect(send).toHaveBeenCalledOnce()
})
