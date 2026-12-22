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

const projectId = 'chan_fixture_app'
const threadId = 'cmsg_fixture_3'
const destination = { projectId, threadId }
const seed = (selected = 'board') => withClaudeProjectsPreview({ settings: { 'agent.preferred': 'claude', 'ui.selected': selected } }, 'ready')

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

it('marks only local sessions done when a family includes Project children', async () => {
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
  const panel = await screen.findByRole('complementary', { name: /^Side sessions/ })
  fireEvent.click(within(panel).getByText('Pick the invoice PDF layout'))
  await screen.findByRole('heading', { name: 'Pick the invoice PDF layout' })
  fireEvent.click(screen.getByRole('button', { name: 'Navigate back' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }))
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
