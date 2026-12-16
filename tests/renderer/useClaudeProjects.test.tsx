import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useClaudeProjects } from '../../src/renderer/state/useClaudeProjects'
import type { ClaudeProject, ClaudeProjectsStatus } from '../../src/shared/claudeProjects'
import type { ChangeEvent } from '../../src/shared/types'

const project = (over: Partial<ClaudeProject>): ClaudeProject => ({
  id: 'chan_a',
  name: 'Ship billing',
  topic: null,
  archivedAt: null,
  lastActivityAt: '2026-12-16T10:00:00Z',
  hasUnread: true,
  coordinatorSessionId: null,
  ...over,
})

/** A bridge whose status is `status`, re-read when `change()` fires a Claude Projects event. */
function bridge(first: ClaudeProjectsStatus) {
  let status = first
  const listeners = new Set<(e: ChangeEvent) => void>()
  return {
    set(next: ClaudeProjectsStatus) {
      status = next
      for (const l of listeners) l({ kind: 'claudeProjects' } as ChangeEvent)
    },
    onChange: (l: (e: ChangeEvent) => void) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    claudeProjects: {
      status: vi.fn(async () => status),
      refresh: vi.fn(),
      watch: vi.fn(async () => {}),
      unwatch: vi.fn(async () => {}),
      conversation: vi.fn(),
    },
  }
}

describe('useClaudeProjects', () => {
  it('reads a conversation opened in Orbit as seen on its card, until something newer comes', async () => {
    const b = bridge({ state: 'ready', projects: [project({})], threads: [] })
    const { result, rerender } = renderHook(({ viewing }) => useClaudeProjects(b, true, viewing), { initialProps: { viewing: null as string | null } })
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.rows[0]!.seenAt).toBeNull()
    rerender({ viewing: 'claudeai:chan_a' })
    await waitFor(() => expect(result.current.rows[0]!.seenAt).toBe('2026-12-16T10:00:00Z'))
    rerender({ viewing: null })
    expect(result.current.rows[0]!.seenAt).toBe('2026-12-16T10:00:00Z')
    b.set({ state: 'ready', projects: [project({ lastActivityAt: '2026-12-16T11:00:00Z' })], threads: [] })
    await waitFor(() => expect(result.current.rows[0]!.lastActivityAt).toBe('2026-12-16T11:00:00Z'))
    expect(result.current.rows[0]!.seenAt).toBeNull()
  })
})
