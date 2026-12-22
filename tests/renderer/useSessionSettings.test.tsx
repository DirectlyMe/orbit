import { act, renderHook } from '@testing-library/react'
import type { ContextType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectSessionAccess, useSessionSettings } from '../../src/renderer/state/useSessionSettings'
import type { ClaudeProjectSessionSettings, ClaudeProjectsStatus } from '../../src/shared/claudeProjects'
import type { OrbitBridge } from '../../src/shared/types'
import { deferred } from '../deferred'

const REF = { projectId: 'chan_a', threadId: 'cmsg_t' }
const OLD: ClaudeProjectSessionSettings = { model: 'claude-opus-5-5', effort: 'low', answeredBy: null }
const HIGH = { ...OLD, effort: 'high' }
const SONNET = { ...OLD, model: 'claude-sonnet-5-5' }
const BAD_GATEWAY = { ok: false, statusCode: 502, error: 'Bad gateway.' }

function setup(access: ContextType<typeof ProjectSessionAccess> = null) {
  const reads: ReturnType<typeof deferred<unknown>>[] = []
  const writes: ReturnType<typeof deferred<unknown>>[] = []
  const claudeProjects = {
    status: vi.fn<() => Promise<ClaudeProjectsStatus>>(),
    sessionSettings: vi.fn(() => {
      const read = deferred<unknown>()
      reads.push(read)
      return read.promise
    }),
    changeSession: vi.fn(() => {
      const write = deferred<unknown>()
      writes.push(write)
      return write.promise
    }),
  }
  const bridge = { claudeProjects } as unknown as Required<Pick<OrbitBridge, 'claudeProjects'>>
  const hook = renderHook(({ conversation }) => useSessionSettings(bridge, conversation), {
    initialProps: { conversation: REF },
    wrapper: ({ children }) => <ProjectSessionAccess.Provider value={access}>{children}</ProjectSessionAccess.Provider>,
  })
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
      writes[1].resolve({ ok: false, statusCode: 403, error: 'Effort unavailable.' })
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
    expect(claudeProjects.sessionSettings.mock.calls).toHaveLength(1)
  })

  it.each([
    ['missing settings', { ok: true, settings: null }],
    ['malformed settings', { ok: true, settings: { ...HIGH, model: 42 } }],
    ['a malformed response', undefined],
    ['contradictory settings', { ok: true, settings: SONNET }],
    ['an unsure response', { ok: false, statusCode: 403, error: 'No answer.', unsure: true }],
    ['a 502 response', BAD_GATEWAY],
    ['a thrown error', new Error('Bridge disconnected.')],
  ])('confirms a pick with one fresh read after %s', async (_label, response) => {
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let done!: Promise<void>
    await act(async () => { done = result.current.change({ effort: 'high' }) })
    await act(async () => {
      if (response instanceof Error) writes[0].reject(response)
      else writes[0].resolve(response)
    })
    expect(result.current.settings).toEqual(HIGH)
    expect(claudeProjects.sessionSettings.mock.calls).toHaveLength(2)
    expect(claudeProjects.sessionSettings).toHaveBeenNthCalledWith(2, REF)
    await act(async () => {
      reads[1].resolve(HIGH)
      await done
    })
    expect(result.current.settings).toEqual(HIGH)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
    expect(claudeProjects.sessionSettings.mock.calls).toHaveLength(2)
  })

  it.each([
    ['missing', null, OLD],
    ['missing model', { model: null, effort: 'high', answeredBy: null }, OLD],
    ['malformed', { model: SONNET.model, effort: 'high' }, OLD],
    ['contradictory', SONNET, SONNET],
    ['failed', new Error('Bridge disconnected.'), OLD],
  ])('reports a %s readback after a 502 and displays the last verified settings', async (_label, readBack, shown) => {
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let done!: Promise<void>
    await act(async () => { done = result.current.change({ effort: 'high' }) })
    await act(async () => writes[0].resolve(BAD_GATEWAY))
    expect(claudeProjects.sessionSettings.mock.calls).toHaveLength(2)
    await act(async () => {
      if (readBack instanceof Error) reads[1].reject(readBack)
      else reads[1].resolve(readBack)
      await expect(done).rejects.toThrow('Could not confirm the settings change.')
    })
    expect(result.current.settings).toEqual(shown)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
    expect(claudeProjects.sessionSettings.mock.calls).toHaveLength(2)
  })

  it('keeps the next pick queued until the previous readback settles', async () => {
    const { result, reads, writes, claudeProjects } = setup()
    await act(async () => reads[0].resolve(OLD))
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = result.current.change({ effort: 'high' })
      second = result.current.change({ model: SONNET.model })
    })
    await act(async () => writes[0].resolve(BAD_GATEWAY))
    expect(reads).toHaveLength(2)
    expect(claudeProjects.changeSession.mock.calls).toEqual([[REF, { effort: 'high' }]])
    await act(async () => {
      reads[1].resolve(HIGH)
      await first
    })
    expect(result.current.settings).toEqual({ ...SONNET, effort: 'high' })
    expect(claudeProjects.changeSession.mock.calls).toEqual([[REF, { effort: 'high' }], [REF, { model: SONNET.model }]])
    const longContext = { ...HIGH, model: SONNET.model + '[1m]' }
    await act(async () => {
      writes[1].resolve({ ok: true, settings: longContext })
      await second
    })
    expect(result.current.settings).toEqual(longContext)
    expect(reads).toHaveLength(2)
  })

  it('rejects matching readback and skips queued picks if the session binding changes', async () => {
    const bound: ClaudeProjectsStatus = { state: 'ready', projects: [], threads: [] }
    const replacement: ClaudeProjectsStatus = { ...bound }
    const checking = deferred<ClaudeProjectsStatus>()
    const { result, reads, writes, claudeProjects } = setup({ writable: true, matches: (status) => status === bound })
    claudeProjects.status.mockResolvedValueOnce(bound).mockReturnValueOnce(checking.promise)
    await act(async () => reads[0].resolve(OLD))
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = result.current.change({ effort: 'high' })
      second = result.current.change({ model: SONNET.model })
    })
    await act(async () => writes[0].resolve(BAD_GATEWAY))
    expect(claudeProjects.status).toHaveBeenCalledTimes(1)
    await act(async () => reads[1].resolve(HIGH))
    expect(claudeProjects.status).toHaveBeenCalledTimes(2)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
    await act(async () => {
      checking.resolve(replacement)
      await Promise.all([
        expect(first).rejects.toThrow('Could not confirm the settings change.'),
        expect(second).rejects.toThrow('The settings change was skipped'),
      ])
    })
    expect(result.current.settings).toEqual(OLD)
    expect(claudeProjects.changeSession).toHaveBeenCalledTimes(1)
    expect(claudeProjects.status).toHaveBeenCalledTimes(2)
    expect(reads).toHaveLength(2)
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
