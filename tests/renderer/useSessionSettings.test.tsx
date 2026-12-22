import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSessionSettings } from '../../src/renderer/state/useSessionSettings'
import type { ClaudeProjectSessionChangeResult, ClaudeProjectSessionSettings } from '../../src/shared/claudeProjects'
import type { OrbitBridge } from '../../src/shared/types'
import { deferred } from '../deferred'

const REF = { projectId: 'chan_a', threadId: 'cmsg_t' }
const OLD: ClaudeProjectSessionSettings = { model: 'claude-opus-5-5', effort: 'low', answeredBy: null }
const HIGH = { ...OLD, effort: 'high' }
const SONNET = { ...OLD, model: 'claude-sonnet-5-5' }

function setup() {
  const reads: ReturnType<typeof deferred<ClaudeProjectSessionSettings>>[] = []
  const writes: ReturnType<typeof deferred<ClaudeProjectSessionChangeResult>>[] = []
  const claudeProjects = {
    sessionSettings: vi.fn(() => {
      const read = deferred<ClaudeProjectSessionSettings>()
      reads.push(read)
      return read.promise
    }),
    changeSession: vi.fn(() => {
      const write = deferred<ClaudeProjectSessionChangeResult>()
      writes.push(write)
      return write.promise
    }),
  }
  const bridge = { claudeProjects } as unknown as Required<Pick<OrbitBridge, 'claudeProjects'>>
  const hook = renderHook(({ conversation }) => useSessionSettings(bridge, conversation), { initialProps: { conversation: REF } })
  return { ...hook, reads, writes, claudeProjects }
}

afterEach(() => vi.useRealTimers())

describe('useSessionSettings', () => {
  it.each(['before a pick', 'during a pick', 'after a pick'] as const)('discards stale reads %s', async (timing) => {
    vi.useFakeTimers()
    const { result, reads, writes } = setup()
    if (timing !== 'before a pick') await act(async () => reads[0].resolve(OLD))
    let done!: Promise<void>
    await act(async () => { done = result.current.change({ effort: 'high' }) })
    if (timing !== 'before a pick') await act(async () => void vi.advanceTimersByTime(60_000))
    const stale = reads.at(-1)!
    if (timing === 'during a pick') {
      await act(async () => stale.resolve(SONNET))
      expect(result.current.settings).toEqual(HIGH)
    }
    await act(async () => {
      writes[0].resolve({ ok: true, settings: HIGH })
      await done
    })
    if (timing !== 'during a pick') await act(async () => stale.resolve(OLD))
    expect(result.current.settings).toEqual(HIGH)
  })

  it('dispatches rapid picks in order, showing each immediately and rolling back only the refused pick', async () => {
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let first!: Promise<void>
    let second!: Promise<void>
    let third!: Promise<void>
    await act(async () => {
      first = result.current.change({ model: SONNET.model })
      second = result.current.change({ effort: 'high' })
      third = result.current.change({ effort: 'max' })
    })
    expect(result.current.settings).toEqual({ ...SONNET, effort: 'max' })
    expect(claudeProjects.changeSession.mock.calls).toEqual([[REF, { model: SONNET.model }]])
    await act(async () => {
      writes[0].resolve({ ok: true, settings: SONNET })
      await first
    })
    expect(result.current.settings).toEqual({ ...SONNET, effort: 'max' })
    expect(claudeProjects.changeSession.mock.calls[1]).toEqual([REF, { effort: 'high' }])
    await act(async () => {
      writes[1].resolve({ ok: false, error: 'Effort unavailable.' })
      await expect(second).rejects.toThrow('Effort unavailable.')
    })
    expect(result.current.settings).toEqual({ ...SONNET, effort: 'max' })
    expect(claudeProjects.changeSession.mock.calls[2]).toEqual([REF, { effort: 'max' }])
    await act(async () => {
      writes[2].resolve({ ok: true, settings: { ...SONNET, effort: 'max' } })
      await third
    })
    expect(result.current.settings).toEqual({ ...SONNET, effort: 'max' })
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(3)
  })

  it('says when an accepted pick is unconfirmed and reconciles on the next poll', async () => {
    vi.useFakeTimers()
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let done!: Promise<void>
    await act(async () => { done = result.current.change({ effort: 'high' }) })
    await act(async () => {
      writes[0].resolve({ ok: true, settings: null })
      await expect(done).rejects.toThrow('unconfirmed')
    })
    expect(result.current.settings).toEqual(HIGH)
    await act(async () => void vi.advanceTimersByTime(60_000))
    await act(async () => reads[1].resolve(OLD))
    expect(result.current.settings).toEqual(OLD)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
  })

  it.each(['contradictory', 'rejected'] as const)('reports a %s confirmation without retrying', async (kind) => {
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let done!: Promise<void>
    await act(async () => { done = result.current.change({ effort: 'high' }) })
    await act(async () => {
      if (kind === 'contradictory') writes[0].resolve({ ok: true, settings: SONNET })
      else writes[0].reject(new Error('Bridge disconnected.'))
      await expect(done).rejects.toThrow(kind === 'contradictory' ? /different setting/ : /Could not confirm.*Bridge disconnected/)
    })
    expect(result.current.settings).toEqual(kind === 'contradictory' ? SONNET : OLD)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
  })

  it('drops queued picks and late answers after switching conversations', async () => {
    const { result, rerender, reads, writes, claudeProjects } = setup()
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = result.current.change({ effort: 'high' })
      second = result.current.change({ effort: 'max' })
    })
    rerender({ conversation: { ...REF, threadId: 'cmsg_other' } })
    await act(async () => reads[1].resolve(SONNET))
    await act(async () => {
      reads[0].resolve(OLD)
      writes[0].resolve({ ok: true, settings: HIGH })
      await Promise.all([first, second])
    })
    expect(result.current.settings).toEqual(SONNET)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
  })
})
