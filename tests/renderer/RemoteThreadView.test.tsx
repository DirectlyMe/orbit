import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_PROJECT_MESSAGE_MAX,
  CLAUDE_PROJECTS_POLL_MS,
  CLAUDE_PROJECTS_QUICK_FOR_MS,
  CLAUDE_PROJECTS_QUICK_MS,
  CLAUDE_PROJECTS_RETRY_MS,
  type ClaudeProjectConversation,
  type ClaudeProjectMessage,
  type ClaudeProjectSessionSettings,
} from '../../src/shared/claudeProjects'
import { Covered } from '../../src/renderer/state/covered'
import { RemoteThreadView } from '../../src/renderer/thread/RemoteThreadView'
import type { OrbitBridge } from '../../src/shared/types'
import { deferred } from '../deferred'

const msg = (id: string, minute: number, from: ClaudeProjectMessage['from'] = 'claude'): ClaudeProjectMessage => ({
  id,
  from,
  text: `Message ${id}`,
  at: `2026-12-16T10:${String(minute).padStart(2, '0')}:00Z`,
  links: [],
  files: [],
})

/** A bridge whose conversation answers pages from `pages` by cursor (null: the newest), each call recorded. */
function bridge(pages: Record<string, ClaudeProjectConversation | Error>) {
  const calls: (string | null)[] = []
  return {
    calls,
    pages,
    claudeProjects: {
      status: vi.fn(),
      refresh: vi.fn(async () => ({ state: 'off' as const })),
      watch: vi.fn(),
      unwatch: vi.fn(),
      artifacts: vi.fn(),
      send: vi.fn<NonNullable<OrbitBridge['claudeProjects']>['send']>(),
      resolve: vi.fn<NonNullable<OrbitBridge['claudeProjects']>['resolve']>(),
      sessionSettings: vi.fn<NonNullable<OrbitBridge['claudeProjects']>['sessionSettings']>(async () => ({ model: 'claude-opus-5-5[1m]', effort: 'low', answeredBy: 'claude-opus-5-5' })),
      changeSession: vi.fn<NonNullable<OrbitBridge['claudeProjects']>['changeSession']>(),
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

/** The messages shown, oldest first (not the line that says Claude is at work). */
const shown = () =>
  within(screen.getByRole('list', { name: 'Thread' }))
    .getAllByRole('listitem')
    .filter((li) => li.getAttribute('aria-label') !== 'Working now')
    .map((li) => li.textContent)

afterEach(() => {
  vi.useRealTimers()
})

/** Fake timers the poll runs on, moving on with real time too so a find's own wait still ends. */
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })

describe('RemoteThreadView', () => {
  it('shows the newest messages, and reads back a page at a time', async () => {
    const b = bridge({ newest: { messages: [msg('c', 3), msg('d', 4, 'person')], earlier: 'p1' }, p1: { messages: [msg('a', 1), msg('b', 2)], earlier: null } })
    const onOpenExternal = vi.fn()
    const onRead = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou onOpenExternal={onOpenExternal} onRead={onRead} />)
    expect(await screen.findByText('Message d')).toBeInTheDocument()
    expect(onRead).toHaveBeenCalledTimes(1)
    expect(shown()).toEqual(['Message c', 'Message d'])
    expect(screen.getByRole('heading', { name: 'Fix login' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(shown()).toEqual(['Message a', 'Message b', 'Message c', 'Message d'])
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).not.toBeInTheDocument()
    expect(b.calls).toEqual([null, 'p1'])
    // It can be answered here: the note points at the box.
    expect(screen.getByRole('note')).toHaveTextContent('Waiting on you: reply below.')
    fireEvent.click(screen.getByRole('button', { name: 'Open on claude.ai' }))
    expect(onOpenExternal).toHaveBeenCalledWith('https://claude.ai/code/project/chan_a?thread=cmsg_t')
  })

  it('reads the newest again every poll, adding what is new to what was read back', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('b', 2)], earlier: 'p1' }, p1: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={vi.fn()} />)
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
        <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={vi.fn()} />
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
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={vi.fn()} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('a', 1)], earlier: null }
    await act(async () => void vi.advanceTimersByTime(CLAUDE_PROJECTS_RETRY_MS))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(b.calls).toEqual([null, null])
  })

  it('sets aside what it showed when more came in than a page holds, reading back from the new page', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1), msg('b', 2)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={vi.fn()} />)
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
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title={null} url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={vi.fn()} />)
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
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship" url="https://claude.ai/code/project/chan_a" needsYou={false} onOpenExternal={onOpenExternal} onRead={onRead} />)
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
  it("has no way back of its own: the pinned row's breadcrumb leads to Home and the project chat", async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai" needsYou={false} onOpenConversation={vi.fn()} onOpenExternal={vi.fn()} />)
    await screen.findByText('Message a')
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Home' })).toBeNull()
  })

  it('leads to the session on this Mac that runs the conversation, and says nothing of it when none does', async () => {
    const onOpenLocal = vi.fn()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const { rerender } = render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onOpenExternal={vi.fn()} runsHere onOpenLocal={onOpenLocal} />)
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(screen.getByText(/Runs on this Mac/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open the session' }))
    expect(onOpenLocal).toHaveBeenCalledOnce()
    // Not listed in Orbit yet: it says so, with nothing to open.
    rerender(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onOpenExternal={vi.fn()} runsHere />)
    expect(screen.getByText(/Runs on this Mac/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open the session' })).toBeNull()
    rerender(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} onOpenExternal={vi.fn()} />)
    expect(screen.queryByText(/Runs on this Mac/)).toBeNull()
  })
})

describe('RemoteThreadView sending', () => {
  const CHAT = { projectId: 'chan_a', threadId: null }
  const view = (b: ReturnType<typeof bridge>, props: { archived?: boolean | null; threadId?: string | null } = {}) =>
    render(
      <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: props.threadId ?? null }} title="Ship billing" url="https://claude.ai" needsYou={false} archived={props.archived === undefined ? false : props.archived} onOpenExternal={vi.fn()} />,
    )
  const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } })
  /** A send that stays out until `answer` is called with how it went. */
  const held = (b: ReturnType<typeof bridge>) => {
    let answer: (r: Awaited<ReturnType<NonNullable<OrbitBridge['claudeProjects']>['send']>>) => void = () => {}
    b.claudeProjects.send.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    return (r: Parameters<typeof answer>[0]) => act(async () => answer(r))
  }

  it.each(['Continue', 'Different'])('keeps Retry for uncertain delivery after an older "%s" message', async (previous) => {
    const b = bridge({ newest: { messages: [{ ...msg('before', 1, 'person'), text: previous }], earlier: null } })
    view(b)
    await screen.findByText(previous)
    const answer = held(b)
    type('Continue')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(b.claudeProjects.send).toHaveBeenCalledTimes(1)
    await answer({ ok: false, unsure: true, error: 'Unknown delivery' })
    expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeNull()
  })

  it('keeps two identical uncertain sends distinct after an earlier page with the same text', async () => {
    const b = bridge({
      newest: { messages: [msg('other', 4)], earlier: 'p1' },
      p1: { messages: [{ ...msg('old', 1, 'person'), text: 'Continue' }], earlier: null },
    })
    view(b)
    await screen.findByText('Message other')
    const first = held(b)
    const second = held(b)
    for (let i = 0; i < 2; i++) {
      type('Continue')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    }
    await second({ ok: false, unsure: true, error: 'Second timed out' })
    await first({ ok: false, unsure: true, error: 'First timed out' })
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    await vi.waitFor(() => expect(screen.getAllByText('Continue')).toHaveLength(3))
    const retry = screen.getAllByRole('button', { name: 'Send again' })
    expect(retry).toHaveLength(2)
    const answer = held(b)
    fireEvent.click(retry[1])
    const ids = b.claudeProjects.send.mock.calls.map((call) => call[1])
    expect(ids[0]).not.toBe(ids[1])
    expect(ids[2]).toBe(ids[1])
    await answer({ ok: true, message: { ...msg('resent', 5, 'person'), text: 'Continue' }, deduplicated: true })
    expect(screen.getByText(/First timed out/)).toBeInTheDocument()
    expect(screen.queryByText(/Second timed out/)).toBeNull()
  })

  it.each(['timeout', 'missing message', 'missing id', 'invalid link'])('keeps an ambiguous %s for explicit retry', async (problem) => {
    const b = bridge({ newest: { messages: [], earlier: null } })
    view(b)
    await screen.findByText('No messages yet')
    if (problem === 'timeout') b.claudeProjects.send.mockRejectedValueOnce(new Error('timed out'))
    else {
      const message = problem === 'missing message' ? null : { ...msg(problem === 'missing id' ? '' : 'id', 2, 'person'), links: problem === 'invalid link' ? [null] : [] }
      b.claudeProjects.send.mockResolvedValueOnce({ ok: true, message } as never)
    }
    type('Continue')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/May not have been sent/)
    expect(screen.getByRole('button', { name: 'Send again' })).toBeInTheDocument()
    expect(b.claudeProjects.send).toHaveBeenCalledOnce()
  })

  it('keeps the send result without refreshing a conversation after leaving it', async () => {
    const b = bridge({ newest: { messages: [], earlier: null } })
    const first = view(b)
    await screen.findByText('No messages yet')
    const answer = held(b)
    type('Continue')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    first.unmount()
    await answer({ ok: false, unsure: true, error: 'Unknown delivery' })
    expect(b.claudeProjects.conversation).toHaveBeenCalledOnce()
    view(b)
    expect(await screen.findByText(/Unknown delivery/)).toBeInTheDocument()
  })

  it('shows a message at once as sending, then as sent, and reads the conversation again once', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message a')
    const answer = held(b)
    type('  Look at the login bug  ')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' })
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
    const sending = screen.getByRole('region', { name: 'Sending' })
    expect(sending).toHaveTextContent('Look at the login bug')
    expect(b.claudeProjects.send).toHaveBeenCalledOnce()
    const [ref, id, text] = b.claudeProjects.send.mock.calls[0]!
    expect(ref).toEqual(CHAT)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(text).toBe('Look at the login bug')
    const reads = b.calls.length
    await answer({ ok: true, message: { ...msg('sent', 5, 'person'), text: 'Look at the login bug' }, deduplicated: false })
    expect(screen.queryByRole('region', { name: 'Sending' })).toBeNull()
    expect(shown()).toEqual(['Message a', 'Look at the login bug'])
    // Claude's answer is awaited: the conversation's end says it is at work.
    expect(screen.getByRole('listitem', { name: 'Working now' })).toHaveTextContent('Working')
    await vi.waitFor(() => expect(b.calls.length).toBe(reads + 1))
    fireEvent.click(screen.getByRole('button', { name: 'Send' })) // Empty box: sends nothing.
    expect(b.claudeProjects.send).toHaveBeenCalledOnce()
  })

  it('keeps an uncertain 502 response and retries only on request with the same id', async () => {
    const b = bridge({ newest: { messages: [], earlier: null } })
    view(b)
    await screen.findByText('No messages yet')
    b.claudeProjects.send.mockResolvedValueOnce({ ok: false, statusCode: 502, error: 'claude.ai had a problem (502).' })
    type('Hello')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const failed = await screen.findByRole('region', { name: 'Delivery uncertain' })
    expect(failed).toHaveTextContent('May not have been sent: claude.ai had a problem (502).')
    // Nothing goes again on its own.
    await act(async () => {})
    expect(b.claudeProjects.send).toHaveBeenCalledOnce()
    const answer = held(b)
    fireEvent.click(within(failed).getByRole('button', { name: 'Send again' }))
    expect(screen.getByRole('region', { name: 'Sending' })).toBeInTheDocument()
    expect(b.claudeProjects.send.mock.calls[1]![1]).toBe(b.claudeProjects.send.mock.calls[0]![1])
    // It had in fact landed the first time: claude.ai answers the same message, deduplicated, and it shows once.
    await answer({ ok: true, message: { ...msg('sent', 5, 'person'), text: 'Hello' }, deduplicated: true })
    expect(shown()).toEqual(['Hello'])
  })

  it('says why claude.ai refused, and takes the box away once it says the project is archived', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message a')
    b.claudeProjects.send.mockResolvedValueOnce({ ok: false, refusal: 'plan', error: 'Your plan does not let Claude work in Projects, so the message was not sent.' })
    type('one')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/Your plan does not let Claude work in Projects/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    b.claudeProjects.send.mockResolvedValueOnce({ ok: false, refusal: 'archived', error: 'This is archived on claude.ai, so it takes no new messages.' })
    type('two')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/This is archived on claude.ai/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    // Sending a refused message again cannot help: only Dismiss.
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
    expect(screen.queryByText(/Start a new run/)).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(2)
  })

  it('has no message box on an archived project, where waiting on you points to claude.ai', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/x" needsYou archived onOpenExternal={vi.fn()} />)
    await screen.findByText('Message a')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(within(screen.getByRole('note')).getByRole('button', { name: 'Open it on claude.ai' })).toBeInTheDocument()
    expect(screen.getByText(/archived, read only/)).toBeInTheDocument()
  })

  it('has no message box, and says nothing of archived, until the projects are read', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/x" needsYou={false} archived={null} onOpenExternal={vi.fn()} />)
    await screen.findByText('Message a')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText(/archived/)).toBeNull()
  })

  it('replies in a thread, and shows a reply claude.ai put elsewhere as gone astray, with where it went and no Send again', async () => {
    const b = bridge({ newest: { messages: [msg('root', 1, 'person')], earlier: null } })
    const onOpenConversation = vi.fn()
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="T" url="https://claude.ai/x" needsYou={false} archived={false} onOpenConversation={onOpenConversation} onOpenExternal={vi.fn()} />)
    await screen.findByText('Message root')
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Reply in this thread')
    b.claudeProjects.send.mockResolvedValueOnce({ ok: true, message: { ...msg('r1', 5, 'person'), text: 'On it?' }, deduplicated: false })
    type('On it?')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await vi.waitFor(() => expect(shown()).toEqual(['Message root', 'On it?']))
    expect(b.claudeProjects.send.mock.calls[0]![0]).toEqual({ projectId: 'chan_a', threadId: 'cmsg_t' })
    b.claudeProjects.send.mockResolvedValueOnce({ ok: false, error: 'claude.ai put this reply in the project chat, not here.', strayed: { projectId: 'chan_a', threadId: null } })
    type('Second')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const astray = await screen.findByRole('region', { name: 'Sent elsewhere' })
    expect(astray).toHaveTextContent('Sent elsewhere: claude.ai put this reply in the project chat, not here.')
    expect(within(astray).queryByRole('button', { name: 'Send again' })).toBeNull()
    fireEvent.click(within(astray).getByRole('button', { name: 'Open the project chat' }))
    expect(onOpenConversation).toHaveBeenCalledWith(null)
    expect(b.claudeProjects.send).toHaveBeenCalledTimes(2)
  })

  it('sends nothing too long, saying so', async () => {
    const b = bridge({ newest: { messages: [], earlier: null } })
    view(b)
    await screen.findByText('No messages yet')
    type('x'.repeat(CLAUDE_PROJECT_MESSAGE_MAX + 1))
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.getByText(/at most 20,000 characters/)).toBeInTheDocument()
  })

  it('keeps uncertain delivery across navigation until dismissed, even with matching text', async () => {
    const b = bridge({ newest: { messages: [], earlier: null } })
    const first = view(b)
    await screen.findByText('No messages yet')
    b.claudeProjects.send.mockResolvedValueOnce({ ok: false, unsure: true, error: 'Orbit could not reach claude.ai, so it cannot tell whether that went through.' })
    type('Hello')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/May not have been sent: Orbit could not reach claude.ai/)).toBeInTheDocument()
    expect(screen.queryByText('No messages yet')).toBeNull()
    // Leaving and coming back keeps it.
    first.unmount()
    const second = view(b)
    expect(await screen.findByText(/May not have been sent/)).toBeInTheDocument()
    // A new message with the same text could be a different send.
    b.pages['newest'] = { messages: [{ ...msg('landed', 5, 'person'), text: 'Hello' }], earlier: null }
    second.unmount()
    const unknown = view(b, { archived: null })
    expect(await screen.findByRole('region', { name: 'Delivery uncertain' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
    unknown.unmount()
    view(b, { archived: true })
    await vi.waitFor(() => expect(screen.getAllByText('Hello')).toHaveLength(2))
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/May not have been sent/)).toBeNull()
    expect(shown()).toEqual(['Hello'])
    expect(b.claudeProjects.send).toHaveBeenCalledOnce()
  })
})

describe('RemoteThreadView after a send', () => {
  const sent = { ok: true as const, message: { ...msg('mine', 5, 'person'), text: 'Look at it' }, deduplicated: false }
  const view = (b: ReturnType<typeof bridge>, threadId: string | null = null) =>
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId }} title="Ship billing" url="https://claude.ai" needsYou={false} archived={false} onOpenExternal={vi.fn()} />)
  const send = async (b: ReturnType<typeof bridge>, result: Awaited<ReturnType<NonNullable<OrbitBridge['claudeProjects']>['send']>> = sent) => {
    b.claudeProjects.send.mockResolvedValueOnce(result)
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Look at it' } })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send' })))
  }
  const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
  const working = () => screen.queryByRole('listitem', { name: 'Working now' })

  it('reads every 2 seconds until the answer is in, then every minute again', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message a')
    await send(b)
    await vi.waitFor(() => expect(b.calls.length).toBe(2)) // The read right after the send.
    expect(working()).toBeInTheDocument()
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(b.calls.length).toBe(4)
    expect(b.claudeProjects.refresh).not.toHaveBeenCalled()
    b.pages['newest'] = { messages: [msg('a', 1), { ...msg('mine', 5, 'person'), text: 'Look at it' }, msg('answer', 6)], earlier: null }
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(await screen.findByText('Message answer')).toBeInTheDocument()
    expect(working()).toBeNull()
    // The board reads the project again for the side panel, once the answer is in.
    await vi.waitFor(() => expect(b.claudeProjects.refresh).toHaveBeenCalled())
    const reads = b.calls.length
    await tick(CLAUDE_PROJECTS_QUICK_MS * 5)
    expect(b.calls.length).toBe(reads)
    await tick(CLAUDE_PROJECTS_POLL_MS)
    expect(b.calls.length).toBe(reads + 1)
  })

  it('waits on for the answer when earlier messages are read back, or a second message is sent', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('b', 2)], earlier: 'p1' }, p1: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message b')
    await send(b)
    // Claude's older messages read back are not its answer.
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message a')).toBeInTheDocument()
    expect(working()).toBeInTheDocument()
    // The answer to the first message is not the second's.
    await send(b, { ...sent, message: { ...msg('mine2', 7, 'person'), text: 'And this' } })
    b.pages['newest'] = { messages: [msg('b', 2), { ...msg('mine', 5, 'person'), text: 'Look at it' }, msg('answer', 6), { ...msg('mine2', 7, 'person'), text: 'And this' }], earlier: 'p1' }
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(await screen.findByText('Message answer')).toBeInTheDocument()
    expect(working()).toBeInTheDocument()
    const reads = b.calls.length
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(b.calls.length).toBe(reads + 1)
  })

  it('keeps a thread at work in sight when earlier messages are read back', async () => {
    const b = bridge({ newest: { messages: [msg('root', 1, 'person'), msg('c', 3)], earlier: 'p1', working: true, step: 'Running the tests' }, p1: { messages: [msg('b', 2)], earlier: null } })
    view(b, 'cmsg_t')
    expect(await screen.findByText('Message c')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Message b')).toBeInTheDocument()
    expect(working()).toHaveTextContent('Running the tests')
  })

  it('reads quickly for two minutes at most when no answer comes', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message a')
    await send(b)
    for (let t = 0; t < CLAUDE_PROJECTS_QUICK_FOR_MS; t += CLAUDE_PROJECTS_QUICK_MS) await tick(CLAUDE_PROJECTS_QUICK_MS)
    const reads = b.calls.length
    // At most one read every 2 seconds over the two minutes, with the read on sending.
    expect(reads).toBeLessThanOrEqual(2 + CLAUDE_PROJECTS_QUICK_FOR_MS / CLAUDE_PROJECTS_QUICK_MS)
    expect(working()).toBeNull()
    await tick(CLAUDE_PROJECTS_QUICK_MS * 5)
    expect(b.calls.length).toBe(reads)
  })

  it("keeps reading quickly while a thread's session works on after answering, showing its step", async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('root', 1, 'person')], earlier: null, working: false, step: null } })
    view(b, 'cmsg_t')
    await screen.findByText('Message root')
    await send(b, { ...sent, message: { ...sent.message } })
    b.pages['newest'] = { messages: [msg('root', 1, 'person'), msg('answer', 6)], earlier: null, working: true, step: 'Running the tests' }
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(await screen.findByText('Message answer')).toBeInTheDocument()
    expect(working()).toHaveTextContent('Running the tests')
    const reads = b.calls.length
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    expect(b.calls.length).toBe(reads + 1)
    b.pages['newest'] = { messages: [msg('root', 1, 'person'), msg('answer', 6)], earlier: null, working: false, step: null }
    await tick(CLAUDE_PROJECTS_QUICK_MS)
    await vi.waitFor(() => expect(working()).toBeNull())
    const after = b.calls.length
    await tick(CLAUDE_PROJECTS_QUICK_MS * 5)
    expect(b.calls.length).toBe(after)
  })

  it('reads a working thread at the usual pace when nothing was sent', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('root', 1, 'person')], earlier: null, working: true, step: null } })
    view(b, 'cmsg_t')
    await screen.findByText('Message root')
    expect(working()).toHaveTextContent('Working')
    await tick(CLAUDE_PROJECTS_QUICK_MS * 10)
    expect(b.calls.length).toBe(1)
  })

  it('pauses quick reads when claude.ai asks Orbit to slow down, without saying the message failed', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    view(b)
    await screen.findByText('Message a')
    b.pages['newest'] = new Error('claude.ai asked Orbit to slow down. It will try again.')
    await send(b)
    await vi.waitFor(() => expect(b.calls.length).toBe(2))
    await tick(CLAUDE_PROJECTS_QUICK_MS * 3)
    expect(b.calls.length).toBe(2)
    expect(screen.queryByText(/Not sent/)).toBeNull()
    expect(screen.getByText('Look at it')).toBeInTheDocument()
    b.pages['newest'] = { messages: [msg('a', 1), { ...msg('mine', 5, 'person'), text: 'Look at it' }, msg('answer', 6)], earlier: null }
    await tick(CLAUDE_PROJECTS_RETRY_MS)
    expect(await screen.findByText('Message answer')).toBeInTheDocument()
  })

  it('reads nothing quickly while covered', async () => {
    fakeTimers()
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const { rerender } = render(
      <Covered.Provider value={false}>
        <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship billing" url="https://claude.ai" needsYou={false} archived={false} onOpenExternal={vi.fn()} />
      </Covered.Provider>,
    )
    await screen.findByText('Message a')
    await send(b)
    await vi.waitFor(() => expect(b.calls.length).toBe(2))
    rerender(
      <Covered.Provider value>
        <RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: null }} title="Ship billing" url="https://claude.ai" needsYou={false} archived={false} onOpenExternal={vi.fn()} />
      </Covered.Provider>,
    )
    await tick(CLAUDE_PROJECTS_QUICK_MS * 10)
    expect(b.calls.length).toBe(2)
  })
})

describe("RemoteThreadView's Resolve", () => {
  const view = (props: Partial<ComponentProps<typeof RemoteThreadView>>) =>
    render(<RemoteThreadView bridge={bridge({ newest: { messages: [], earlier: null } })} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai" needsYou={false} archived={false} onOpenExternal={vi.fn()} {...props} />)

  it('offers Resolve on a live thread, Reopen on a resolved one, each on a click', () => {
    const onResolve = vi.fn()
    view({ resolved: false, onResolve })
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }))
    cleanup()
    view({ resolved: true, onResolve })
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(onResolve.mock.calls).toEqual([[true], [false]])
  })

  it('offers neither on the project chat, an archived thread, or one not read yet', () => {
    const onResolve = vi.fn()
    for (const props of [{ resolved: false, conversation: { projectId: 'chan_a', threadId: null } }, { resolved: false, archived: true }, { resolved: null }]) {
      view({ ...props, onResolve })
      expect(screen.queryByRole('button', { name: /^(Resolve|Reopen)$/ })).toBeNull()
      cleanup()
    }
  })
})

describe("RemoteThreadView's model and effort", () => {
  const open = (b: ReturnType<typeof bridge>, archived = false) =>
    render(<RemoteThreadView bridge={b} conversation={{ projectId: 'chan_a', threadId: 'cmsg_t' }} title="Fix login" url="https://claude.ai/code/project/chan_a?thread=cmsg_t" needsYou={false} archived={archived} onOpenExternal={vi.fn()} />)
  const pick = async (menu: RegExp, option: string) => {
    fireEvent.click(await screen.findByRole('button', { name: menu }))
    const item = await screen.findByRole('menuitemradio', { name: new RegExp(`^${option}`) })
    await act(async () => { fireEvent.click(item) })
  }

  it("shows the model and effort the thread's session runs on, and says when a change applies", async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    open(b)
    expect(await screen.findByRole('button', { name: 'Model: Opus 5.5' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Effort: Low' })).toBeInTheDocument()
    expect(screen.getByText('Long context · Changes apply from the next message')).toBeInTheDocument()
    expect(b.claudeProjects.sessionSettings).toHaveBeenCalledWith({ projectId: 'chan_a', threadId: 'cmsg_t' })
  })

  it("changes the model or effort on a person's pick, showing it at once, and sends nothing for what is already in force", async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    const sonnet = { model: 'claude-sonnet-5-5', effort: 'low', answeredBy: 'claude-opus-5-5' }
    let land: (r: Awaited<ReturnType<NonNullable<OrbitBridge['claudeProjects']>['changeSession']>>) => void = () => {}
    b.claudeProjects.changeSession.mockImplementation(() => new Promise((r) => (land = r)))
    open(b)
    await pick(/^Model: /, 'Sonnet 5.5')
    expect(screen.getByRole('button', { name: 'Model: Sonnet 5.5' })).toBeInTheDocument()
    await act(async () => land({ ok: true, settings: sonnet }))
    expect(screen.getByText('Last answer: Opus 5.5 · Changes apply from the next message')).toBeInTheDocument()
    const readBack = deferred<ClaudeProjectSessionSettings>()
    b.claudeProjects.sessionSettings.mockReturnValueOnce(readBack.promise)
    b.claudeProjects.changeSession.mockResolvedValue({ ok: true, settings: null })
    await pick(/^Effort: /, 'High')
    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    expect(b.claudeProjects.sessionSettings).toHaveBeenCalledTimes(2)
    await act(async () => readBack.resolve({ ...sonnet, effort: 'high' }))
    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await pick(/^Effort: /, 'High')
    expect(b.claudeProjects.changeSession.mock.calls).toEqual([
      [{ projectId: 'chan_a', threadId: 'cmsg_t' }, { model: 'claude-sonnet-5-5' }],
      [{ projectId: 'chan_a', threadId: 'cmsg_t' }, { effort: 'high' }],
    ])
    expect(b.claudeProjects.sessionSettings).toHaveBeenCalledTimes(2)
  })

  it('allows another pick after the readback reports a different effort', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    b.claudeProjects.changeSession
      .mockResolvedValueOnce({ ok: false, statusCode: 502, error: 'Bad gateway.' })
      .mockResolvedValueOnce({ ok: true, settings: { model: 'claude-opus-5-5[1m]', effort: 'high', answeredBy: 'claude-opus-5-5' } })
    open(b)
    await pick(/^Effort: /, 'High')
    expect(await screen.findByRole('alert')).toHaveTextContent('The session reported a different setting than the one selected.')
    expect(screen.getByRole('button', { name: 'Effort: Low' })).toBeInTheDocument()
    expect(b.claudeProjects.sessionSettings).toHaveBeenCalledTimes(2)
    expect(b.claudeProjects.changeSession).toHaveBeenCalledTimes(1)

    await pick(/^Effort: /, 'High')
    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(b.claudeProjects.changeSession.mock.calls).toEqual([
      [{ projectId: 'chan_a', threadId: 'cmsg_t' }, { effort: 'high' }],
      [{ projectId: 'chan_a', threadId: 'cmsg_t' }, { effort: 'high' }],
    ])
    expect(b.claudeProjects.sessionSettings).toHaveBeenCalledTimes(2)
  })

  it('puts the last value back when claude.ai refuses, saying why, and sends it once', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    b.claudeProjects.changeSession.mockResolvedValue({ ok: false, error: 'This thread or its project is archived on claude.ai, so it cannot change.' })
    open(b)
    await pick(/^Effort: /, 'Max')
    expect(await screen.findByRole('alert')).toHaveTextContent('This thread or its project is archived on claude.ai, so it cannot change.')
    expect(screen.getByRole('button', { name: 'Effort: Low' })).toBeInTheDocument()
    expect(b.claudeProjects.changeSession).toHaveBeenCalledTimes(1)
  })

  it('shows them read only on an archived thread', async () => {
    const b = bridge({ newest: { messages: [msg('a', 1)], earlier: null } })
    open(b, true)
    expect(await screen.findByRole('button', { name: 'Model: Opus 5.5' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Effort: Low' })).toBeDisabled()
    expect(screen.getByText('Long context')).toBeInTheDocument()
  })
})
