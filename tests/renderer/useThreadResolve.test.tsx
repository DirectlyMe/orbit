import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESOLVE_NOTICE_MS, useThreadResolve } from '../../src/renderer/state/useThreadResolve'
import type { ClaudeProjectResolveResult } from '../../src/shared/claudeProjects'
import { deferred } from '../deferred'
import type { OrbitBridge } from '../../src/shared/types'

const REF = { projectId: 'chan_a', threadId: 'cmsg_t' }
const RESOLVED = { text: 'Thread resolved', undoLabel: 'Undo', undoneText: 'Thread reopened' }

const listing = (status: string, projectId = REF.projectId) => ({
  state: 'ready', threads: [{ id: REF.threadId, projectId, status }],
})

function bridge() {
  const resolve = vi.fn<NonNullable<OrbitBridge['claudeProjects']>['resolve']>()
  const status = vi.fn().mockImplementation(async () => listing(resolve.mock.calls.at(-1)?.[1] ? 'resolved' : 'idle'))
  return { resolve, status, claudeProjects: { resolve, status } as unknown as NonNullable<OrbitBridge['claudeProjects']> }
}

afterEach(() => vi.useRealTimers())

describe('useThreadResolve', () => {
  it("says claude.ai's notice, and its Undo reopens the thread and says so in claude.ai's words", async () => {
    const b = bridge()
    b.resolve.mockResolvedValueOnce({ ok: true, notice: RESOLVED }).mockResolvedValueOnce({ ok: true, notice: { ...RESOLVED, text: 'Thread reopened' } })
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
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
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    expect(result.current.notice).toEqual({ projectId: 'chan_a', text: 'claude.ai did not allow it.', failed: true })
    expect(b.status).not.toHaveBeenCalled()
    await act(async () => void vi.advanceTimersByTime(RESOLVE_NOTICE_MS * 2))
    expect(result.current.notice).not.toBeNull()
  })

  it('lets a notice that went well go after a while', async () => {
    vi.useFakeTimers()
    const b = bridge()
    b.resolve.mockResolvedValueOnce({ ok: true, notice: RESOLVED })
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    expect(result.current.busy).toBe(false)
    const undo = result.current.notice!.undo!.run
    await act(async () => void vi.advanceTimersByTime(RESOLVE_NOTICE_MS))
    expect(result.current.notice).toBeNull()
    await act(async () => undo())
    expect(b.resolve).toHaveBeenCalledTimes(1)
  })

  it('ignores a dismissed notice callback even after another action succeeds', async () => {
    const b = bridge()
    b.resolve.mockResolvedValue({ ok: true, notice: RESOLVED })
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    const undo = result.current.notice!.undo!.run
    act(() => result.current.dismiss())
    await act(async () => result.current.change(REF, false))
    await act(async () => undo())
    expect(b.resolve.mock.calls).toEqual([[REF, true], [REF, false]])
  })

  it('ignores a completion from an earlier binding while a new action is pending', async () => {
    const b = bridge()
    const old = deferred<ClaudeProjectResolveResult>()
    const fresh = deferred<ClaudeProjectResolveResult>()
    b.resolve.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const { result, rerender } = renderHook(({ session }) => useThreadResolve(b, () => session), {
      initialProps: { session: 'session-a' },
    })
    act(() => result.current.change(REF, true))
    rerender({ session: 'session-b' })
    act(() => result.current.change(REF, false))
    await act(async () => old.resolve({ ok: true, notice: RESOLVED }))
    expect(result.current.notice).toBeNull()
    expect(result.current.busy).toBe(true)
    await act(async () => fresh.resolve({ ok: false, error: 'Thread unavailable.' }))
    expect(result.current.notice).toMatchObject({ text: 'Thread unavailable.', failed: true })
  })

  it.each([
    ['request timeout', { ok: false, error: 'No confirmation', statusCode: 408 }],
    ['server error', { ok: false, error: 'Timeout', statusCode: 502 }],
    ['ambiguous response', { ok: false, error: 'No reply', unsure: true }],
    ['malformed success', { ok: true, notice: { text: 'Done' } }],
    ['missing acknowledgement', null],
  ] as const)('confirms a %s only through a fresh read, without replay or Undo', async (_, response) => {
    const b = bridge()
    b.resolve.mockResolvedValue(response as ClaudeProjectResolveResult)
    const later = deferred()
    b.status.mockImplementationOnce(async () => { await later.promise; return listing('resolved') })
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    expect(result.current.busy).toBe(true)
    expect(result.current.notice).toBeNull()
    act(() => result.current.change(REF, false))
    await act(async () => later.resolve())
    expect(result.current.notice).toEqual({ projectId: REF.projectId, text: 'Thread resolved', failed: false })
    expect(b.resolve).toHaveBeenCalledOnce()
    expect(b.status).toHaveBeenCalledOnce()
  })

  it.each([
    ['contradictory', listing('idle'), true],
    ['another project', listing('resolved', 'chan_b'), true],
    ['unreadable', undefined, true],
    ['missing', { state: 'ready', threads: [] }, false],
    ['archived', listing('archived'), false],
    ['unknown', listing('unknown'), false],
  ] as const)('withholds success and Undo for a %s readback', async (_, status, resolved) => {
    const b = bridge()
    b.resolve.mockResolvedValue({ ok: true, notice: RESOLVED })
    b.status.mockResolvedValue(status)
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, resolved))
    expect(result.current.notice).toEqual({ projectId: REF.projectId, text: 'Could not confirm the thread change.', failed: true })
    expect(b.resolve).toHaveBeenCalledOnce()
  })

  it('skips Undo when the thread has already been reopened elsewhere', async () => {
    const b = bridge()
    b.resolve.mockResolvedValue({ ok: true, notice: RESOLVED })
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    b.status.mockResolvedValueOnce(listing('idle'))
    await act(async () => result.current.notice!.undo!.run())
    expect(result.current.notice?.text).toContain('Undo was skipped')
    expect(b.resolve).toHaveBeenCalledOnce()
  })

  it('drops a delayed readback if access changes before it settles', async () => {
    const b = bridge()
    const pending = deferred<ReturnType<typeof listing>>()
    b.resolve.mockResolvedValue({ ok: true, notice: RESOLVED })
    b.status.mockReturnValueOnce(pending.promise)
    const { result, rerender } = renderHook(({ session }) => useThreadResolve(b, () => session), {
      initialProps: { session: 'session-a' },
    })
    await act(async () => result.current.change(REF, true))
    expect(b.status).toHaveBeenCalledOnce()
    rerender({ session: 'session-b' })
    await act(async () => pending.resolve(listing('resolved')))
    expect(result.current.notice).toBeNull()
    expect(result.current.busy).toBe(false)
  })

  it('reports an unknown outcome if the bridge rejects and offers no Undo', async () => {
    const b = bridge()
    b.resolve.mockRejectedValue(new Error('Bridge disconnected.'))
    b.status.mockRejectedValue(new Error('Listing unavailable.'))
    const { result } = renderHook(() => useThreadResolve(b, () => 'session-a'))
    await act(async () => result.current.change(REF, true))
    expect(result.current.notice).toEqual({
      projectId: REF.projectId,
      text: 'Could not confirm the thread change. Bridge disconnected.',
      failed: true,
    })
    expect(b.resolve).toHaveBeenCalledTimes(1)
  })
})
