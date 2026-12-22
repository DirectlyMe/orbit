import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, sampleSeed, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'

/** The app opened on a stored view, over the Claude Projects preview (project "Ship the billing page" and its threads). */
function renderAt(selected: string) {
  const seed = withClaudeProjectsPreview({ ...sampleSeed(), settings: { 'agent.preferred': 'claude', 'ui.selected': selected } }, 'ready')
  render(<App bridge={createFixtureBridge(seed)} />)
}
const breadcrumb = () => screen.findByRole('navigation', { name: 'Breadcrumb' })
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

it('labels a project thread in history and restores its hierarchy after a jump', async () => {
  renderAt('claude-project:chan_fixture_app:cmsg_fixture_1')
  const nav = await breadcrumb()
  fireEvent.click(await within(nav).findByRole('button', { name: 'Ship the billing page' }))
  fireEvent.click(within(nav).getByRole('button', { name: 'Home' }))
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Navigate back' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: /Pick the invoice PDF layout/ }))
  const restored = await breadcrumb()
  await waitFor(() => expect(crumbs(restored)).toEqual(['Home', 'Ship the billing page', 'Pick the invoice PDF layout']))
  fireEvent.click(screen.getByRole('button', { name: 'Navigate forward' }))
  await waitFor(() => expect(crumbs(restored)).toEqual(['Home', 'Ship the billing page']))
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

it('replaces a stored project with Home when the desktop bridge has no Projects capability', async () => {
  const seed = { ...sampleSeed(), settings: { 'agent.preferred': 'claude', 'ui.selected': 'claude-project:chan_a' } }
  const bridge = createFixtureBridge(seed)
  render(<App bridge={{ ...bridge, claudeProjects: undefined }} />)
  await screen.findByRole('region', { name: 'Needs you' })
  expect(screen.getByRole('button', { name: 'Navigate back' })).toBeDisabled()
})
