import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESOLVE_NOTICE_MS, useThreadResolve } from '../../src/renderer/state/useThreadResolve'
import type { OrbitBridge } from '../../src/shared/types'

const REF = { projectId: 'chan_a', threadId: 'cmsg_t' }
const RESOLVED = { text: 'Thread resolved', undoLabel: 'Undo', undoneText: 'Thread reopened' }

function bridge() {
  const resolve = vi.fn<NonNullable<OrbitBridge['claudeProjects']>['resolve']>()
  return { resolve, claudeProjects: { resolve } as unknown as NonNullable<OrbitBridge['claudeProjects']> }
}

afterEach(() => vi.useRealTimers())

describe('useThreadResolve', () => {
  it("says claude.ai's notice, and its Undo reopens the thread and says so in claude.ai's words", async () => {
    const b = bridge()
    b.resolve.mockResolvedValueOnce({ ok: true, notice: RESOLVED }).mockResolvedValueOnce({ ok: true, notice: { ...RESOLVED, text: 'Thread reopened' } })
    const { result } = renderHook(() => useThreadResolve(b))
    await act(async () => result.current.change(REF, true))
    expect(result.current.notice).toMatchObject({ text: 'Thread resolved', failed: false, undo: { label: 'Undo' } })
    await act(async () => result.current.notice!.undo!.run())
    expect(b.resolve.mock.calls).toEqual([
      [REF, true],
      [REF, false],
    ])
    // Undone, it says claude.ai's words for that, with no Undo of its own.
    expect(result.current.notice).toEqual({ projectId: 'chan_a', text: 'Thread reopened', failed: false })
  })

  it('says why a change failed, and keeps it until the next change', async () => {
    vi.useFakeTimers()
    const b = bridge()
    b.resolve.mockResolvedValueOnce({ ok: false, error: 'claude.ai did not allow it.' })
    const { result } = renderHook(() => useThreadResolve(b))
    await act(async () => result.current.change(REF, true))
    expect(result.current.notice).toEqual({ projectId: 'chan_a', text: 'claude.ai did not allow it.', failed: true })
    await act(async () => void vi.advanceTimersByTime(RESOLVE_NOTICE_MS * 2))
    expect(result.current.notice).not.toBeNull()
  })

  it('lets a notice that went well go after a while', async () => {
    vi.useFakeTimers()
    const b = bridge()
    b.resolve.mockResolvedValueOnce({ ok: true, notice: RESOLVED })
    const { result } = renderHook(() => useThreadResolve(b))
    await act(async () => result.current.change(REF, true))
    expect(result.current.busy).toBe(false)
    await act(async () => void vi.advanceTimersByTime(RESOLVE_NOTICE_MS))
    expect(result.current.notice).toBeNull()
  })
})
