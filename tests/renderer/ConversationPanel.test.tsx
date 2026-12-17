import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConversationPanel, type PanelGroup } from '../../src/renderer/thread/ConversationPanel'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

/** A main conversation and the ones it started, none of them a Claude Project's: no pull requests, artifacts or unread. */
const GROUPS: PanelGroup[] = [
  { label: 'Working', folded: false, rows: [{ id: 'a1', title: 'Survey the readers', look: 'working', lastActivityAt: ago(1), latestLine: 'Read jobs.ts' }] },
  {
    label: 'Finished',
    folded: true,
    rows: [
      { id: 'a2', title: 'Plan the panel', look: 'done', lastActivityAt: ago(30), latestLine: null },
      { id: 'a3', title: 'Review the diff', look: 'done', lastActivityAt: ago(60), latestLine: null },
    ],
  },
]

function panel(openId: string | null = null) {
  const onOpen = vi.fn()
  render(
    <ConversationPanel
      label="Subagents"
      pinned={{ label: 'Session' }}
      groups={GROUPS}
      search={{ label: 'Search subagents', none: 'No subagents', noMatch: 'No subagents match' }}
      openId={openId}
      now={NOW}
      onOpen={onOpen}
    />,
  )
  return onOpen
}

describe('ConversationPanel', () => {
  it("shows a main conversation under the caller's label and the caller's groups, with nothing only a Claude Project has", () => {
    const onOpen = panel()
    const aside = screen.getByRole('complementary', { name: 'Subagents' })
    expect(within(aside).getByRole('button', { name: /Session/ })).toHaveAttribute('aria-current', 'true')
    expect(within(screen.getByRole('region', { name: 'Working' })).getByText('Survey the readers')).toBeInTheDocument()
    expect(screen.getByText('Read jobs.ts')).toBeInTheDocument()
    expect(screen.queryByText('Plan the panel')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Finished/ }))
    fireEvent.click(screen.getByRole('button', { name: /Review the diff/ }))
    expect(onOpen).toHaveBeenLastCalledWith('a3')
    expect(screen.queryByText('Project chat')).toBeNull()
    expect(screen.queryByText('Unread')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Artifacts' })).toBeNull()
    expect(screen.queryByRole('list', { name: /Pull requests/ })).toBeNull()
    expect(screen.queryByRole('img', { name: 'Runs on this Mac' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Resolve/ })).toBeNull()
  })

  it("searches the rows' titles, showing matches in a folded group, and says when none match", () => {
    panel()
    const search = screen.getByRole('searchbox', { name: 'Search subagents' })
    fireEvent.change(search, { target: { value: '  PLAN ' } })
    expect(screen.getByText('Plan the panel')).toBeInTheDocument()
    expect(screen.queryByText('Survey the readers')).toBeNull()
    fireEvent.change(search, { target: { value: 'nothing' } })
    expect(screen.getByText('No subagents match')).toBeInTheDocument()
  })

  it('keeps a folded group open while it holds the open row', () => {
    panel('a2')
    expect(screen.getByRole('button', { name: /Plan the panel/ })).toHaveAttribute('aria-current', 'true')
  })
})
