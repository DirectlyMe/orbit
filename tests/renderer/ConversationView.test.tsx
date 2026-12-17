import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ThreadItem } from '../../src/shared/thread'
import { ReadOnlyConversationView } from '../../src/renderer/thread/ConversationView'
import { mergeById, type ConversationPage } from '../../src/shared/pages'

const said = (id: string, text: string, kind: 'user' | 'assistant' = 'assistant'): ThreadItem => ({ kind, id, text, at: null })

/** A reader of pages by cursor (null: the newest), each call recorded; it knows nothing of claude.ai. */
function reader(pages: Record<string, ConversationPage<ThreadItem>>) {
  const calls: (string | null)[] = []
  const read = vi.fn(async (cursor: string | null) => {
    calls.push(cursor)
    return structuredClone(pages[cursor ?? 'newest']!)
  })
  return { read, calls }
}

const shown = () => within(screen.getByRole('list', { name: 'Thread' })).getAllByRole('listitem').map((li) => li.textContent)

describe('ReadOnlyConversationView', () => {
  it("shows a caller's reader's items, reads back a page at a time, and offers no box, no claude.ai and no actions", async () => {
    const { read, calls } = reader({
      newest: { messages: [said('c', 'Third'), said('d', 'Fourth')], earlier: 'p1' },
      p1: { messages: [said('a', 'Do the survey', 'user'), said('b', 'Second')], earlier: null },
    })
    const bridge = { openLink: vi.fn(async () => {}) }
    render(<ReadOnlyConversationView bridge={bridge} read={read} title="Survey the readers" meta="A subagent of Fix login" note={<p>Read only</p>} />)
    expect(await screen.findByText('Fourth')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Survey the readers' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }))
    expect(await screen.findByText('Do the survey')).toBeInTheDocument()
    expect(shown()).toEqual([expect.stringContaining('Do the survey'), 'Second', 'Third', 'Fourth'])
    expect(calls).toEqual([null, 'p1'])
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull()
    expect(screen.queryByText(/claude\.ai/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Open/ })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Read only')).toBeInTheDocument()
  })

  it('says why a read failed, with Try again and no way out it was not given', async () => {
    const read = vi.fn(async () => {
      throw new Error('Could not read it.')
    })
    render(<ReadOnlyConversationView bridge={{ openLink: vi.fn() }} read={read} title="A" meta="B" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read it.')
    expect(screen.getByRole('alert')).not.toHaveTextContent('claude.ai')
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('mergeById', () => {
  it('keeps the order read, takes a newer copy in place, adds new ones after, and returns the same list when nothing changed', () => {
    const older = [said('a', 'A'), said('b', 'B')]
    expect(mergeById(older, [said('b', 'B')])).toBe(older)
    expect(mergeById(older, [said('b', 'B2'), said('c', 'C')]).map((i) => (i.kind === 'assistant' ? i.text : ''))).toEqual(['A', 'B2', 'C'])
  })
})

describe('ReadOnlyConversationView with another reader', () => {
  it('starts over when its reader changes, showing nothing the last one read', async () => {
    const a = reader({ newest: { messages: [said('a1', 'From A')], earlier: null } })
    const b = reader({ newest: { messages: [said('b1', 'From B')], earlier: null } })
    const bridge = { openLink: vi.fn(async () => {}) }
    const { rerender } = render(<ReadOnlyConversationView bridge={bridge} read={a.read} title="A" meta="m" />)
    expect(await screen.findByText('From A')).toBeInTheDocument()
    rerender(<ReadOnlyConversationView bridge={bridge} read={b.read} title="B" meta="m" />)
    expect(await screen.findByText('From B')).toBeInTheDocument()
    expect(screen.queryByText('From A')).toBeNull()
  })
})
