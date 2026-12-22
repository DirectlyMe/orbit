import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useSessionSettings } from '../../src/renderer/state/useSessionSettings'
import type { ClaudeProjectSessionChangeResult, ClaudeProjectSessionSettings } from '../../src/shared/claudeProjects'
import type { OrbitBridge } from '../../src/shared/types'

const REF = { projectId: 'chan_a', threadId: 'cmsg_t' }
const OLD: ClaudeProjectSessionSettings = { model: 'claude-opus-5-5', effort: 'low', answeredBy: null }
const NEW: ClaudeProjectSessionSettings = { model: 'claude-sonnet-5-5', effort: 'high', answeredBy: null }

function deferred<T>() {
  let resolve: (v: T) => void = () => {}
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function setup() {
  const reads: ReturnType<typeof deferred<ClaudeProjectSessionSettings>>[] = []
  const changes: { change: unknown; answer: ReturnType<typeof deferred<ClaudeProjectSessionChangeResult>> }[] = []
  const claudeProjects = {
    sessionSettings: vi.fn(() => {
      const d = deferred<ClaudeProjectSessionSettings>()
      reads.push(d)
      return d.promise
    }),
    changeSession: vi.fn((_ref: unknown, change: unknown) => {
      const answer = deferred<ClaudeProjectSessionChangeResult>()
      changes.push({ change, answer })
      return answer.promise
    }),
  }
  const bridge = { claudeProjects } as unknown as Required<Pick<OrbitBridge, 'claudeProjects'>>
  const hook = renderHook(() => useSessionSettings(bridge, REF))
  return { hook, reads, changes, claudeProjects }
}

describe('useSessionSettings', () => {
  it('drops a late poll started during a successful change', async () => {
    vi.useFakeTimers()
    try {
      const { hook, reads, changes } = setup()
      await act(async () => reads[0].resolve(OLD))
      let done!: Promise<void>
      act(() => void (done = hook.result.current.change({ effort: 'high' })))
      await act(async () => void vi.advanceTimersByTime(60_000))
      expect(reads).toHaveLength(2)
      await act(async () => {
        changes[0].answer.resolve({ ok: true, settings: NEW })
        await done
      })
      await act(async () => reads[1].resolve(OLD))
      expect(hook.result.current.settings).toEqual(NEW)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a read that started before a pick, so it cannot undo the pick', async () => {
    const { hook, reads, changes } = setup()
    await waitFor(() => expect(reads).toHaveLength(1))
    let done: Promise<void> = Promise.resolve()
    act(() => void (done = hook.result.current.change({ effort: 'high' })))
    await waitFor(() => expect(changes).toHaveLength(1))
    await act(async () => {
      changes[0].answer.resolve({ ok: true, settings: NEW })
      await done
    })
    await act(async () => reads[0].resolve(OLD))
    expect(hook.result.current.settings).toEqual(NEW)
  })

  it("shows only the newest pick's answer, and a failed pick puts back the last answer", async () => {
    const { hook, reads, changes } = setup()
    await waitFor(() => expect(reads).toHaveLength(1))
    await act(async () => reads[0].resolve(OLD))
    let first: Promise<void> = Promise.resolve()
    let second: Promise<void> = Promise.resolve()
    act(() => {
      first = hook.result.current.change({ model: 'claude-sonnet-5-5' })
      second = hook.result.current.change({ effort: 'high' })
    })
    const both = { ...OLD, model: 'claude-sonnet-5-5', effort: 'high' }
    expect(hook.result.current.settings).toEqual(both)
    await waitFor(() => expect(changes).toHaveLength(2))
    await act(async () => {
      changes[0].answer.resolve({ ok: true, settings: { ...OLD, model: 'claude-sonnet-5-5' } })
      await first
    })
    expect(hook.result.current.settings).toEqual(both)
    await act(async () => {
      changes[1].answer.resolve({ ok: false, error: 'No.' })
      await expect(second).rejects.toThrow('No.')
    })
    expect(hook.result.current.settings).toEqual({ ...OLD, model: 'claude-sonnet-5-5' })
  })

  it('takes a refused pick off at once, keeping a later pick still under way', async () => {
    const { hook, reads, changes } = setup()
    await waitFor(() => expect(reads).toHaveLength(1))
    await act(async () => reads[0].resolve(OLD))
    let first: Promise<void> = Promise.resolve()
    act(() => {
      first = hook.result.current.change({ model: 'claude-sonnet-5-5' })
      void hook.result.current.change({ effort: 'high' })
    })
    await waitFor(() => expect(changes).toHaveLength(2))
    await act(async () => {
      changes[0].answer.resolve({ ok: false, error: 'Not on this plan.' })
      await expect(first).rejects.toThrow('Not on this plan.')
    })
    expect(hook.result.current.settings).toEqual({ ...OLD, effort: 'high' })
  })
})
