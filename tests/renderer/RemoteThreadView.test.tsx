import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_PROJECTS_POLL_MS, type ClaudeProjectMessage } from '../../src/shared/claudeProjects'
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

describe('RemoteThreadView', () => {
  it('shows the newest messages, reads back a page at a time, and offers nothing that acts on the conversation', async () => {
    const b = bridge({ newest: { messages: [msg('c', 3), msg('d', 4, 'person')], earlier: 'p1' }, p1: { messages: [msg('a', 1), msg('b', 2)], earlier: null } })
    const onOpenExternal = vi.fn()
    const onShow = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou onBack={vi.fn()} onOpenExternal={onOpenExternal} onShow={onShow} />)
    expect(await screen.findByText('Message d')).toBeInTheDocument()
    expect(shown()).toEqual(['Message c', 'Message d'])
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(shown()).toEqual(['Message a', 'Message b', 'Message c', 'Message d'])
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument()
    expect(b.calls).toEqual([null, 'p1'])
    fireEvent.click(screen.getByRole('button', { name: 'Answer on claude.ai' }))
    expect(onOpenExternal).toHaveBeenCalledWith('https://claude.ai/code/project/chan_a?thread=cmsg_t')
    fireEvent.click(screen.getByRole('button', { name: 'Project chat' }))
    expect(onShow).toHaveBeenCalledWith({ projectId: 'chan_a', threadId: null })
  })

  it('reads the newest again every poll, adding what is new to what was read back', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const b = bridge({ newest: { messages: [msg('b', 2)], earlier: 'p1' }, p1: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={vi.fn()} onShow={vi.fn()} />)
    expect(await screen.findByText('Message b')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Project chat' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('b', 2), msg('c', 3)], earlier: 'p1' }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_POLL_MS))
    expect(shown()).toEqual(['Message a', 'Message b', 'Message c'])
    // Read back to the start, a poll's cursor does not bring Show earlier back.
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Project chat' })).not.toBeInTheDocument()
  })

  it('says why a conversation cannot be read, with a way to open it on claude.ai', async () => {
    const b = bridge({ newest: new Error('claude.ai no longer has what Orbit asked for; its interface may have changed.') })
    const onOpenExternal = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship" url="https://claude.ai/code/project/chan_a" needsYou={false} onBack={vi.fn()} onOpenExternal={onOpenExternal} onShow={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('claude.ai no longer has what Orbit asked for')
    fireEvent.click(within(alert).getByRole('button', { name: 'Open it on claude.ai' }))
    expect(onOpenExternal).toHaveBeenCalledWith('https://claude.ai/code/project/chan_a')
  })
})
