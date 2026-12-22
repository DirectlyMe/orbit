import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge, sampleSeed, withClaudeProjectsPreview } from '../../src/renderer/fixtures/orbit.fixture'
import { ProjectBreadcrumb } from '../../src/renderer/tabs/Breadcrumb'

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

describe('ProjectBreadcrumb', () => {
  it('shows names as written, says Project chat until the project is read, and puts the whole name in a tooltip', () => {
    const onHome = vi.fn()
    const onOpenProjectChat = vi.fn()
    const { rerender } = render(<ProjectBreadcrumb projectName={null} threadTitle="fix the login page" onHome={onHome} onOpenProjectChat={onOpenProjectChat} />)
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(nav).getByRole('button', { name: 'Project chat' })).toBeInTheDocument()
    rerender(<ProjectBreadcrumb projectName="ship billing" threadTitle="fix the login page" onHome={onHome} onOpenProjectChat={onOpenProjectChat} />)
    const project = within(nav).getByRole('button', { name: 'ship billing' })
    expect(project).toHaveAttribute('title', 'ship billing')
    expect(within(nav).getByText('fix the login page')).toHaveAttribute('title', 'fix the login page')
    fireEvent.click(project)
    expect(onOpenProjectChat).toHaveBeenCalledOnce()
    fireEvent.click(within(nav).getByRole('button', { name: 'Home' }))
    expect(onHome).toHaveBeenCalledOnce()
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
