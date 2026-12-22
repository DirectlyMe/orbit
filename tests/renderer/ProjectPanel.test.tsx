import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  latestLine: null,
  pullRequests: [],
})
const THREADS = [
  thread('t1', 'Pick the invoice layout', 'needs_input'),
  thread('t2', 'Wire the webhook', 'working'),
  thread('t3', 'Draft the copy', 'idle'),
  thread('t4', 'Audit old invoices', 'resolved'),
]

/** What every panel needs and these tests leave alone: no artifacts, nothing opened outside. */
const OUTSIDE = { readArtifacts: async () => [], onOpenExternal: () => {} }

function panel(openThreadId: string | null = null, unseen: (id: string | null) => boolean = () => false, over: Partial<ComponentProps<typeof ProjectPanel>> = {}) {
  const onOpen = vi.fn()
  render(<ProjectPanel projectId="chan_a" threads={THREADS} openThreadId={openThreadId} unseen={unseen} now={NOW} onOpen={onOpen} {...OUTSIDE} {...over} />)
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
    const props = { projectId: 'chan_a', openThreadId: 't3', unseen: () => false, now: NOW, onOpen: vi.fn(), ...OUTSIDE }
    const { rerender } = render(<ProjectPanel {...props} threads={THREADS} />)
    rerender(<ProjectPanel {...props} threads={THREADS.map((t) => (t.id === 't3' ? { ...t, status: 'resolved' as const } : t))} />)
    expect(screen.getByRole('button', { name: /Draft the copy/ })).toHaveAttribute('aria-current', 'true')
  })

  it('says nothing about threads before they are first read', () => {
    render(<ProjectPanel projectId="chan_a" threads={null} openThreadId={null} unseen={() => false} now={NOW} onOpen={vi.fn()} {...OUTSIDE} />)
    expect(screen.queryByText(/No threads/)).toBeNull()
  })

  it("shows a thread's latest line and its pull requests, which open on GitHub, and the project's artifacts, which open on claude.ai", async () => {
    const onOpenExternal = vi.fn()
    const busy = { ...THREADS[1]!, latestLine: 'Ran the webhook tests', pullRequests: [{ number: 41, url: 'https://github.com/a/b/pull/41' }] }
    const day = 24 * 60 * 60_000
    const artifacts = [1, 2, 3, 4, 5].map((n) => ({ title: `Artifact ${n}`, url: `https://claude.ai/artifact/${n}`, updatedAt: new Date(NOW - n * day + 60_000).toISOString() }))
    const readArtifacts = vi.fn(async () => artifacts)
    const onOpen = panel(null, undefined, { threads: [busy], readArtifacts, onOpenExternal })
    expect(screen.getByRole('button', { name: /Wire the webhook/ })).toHaveTextContent('Ran the webhook tests')
    fireEvent.click(screen.getByRole('button', { name: '#41 on GitHub' }))
    expect(onOpenExternal).toHaveBeenLastCalledWith('https://github.com/a/b/pull/41')
    expect(onOpen).not.toHaveBeenCalled()
    const strip = await screen.findByRole('region', { name: 'Artifacts' })
    expect(readArtifacts).toHaveBeenCalledWith('chan_a')
    // Four cards, the one changed within a day marked New, then View all.
    expect(within(strip).getAllByRole('button').map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Artifact 1New/),
      expect.not.stringContaining('New'),
      expect.not.stringContaining('New'),
      expect.not.stringContaining('New'),
      'View allon claude.ai',
    ])
    fireEvent.click(within(strip).getByRole('button', { name: /Artifact 2/ }))
    expect(onOpenExternal).toHaveBeenLastCalledWith('https://claude.ai/artifact/2')
    fireEvent.click(within(strip).getByRole('button', { name: /View all/ }))
    expect(onOpenExternal).toHaveBeenLastCalledWith('https://claude.ai/code/project/chan_a')
  })

  it('marks a thread, and the project chat, that a session on this Mac runs', () => {
    const here = THREADS.map((t) => (t.id === 't1' ? { ...t, localRef: 'sess-1' } : t))
    panel(null, undefined, { threads: here, chatRunsHere: true })
    const marked = screen.getAllByRole('button').filter((b) => within(b).queryByRole('img', { name: 'Runs on this Mac' }))
    expect(marked.map((b) => b.textContent)).toEqual(['Project chat', expect.stringContaining(THREADS.find((t) => t.id === 't1')!.title)])
  })

  it('shows no artifacts strip, and nothing in place of a latest line or pull requests, when there are none', async () => {
    const readArtifacts = vi.fn(async () => [])
    panel(null, undefined, { readArtifacts })
    await act(async () => {})
    expect(readArtifacts).toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Artifacts' })).toBeNull()
    expect(screen.queryByRole('list', { name: /Pull requests/ })).toBeNull()
  })
})

describe("ProjectPanel's Resolve and Reopen", () => {
  it("offers Resolve on a live thread's row and Reopen on a resolved one, and changes nothing but on a click", () => {
    const onResolve = vi.fn()
    const onOpen = panel(null, () => false, { onResolve })
    fireEvent.click(screen.getByRole('button', { name: 'Resolve Draft the copy' }))
    expect(onResolve).toHaveBeenCalledWith('t3', true)
    // The row itself still opens the thread, and the action did not.
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^Resolved/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Audit old invoices' }))
    expect(onResolve.mock.calls).toEqual([
      ['t3', true],
      ['t4', false],
    ])
  })

  it('has no action without onResolve, and none while a change is under way', () => {
    panel()
    expect(screen.queryByRole('button', { name: /^Resolve / })).toBeNull()
    cleanup()
    panel(null, () => false, { onResolve: vi.fn(), resolveBusy: true })
    expect(screen.getByRole('button', { name: 'Resolve Draft the copy' })).toBeDisabled()
  })

  it("shows claude.ai's notice with its Undo, and a failure as an alert", () => {
    const run = vi.fn()
    const onDismissNotice = vi.fn()
    panel(null, () => false, { notice: { projectId: 'chan_a', text: 'Thread resolved', failed: false, undo: { label: 'Undo', run } }, onDismissNotice })
    expect(screen.getByRole('status')).toHaveTextContent('Thread resolved')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(run).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismissNotice).toHaveBeenCalledOnce()
    cleanup()
    panel(null, () => false, { notice: { projectId: 'chan_a', text: 'claude.ai did not allow it.', failed: true } })
    expect(screen.getByRole('alert')).toHaveTextContent('claude.ai did not allow it.')
  })
})

it('distinguishes unavailable artifacts from an empty listing and recovers on retry', async () => {
  const readArtifacts = vi.fn(async () => []).mockRejectedValueOnce(new Error('offline'))
  panel(null, undefined, { readArtifacts })
  await screen.findByText('Artifacts are unavailable.')
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Retry artifacts' })))
  expect(readArtifacts).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('Artifacts are unavailable.')).toBeNull()
  expect(screen.queryByRole('region', { name: 'Artifacts' })).toBeNull()
})

it('labels a stale artifact listing until a successful refresh replaces it', async () => {
  vi.useFakeTimers()
  try {
    const artifact = { title: 'Invoice preview', url: 'https://claude.ai/artifact/preview', updatedAt: null }
    const readArtifacts = vi.fn(async () => [artifact]).mockResolvedValueOnce([artifact]).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    panel(null, undefined, { readArtifacts })
    await act(async () => {})
    await act(async () => void await vi.advanceTimersByTimeAsync(60_000))
    expect(screen.getByText('Invoice preview')).toBeInTheDocument()
    expect(screen.getByText('Artifacts may be out of date.')).toBeInTheDocument()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Retry artifacts' })))
    expect(screen.queryByText('Invoice preview')).toBeNull()
    expect(screen.queryByText('Artifacts may be out of date.')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
