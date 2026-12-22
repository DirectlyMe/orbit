import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { deferred } from '../deferred'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, sampleSeed, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import { findFamilyPanel, queryFamilyPanel, sideRow } from './familyPanel'

/** The app opened on a stored view, over the Claude Projects preview (project "Ship the billing page" and its threads). */
function preview(selected: string, state = 'ready') {
  const seed = withClaudeProjectsPreview({ ...sampleSeed(), settings: { 'agent.preferred': 'claude', 'ui.selected': selected } }, state)
  return createFixtureBridge(seed)
}
function renderAt(selected: string) {
  render(<App bridge={preview(selected)} />)
}
const breadcrumb = () => screen.findByRole('navigation', { name: 'Breadcrumb' })
const navigate = (direction: 'back' | 'forward') => fireEvent.click(screen.getByRole('button', { name: 'Navigate ' + direction }))
const crumbs = (nav: HTMLElement) => Array.from(nav.querySelectorAll('button, [aria-current]')).map((el) => el.textContent)

describe('ProjectBreadcrumb in the pinned row', () => {
  it('a thread shows Home > project > thread, the thread as the current page, beside back and forward', async () => {
    renderAt('claude-project:chan_fixture_app:cmsg_fixture_1')
    const nav = await breadcrumb()
    await waitFor(() => expect(crumbs(nav)).toEqual(['Home', 'Ship the billing page', 'Pick the invoice PDF layout']))
    expect(within(nav).getByText('Pick the invoice PDF layout')).toHaveAttribute('aria-current', 'page')
    // In the row that holds back and forward, right after them.
    const history = screen.getByRole('group', { name: 'Visit history' })
    expect(history.nextElementSibling).toBe(nav)
  })

  it('the project chat shows Home > project, the project as the current page', async () => {
    renderAt('claude-project:chan_fixture_app')
    const nav = await breadcrumb()
    await waitFor(() => expect(crumbs(nav)).toEqual(['Home', 'Ship the billing page']))
    expect(within(nav).getByText('Ship the billing page')).toHaveAttribute('aria-current', 'page')
    expect(within(nav).queryByRole('button', { name: 'Ship the billing page' })).toBeNull()
  })

  it("the project's crumb opens the project chat, and Home goes to the board, where no breadcrumb shows", async () => {
    renderAt('claude-project:chan_fixture_app:cmsg_fixture_1')
    const nav = await breadcrumb()
    fireEvent.click(await within(nav).findByRole('button', { name: 'Ship the billing page' }))
    await waitFor(() => expect(crumbs(nav)).toEqual(['Home', 'Ship the billing page']))
    fireEvent.click(within(nav).getByRole('button', { name: 'Home' }))
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
  })
})

it('restores the project thread and chat breadcrumbs through Back and Forward', async () => {
  const project = 'Ship the billing page'
  const thread = 'Pick the invoice PDF layout'
  renderAt('claude-project:chan_fixture_app:cmsg_fixture_1')
  const nav = await breadcrumb()
  fireEvent.click(await within(nav).findByRole('button', { name: project }))
  fireEvent.click(within(nav).getByRole('button', { name: 'Home' }))
  await screen.findByRole('region', { name: 'Needs you' })

  navigate('back')
  expect(crumbs(await breadcrumb())).toEqual(['Home', project])
  navigate('back')
  const restored = await breadcrumb()
  expect(crumbs(restored)).toEqual(['Home', project, thread])
  expect(within(restored).getByText(thread)).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('button', { name: 'Navigate back' })).toBeDisabled()
  navigate('forward')
  expect(crumbs(await breadcrumb())).toEqual(['Home', project])
  navigate('forward')
  await screen.findByRole('region', { name: 'Needs you' })
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
})

it('restores earlier pages and the reading position only on the original visit', async () => {
  renderAt('claude-project:chan_fixture_app')
  fireEvent.click(await screen.findByRole('button', { name: 'Show earlier messages' }))
  const earlier = /Ship the new billing page this week/
  await screen.findByText(earlier)
  const scroller = () => screen.getByRole('list', { name: 'Thread' }).parentElement!.parentElement!
  const el = scroller()
  Object.defineProperty(el, 'scrollHeight', { value: 1400 })
  fireEvent.scroll(el, { target: { scrollTop: 238 } })
  const panel = await screen.findByRole('complementary', { name: 'Project' })
  fireEvent.click(await within(panel).findByText('Wire the Stripe webhook'))
  await screen.findByRole('button', { name: 'Open the session' })
  expect(screen.queryByText(earlier)).toBeNull()
  navigate('back')
  await screen.findByText(earlier)
  expect(scroller().scrollTop).toBe(238)
  navigate('forward')
  await screen.findByRole('heading', { name: 'Wire the Stripe webhook' })
  expect(screen.queryByText(earlier)).toBeNull()
  fireEvent.click(within(await breadcrumb()).getByRole('button', { name: 'Ship the billing page' }))
  await screen.findByRole('button', { name: 'Show earlier messages' })
  expect(screen.queryByText(earlier)).toBeNull()
  expect(scroller().scrollTop).not.toBe(238)
})

it('waits for a manual retry when an earlier page fails on Back', async () => {
  const bridge = preview('claude-project:chan_fixture_app')
  const api = bridge.claudeProjects!
  const read = api.conversation
  let attempts = 0
  api.conversation = async (ref, cursor) => {
    if (cursor !== null && ++attempts === 2) throw new Error('Earlier page unavailable')
    return read(ref, cursor)
  }
  render(<App bridge={bridge} />)
  const earlier = /Ship the new billing page this week/
  fireEvent.click(await screen.findByRole('button', { name: 'Show earlier messages' }))
  await screen.findByText(earlier)
  fireEvent.click(within(await breadcrumb()).getByRole('button', { name: 'Home' }))
  await screen.findByRole('region', { name: 'Needs you' })
  fireEvent.click(screen.getByRole('button', { name: 'Navigate back' }))
  await screen.findByText('Earlier page unavailable')
  expect(attempts).toBe(2)
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
  await screen.findByText(earlier)
  expect(attempts).toBe(3)
})

it('returns from a linked local session and keeps the next project separate', async () => {
  renderAt('board')
  const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
  await click('Open Ship the billing page')
  const panel = await screen.findByRole('complementary', { name: 'Project' })
  fireEvent.click(await within(panel).findByText('Wire the Stripe webhook'))
  await click('Open the session')
  await screen.findByText('The webhook handler now ignores duplicate events.')
  expect(screen.queryByRole('complementary', { name: 'Project' })).toBeNull()
  await click('Navigate back')
  await screen.findByRole('button', { name: 'Open the session' })
  expect(crumbs(await breadcrumb())).toEqual(['Home', 'Ship the billing page', 'Wire the Stripe webhook'])
  fireEvent.click(within(await breadcrumb()).getByRole('button', { name: 'Home' }))
  await click('Open Refresh the help center')
  await screen.findByRole('heading', { name: 'Refresh the help center' })
  expect(crumbs(await breadcrumb())).toEqual(['Home', 'Refresh the help center'])
  expect(screen.queryByText('Wire the Stripe webhook')).toBeNull()
  expect(screen.queryByText('Invoice layouts')).toBeNull()
})

it('restores the project visit and draft through history after opening a subagent in a side session', async () => {
  renderAt('board')
  const project = 'Ship the billing page'
  const parent = 'Harbor: review gate'
  const side = 'Harbor: integration suite'
  const draft = 'Please finish the billing page.'
  const message = () => screen.findByRole('textbox', { name: 'Message' })

  fireEvent.click(await screen.findByRole('button', { name: `Open ${project}` }))
  fireEvent.change(await message(), { target: { value: draft } })
  fireEvent.click(within(await breadcrumb()).getByRole('button', { name: 'Home' }))
  const working = await screen.findByRole('region', { name: 'Working' })
  fireEvent.click(await within(working).findByRole('button', { name: `Open ${parent}` }))
  fireEvent.click(sideRow(await findFamilyPanel(), side))

  const family = await screen.findByRole('complementary', { name: 'Side sessions and subagents' })
  expect(crumbs(await breadcrumb())).toEqual(['Home', parent, side])
  fireEvent.click(await within(family).findByRole('button', { name: /^Build approval box/ }))
  await screen.findByRole('region', { name: 'Subagent Build approval box' })
  const nav = await breadcrumb()
  expect(crumbs(nav)).toEqual(['Home', parent, side, 'Build approval box'])
  expect(screen.queryByRole('complementary', { name: 'Project' })).toBeNull()

  fireEvent.click(within(nav).getByRole('button', { name: side }))
  expect(crumbs(await breadcrumb())).toEqual(['Home', parent, side])
  expect(screen.queryByRole('region', { name: 'Subagent Build approval box' })).toBeNull()
  navigate('back')
  expect(crumbs(await breadcrumb())).toEqual(['Home', parent])
  navigate('back')
  await screen.findByRole('region', { name: 'Needs you' })
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
  navigate('back')

  expect(await message()).toHaveValue(draft)
  const restored = await breadcrumb()
  expect(crumbs(restored)).toEqual(['Home', project])
  expect(within(restored).getByText(project)).toHaveAttribute('aria-current', 'page')
  const panel = await screen.findByRole('complementary', { name: 'Project' })
  expect(await within(panel).findByText('Wire the Stripe webhook')).toBeInTheDocument()
  expect(queryFamilyPanel()).toBeNull()
})

it('replaces a stored project with Home when the desktop bridge has no Projects capability', async () => {
  const seed = { ...sampleSeed(), settings: { 'agent.preferred': 'claude', 'ui.selected': 'claude-project:chan_a' } }
  const bridge = createFixtureBridge(seed)
  render(<App bridge={{ ...bridge, claudeProjects: undefined }} />)
  await screen.findByRole('region', { name: 'Needs you' })
  expect(screen.getByRole('button', { name: 'Navigate back' })).toBeDisabled()
})

it.each([
  ['claude-project:unknown', 'This project is unavailable.'],
  ['claude-project:chan_fixture_docs:cmsg_fixture_1', 'This thread is unavailable.'],
])('does not read a missing or mismatched destination %s', async (route, message) => {
  const bridge = preview(route)
  const api = bridge.claudeProjects!
  const reads = [vi.spyOn(api, 'conversation'), vi.spyOn(api, 'artifacts'), vi.spyOn(api, 'sessionSettings')]
  render(<App bridge={bridge} />)
  await screen.findByText(message)
  for (const read of reads) expect(read).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
})

it('does not start reads after a pending project list is superseded by disable', async () => {
  const bridge = preview('claude-project:chan_fixture_app')
  const api = bridge.claudeProjects!
  const previous = await api.status()
  const pending = deferred<typeof previous>()
  const status = vi.spyOn(api, 'status').mockReturnValueOnce(pending.promise)
  const conversation = vi.spyOn(api, 'conversation')
  render(<App bridge={bridge} />)
  await screen.findByText('Loading project…')
  await act(async () => bridge.setClaudeProjects({ state: 'off' }))
  await screen.findByRole('region', { name: 'Needs you' })
  expect(status.mock.calls.length).toBeGreaterThan(1)
  await act(async () => pending.resolve(previous))
  expect(conversation).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Open Ship the billing page' })).toBeNull()
})

it('shows a failed initial read, then retries without requiring a change event', async () => {
  const bridge = preview('claude-project:chan_fixture_app')
  vi.spyOn(bridge.claudeProjects!, 'status').mockRejectedValueOnce(new Error('offline'))
  render(<App bridge={bridge} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await screen.findByRole('heading', { name: 'Ship the billing page' })
  expect(screen.queryByText(/Could not load Projects/)).toBeNull()
})

it('keeps stale data read-only and restores actions after a successful refresh', async () => {
  render(<App bridge={preview('claude-project:chan_fixture_app:cmsg_fixture_1', 'error')} />)
  await screen.findByRole('heading', { name: 'Pick the invoice PDF layout' })
  expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('button', { name: 'Resolve' })
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
})
