import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_RETRY_MS, type ClaudeProjectMessage } from '../../src/shared/claudeProjects'
import { Covered } from '../../src/renderer/state/covered'
import { RemoteThreadView } from '../../src/renderer/thread/RemoteThreadView'

const msg = (id: string, minute: number, from: ClaudeProjectMessage['from'] = 'claude'): ClaudeProjectMessage => ({
  id,
  from,
  text: `Message ${id}`,
  at: `2026-12-16T10:${String(minute).padStart(2, '0')}:00Z`,
  links: [],
  files: [],
})

/** A bridge whose conversation answers pages from `pages` by cursor (null: the newest), each call recorded. */
function bridge(pages: Record<string, { messages: ClaudeProjectMessage[]; earlier: string | null } | Error>) {
  const calls: (string | null)[] = []
  return {
    calls,
    pages,
    claudeProjects: {
      status: vi.fn(),
      refresh: vi.fn(),
      watch: vi.fn(),
      unwatch: vi.fn(),
      artifacts: vi.fn(),
      conversation: vi.fn(async (_ref: unknown, cursor: string | null) => {
        calls.push(cursor)
        const page = pages[cursor ?? 'newest']
        if (page instanceof Error) throw page
        return structuredClone(page!)
      }),
    },
    openLink: vi.fn(async () => {}),
  }
}

const shown = () => within(screen.getByRole('list', { name: 'Thread' })).getAllByRole('listitem').map((li) => li.textContent)

afterEach(() => vi.useRealTimers())

/** Fake timers the poll runs on, moving on with real time too so a find's own wait still ends. */
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })

describe('RemoteThreadView', () => {
  it('shows the newest messages, reads back a page at a time, and offers nothing that acts on the conversation', async () => {
    const b = bridge({ newest: { messages: [msg('c', 3), msg('d', 4, 'person')], earlier: 'p1' }, p1: { messages: [msg('a', 1), msg('b', 2)], earlier: null } })
    const onOpenExternal = vi.fn()
    const onRead = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou onBack={vi.fn()} onOpenExternal={onOpenExternal} onRead={onRead} />)
    expect(await screen.findByText('Message d')).toBeInTheDocument()
    expect(onRead).toHaveBeenCalledTimes(1)
    expect(shown()).toEqual(['Message c', 'Message d'])
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(shown()).toEqual(['Message a', 'Message b', 'Message c', 'Message d'])
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument()
    expect(b.calls).toEqual([null, 'p1'])
    fireEvent.click(within(screen.getByRole('note')).getByRole('button', { name: 'Open it on claude.ai' }))
    expect(onOpenExternal).toHaveBeenCalledWith('https://claude.ai/code/project/chan_a?thread=cmsg_t')
  })

  it('reads the newest again every poll, adding what is new to what was read back', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('b', 2)], earlier: 'p1' }, p1: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    expect(await screen.findByText('Message b')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Project chat' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('b', 2), msg('c', 3)], earlier: 'p1' }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_POLL_MS))
    expect(shown()).toEqual(['Message a', 'Message b', 'Message c'])
    // Read back to the start, a poll's cursor does not bring Show earlier back.
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument()
  })

  it('reads again on coming back into view only when a poll is due', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const view = (covered: boolean) => (
      <Covered.Provider value={covered}>
        <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />
      </Covered.Provider>
    )
    const { rerender } = render(view(false))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    rerender(view(true))
    rerender(view(false))
    expect(b.calls).toEqual([null])
    rerender(view(true))
    vi.setSystemTime(Date.now() + CLAUDE_PROJECTS_POLL_MS)
    await act(async () => void rerender(view(false)))
    expect(b.calls).toEqual([null, null])
  })

  it('tries a failed read again after the retry wait, not a whole poll', async () => {
    fakeTimers()
    const b = bridge({ newest: new Error('claude.ai could not be reached.') })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('a', 1)], earlier: null }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_RETRY_MS))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(b.calls).toEqual([null, null])
  })

  it('sets aside what it showed when more came in than a page holds, reading back from the new page', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1), msg('b', 2)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    expect(await screen.findByText('Message b')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('y', 8), msg('z', 9)], earlier: 'p2' }
    b.pages['p2'] = { messages: [msg('c', 3)], earlier: 'p1' }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_POLL_MS))
    expect(shown()).toEqual(['Message y', 'Message z'])
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message c')).toBeInTheDocument()
    expect(b.calls).toEqual([null, null, 'p2'])
  })

  it('drops a page read back from before what a newer page set aside', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('b', 2)], earlier: 'p0' } })
    let land: (page: { messages: ClaudeProjectMessage[]; earlier: string | null }) => void = () => {}
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    expect(await screen.findByText('Message b')).toBeInTheDocument()
    b.claudeProjects.conversation.mockImplementationOnce(() => new Promise((resolve) => (land = resolve)))
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    b.pages['newest'] = { messages: [msg('y', 8), msg('z', 9)], earlier: 'p3' }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_POLL_MS))
    expect(shown()).toEqual(['Message y', 'Message z'])
    await act(async () => land({ messages: [msg('a', 1)], earlier: null }))
    expect(shown()).toEqual(['Message y', 'Message z'])
    expect(screen.getByRole('button', { name: 'Show earlier messages' })).toBeInTheDocument()
  })

  it('says why a conversation cannot be read, with a way to open it on claude.ai', async () => {
    const b = bridge({ newest: new Error('claude.ai no longer has what Orbit asked for; its interface may have changed.') })
    const onOpenExternal = vi.fn()
    const onRead = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship" url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={onOpenExternal} onRead={onRead} />)
    const alert = await screen.findByRole('alert')
    // Nothing was shown, so nothing reads as seen.
    expect(onRead).not.toHaveBeenCalled()
    expect(alert).toHaveTextContent('claude.ai no longer has what Orbit asked for')
    fireEvent.click(within(alert).getByRole('button', { name: 'Open it on claude.ai' }))
    expect(onOpenExternal).toHaveBeenCalledWith('https://claude.ai/code/project/chan_a')
    b.pages['newest'] = { messages: [msg('a', 1)], earlier: null }
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe("RemoteThreadView's way back", () => {
  it("leads a thread back to its project chat by the project's name, shown as written", async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const onOpenProjectChat = vi.fn()
    render(
      <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai" needsYou={false} projectName="ship billing" onOpenProjectChat={onOpenProjectChat} onBack={vi.fn()} onOpenExternal={vi.fn()} />,
    )
    await screen.findByText('Message a')
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(crumbs).toHaveTextContent('ship billing')
    fireEvent.click(within(crumbs).getByRole('button', { name: 'ship billing' }))
    expect(onOpenProjectChat).toHaveBeenCalled()
  })

  it('leads to the session on this Mac that runs the conversation, and says nothing of it when none does', async () => {
    const onOpenLocal = vi.fn()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const { rerender } = render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} runsHere onOpenLocal={onOpenLocal} />)
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(screen.getByText(/Runs on this Mac/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open the session' }))
    expect(onOpenLocal).toHaveBeenCalledOnce()
    // Not listed in Orbit yet: it says so, with nothing to open.
    rerender(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} runsHere />)
    expect(screen.getByText(/Runs on this Mac/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open the session' })).toBeNull()
    rerender(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    expect(screen.queryByText(/Runs on this Mac/)).toBeNull()
  })

  it('shows no breadcrumb on the project chat itself', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship billing" url="https://claude.ai" needsYou={false} projectName="Ship billing" onOpenProjectChat={vi.fn()} onBack={vi.fn()} onOpenExternal={vi.fn()} />)
    await screen.findByText('Message a')
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
  })
})
