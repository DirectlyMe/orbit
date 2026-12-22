import { act, renderHook, waitFor } from '@testing-library/react'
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
      artifacts: vi.fn(),
      send: vi.fn(),
      resolve: vi.fn(),
      sessionSettings: vi.fn(),
      changeSession: vi.fn(),
    },
  }
}

describe('useClaudeProjects', () => {
  it('stays off without subscribing on a desktop bridge that has no Projects capability', async () => {
    const desktop = { onChange: vi.fn() }
    const { result } = renderHook(() => useClaudeProjects(desktop, true))
    await waitFor(() => expect(result.current.status).toEqual({ state: 'off' }))
    expect(result.current.rows).toEqual([])
    expect(desktop.onChange).not.toHaveBeenCalled()
  })

  it('reads a conversation shown in Orbit as seen on its card up to when it was read, until something newer comes', async () => {
    const b = bridge({ state: 'ready', projects: [project({})], threads: [] })
    const { result } = renderHook(() => useClaudeProjects(b, true))
    // Shown before the board listed it: it counts once the row comes.
    act(() => result.current.markSeen('claudeai:chan_a', '2026-12-16T09:00:00Z'))
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    // Read before the card's activity: not seen.
    expect(result.current.rows[0]!.seenAt).toBeNull()
    act(() => result.current.markSeen('claudeai:chan_a', '2026-12-16T10:00:00Z'))
    expect(result.current.rows[0]!.seenAt).toBe('2026-12-16T10:00:00Z')
    b.set({ state: 'ready', projects: [project({ lastActivityAt: '2026-12-16T11:00:00Z' })], threads: [] })
    await waitFor(() => expect(result.current.rows[0]!.lastActivityAt).toBe('2026-12-16T11:00:00Z'))
    expect(result.current.rows[0]!.seenAt).toBeNull()
  })
})
