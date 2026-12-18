import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { outsideRow, run } from './helpers'

const previous = () => screen.getByRole('button', { name: /^Previous session:/ })
const next = () => screen.getByRole('button', { name: /^Next session:/ })
const history = () => within(screen.getByRole('group', { name: 'Visit history' }))
const heading = (name: string) => screen.findByRole('heading', { name, level: 1 })

describe('Thread chevrons', () => {
  it('names the destination, opens it in the thread, and leaves visit history available', async () => {
    const bridge = createFixtureBridge({
      settings: { 'ui.selected': 'session:outside:start' },
      outside: [
        outsideRow({ id: 'start', title: 'Start here', seenAt: new Date().toISOString() }),
        outsideRow({ id: 'wait', title: 'Waiting parent', needsYou: true, waitingReason: 'text' }),
        outsideRow({ id: 'child', title: 'Waiting child', parentId: 'wait', needsYou: true, waitingReason: 'approval' }),
      ],
    })
    const thread = vi.spyOn(bridge.sessions, 'thread')
    const clearNotices = vi.spyOn(bridge.sessions, 'clearNotices')
    render(<App bridge={bridge} />)
    await heading('Start here')
    const transcript = screen.getByRole('region', { name: 'Session transcript' })
    expect(previous().nextElementSibling).toBe(transcript)
    expect(next().previousElementSibling).toBe(transcript)
    expect(next()).toHaveAccessibleName('Next session: Waiting child')
    fireEvent.mouseEnter(next())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Waiting child')
    fireEvent.mouseLeave(next())

    act(() => next().focus())
    fireEvent.click(next(), { detail: 0 })
    await heading('Waiting child')
    expect(next()).toHaveFocus()
    expect(next()).toHaveAccessibleName('Next session: Waiting parent')
    expect(previous()).toHaveAccessibleName('Previous session: Start here')
    expect(thread).toHaveBeenCalledWith({ type: 'outside', id: 'child' }, { opened: true })
    expect(clearNotices).toHaveBeenCalledWith({ type: 'outside', id: 'child' })

    fireEvent.click(next(), { detail: 1 })
    await heading('Waiting parent')
    expect(next()).toHaveAccessibleName('Next session: Start here')
    expect(history().getByRole('button', { name: 'Navigate forward' })).toBeDisabled()
    fireEvent.click(history().getByRole('button', { name: 'Navigate back' }))
    await heading('Waiting child')
    expect(history().getByRole('button', { name: 'Navigate forward' })).toBeEnabled()
    fireEvent.click(history().getByRole('button', { name: 'Navigate forward' }))
    await heading('Waiting parent')
    fireEvent.click(screen.getByRole('tab', { name: 'Home' }))
    await screen.findByRole('region', { name: 'Needs you' })
    expect(screen.queryByRole('button', { name: /^(Previous|Next) session:/ })).not.toBeInTheDocument()
  })

  it('keeps an opening that marks output seen in place and removes a session marked done while browsing', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString()
    const seen = new Date().toISOString()
    const bridge = createFixtureBridge({
      settings: { 'ui.selected': 'session:outside:start' },
      outside: [
        outsideRow({ id: 'start', title: 'Start here', seenAt: seen }),
        outsideRow({ id: 'working', title: 'Still working', lastTurn: 'in_progress', processRunning: true }),
      ],
      runs: [run({ id: 'finished', provider: 'claude', title: 'New output', hasOutput: true, lastEventAt: recent })],
    })
    const markSeen = vi.spyOn(bridge.runs, 'markSeen')
    render(<App bridge={bridge} />)
    await heading('Start here')
    expect(next()).toHaveAccessibleName('Next session: New output')
    fireEvent.click(next())
    await heading('New output')
    await waitFor(() => expect(markSeen).toHaveBeenCalledWith('finished'))
    expect((await bridge.sessions.list())[0]?.seenAt).not.toBeNull()
    expect(next()).toHaveAccessibleName('Next session: Still working')
    fireEvent.click(next())
    await heading('Still working')
    expect(previous()).toHaveAccessibleName('Previous session: New output')
    fireEvent.click(previous())
    await heading('New output')
    await act(async () => { await bridge.outside.setDone('working', true) })
    expect(next()).toHaveAccessibleName('Next session: Start here')
    expect(previous()).toHaveAccessibleName('Previous session: Start here')
    fireEvent.click(previous())
    await heading('Start here')
    await act(async () => { await bridge.sessions.setDone('finished', true) })
    expect(screen.queryByRole('button', { name: /^(Previous|Next) session:/ })).not.toBeInTheDocument()
  })

  it('continues through unresolved waits and returns to remaining waiting work after approval', async () => {
    const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString()
    const bridge = createFixtureBridge({
      settings: { 'ui.selected': 'session:outside:start' },
      outside: [
        outsideRow({ id: 'start', title: 'Idle start', lastActivityAt: at(10), seenAt: at(0) }),
        outsideRow({ id: 'wait-b', title: 'Waiting B', lastActivityAt: at(20), needsYou: true }),
        outsideRow({ id: 'idle-c', title: 'Idle C', lastActivityAt: at(30), seenAt: at(0) }),
      ],
      runs: [run({ id: 'wait-a', provider: 'claude', title: 'Waiting A', lastEventAt: at(5), status: 'running' })],
      pending: [{
        id: 'a-approval', runId: 'wait-a', providerRequestId: 'a', kind: 'approval', state: 'open',
        prompt: { tool_name: 'Bash', input: { command: 'git status' } },
      }],
    })
    render(<App bridge={bridge} />)
    await heading('Idle start')
    expect(next()).toHaveAccessibleName('Next session: Waiting A')
    fireEvent.click(next())
    await heading('Waiting A')
    fireEvent.click(next())
    await heading('Waiting B')
    expect(next()).toHaveAccessibleName('Next session: Idle C')
    fireEvent.click(previous())
    await heading('Waiting A')

    fireEvent.click(within(await screen.findByRole('group', { name: 'Needs you' })).getByRole('button', { name: 'Allow' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Needs you' })).not.toBeInTheDocument())
    expect(await bridge.sessions.list()).toMatchObject([{ id: 'wait-a', needsYou: false, lastTurn: 'in_progress' }])
    await waitFor(() => expect(next()).toHaveAccessibleName('Next session: Waiting B'))
    fireEvent.click(next())
    await heading('Waiting B')
    expect(previous()).toHaveAccessibleName('Previous session: Waiting A')
    fireEvent.click(previous())
    await heading('Waiting A')
    expect(next()).toHaveAccessibleName('Next session: Waiting B')
  })

  it('hands off keyboard focus once and leaves the reply focused when targets reappear', async () => {
    const done = new Date().toISOString()
    const bridge = createFixtureBridge({
      settings: { 'ui.selected': 'session:outside:start' },
      outside: [
        outsideRow({ id: 'start', title: 'Idle start' }),
        outsideRow({ id: 'a', title: 'Session A', folder: '/work/project' }),
        outsideRow({ id: 'b', title: 'Session B', markedDoneAt: done, lastActivityAt: new Date(Date.now() - 60_000).toISOString() }),
      ],
    })
    render(<App bridge={bridge} />)
    await heading('Idle start')
    act(() => next().focus())
    fireEvent.click(next(), { detail: 0 })
    await heading('Session A')
    expect(next()).toHaveFocus()

    const reply = screen.getByRole('combobox', { name: 'Message' })
    act(() => reply.focus())
    await act(async () => { await bridge.outside.setDone('start', true) })
    expect(screen.queryByRole('button', { name: /^Next session:/ })).not.toBeInTheDocument()
    expect(reply).toHaveFocus()
    await act(async () => { await bridge.outside.setDone('b', false) })
    expect(next()).toHaveAccessibleName('Next session: Session B')
    expect(reply).toHaveFocus()
  })
})
