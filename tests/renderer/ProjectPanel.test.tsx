import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ClaudeProjectThread } from '../../src/shared/claudeProjects'
import { ProjectPanel } from '../../src/renderer/thread/ProjectPanel'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const thread = (id: string, title: string, status: ClaudeProjectThread['status']): ClaudeProjectThread => ({
  id,
  projectId: 'chan_a',
  title,
  status,
  replyCount: 1,
  lastActivityAt: new Date(NOW - 5 * 60_000).toISOString(),
  hasUnread: false,
  working: false,
  sessionId: null,
})
const THREADS = [
  thread('t1', 'Pick the invoice layout', 'needs_input'),
  thread('t2', 'Wire the webhook', 'working'),
  thread('t3', 'Draft the copy', 'idle'),
  thread('t4', 'Audit old invoices', 'resolved'),
]

function panel(openThreadId: string | null = null, unseen: (id: string | null) => boolean = () => false) {
  const onOpen = vi.fn()
  render(<ProjectPanel projectId="chan_a" threads={THREADS} openThreadId={openThreadId} unseen={unseen} now={NOW} onOpen={onOpen} />)
  return onOpen
}
const rows = () => screen.queryAllByRole('listitem').map((li) => li.textContent)

describe('ProjectPanel', () => {
  it('pins the project chat on top, groups the threads with Resolved folded, and opens what is clicked', () => {
    const onOpen = panel('t2')
    const chat = screen.getByRole('button', { name: /Project chat/ })
    expect(chat).not.toHaveAttribute('aria-current')
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Pick the invoice layout')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Wire the webhook/ })).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByText('Audit old invoices')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Resolved/ }))
    expect(screen.getByText('Audit old invoices')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Draft the copy/ }))
    expect(onOpen).toHaveBeenLastCalledWith('t3')
    fireEvent.click(chat)
    expect(onOpen).toHaveBeenLastCalledWith(null)
  })

  it('marks the open project chat and unread rows', () => {
    panel(null, (id) => id === null || id === 't3')
    expect(screen.getByRole('button', { name: /Project chat/ })).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('button', { name: /Project chat/ })).toHaveTextContent('Unread')
    expect(screen.getByRole('button', { name: /Draft the copy/ })).toHaveTextContent('Unread')
    expect(screen.getByRole('button', { name: /Wire the webhook/ })).not.toHaveTextContent('Unread')
  })

  it('narrows the threads to matching titles as you type, folded groups included, and brings them all back when cleared', () => {
    panel()
    const search = screen.getByRole('searchbox', { name: 'Search threads' })
    fireEvent.change(search, { target: { value: 'INVOICE' } })
    expect(rows()).toEqual([expect.stringContaining('Pick the invoice layout'), expect.stringContaining('Audit old invoices')])
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No threads match')).toBeInTheDocument()
    fireEvent.change(search, { target: { value: '' } })
    expect(rows()).toHaveLength(3)
  })

  it('shows a folded group while it holds the open thread, also when the thread moves into it', () => {
    panel('t4')
    expect(screen.getByRole('button', { name: /Audit old invoices/ })).toHaveAttribute('aria-current', 'true')
    cleanup()
    const props = { projectId: 'chan_a', openThreadId: 't3', unseen: () => false, now: NOW, onOpen: vi.fn() }
    const { rerender } = render(<ProjectPanel {...props} threads={THREADS} />)
    rerender(<ProjectPanel {...props} threads={THREADS.map((t) => (t.id === 't3' ? { ...t, status: 'resolved' as const } : t))} />)
    expect(screen.getByRole('button', { name: /Draft the copy/ })).toHaveAttribute('aria-current', 'true')
  })

  it('says nothing about threads before they are first read', () => {
    render(<ProjectPanel projectId="chan_a" threads={null} openThreadId={null} unseen={() => false} now={NOW} onOpen={vi.fn()} />)
    expect(screen.queryByText(/No threads/)).toBeNull()
  })
})
