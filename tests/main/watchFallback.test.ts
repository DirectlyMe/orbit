// @vitest-environment node
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { poll, pollFiles, WATCH_POLL_MS, watchOrFallback } from '../../src/main/watchFallback'

afterEach(() => vi.useRealTimers())

it('switches to file snapshots on a native error, watches only the named file, and disposes both paths', async () => {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'orbit-watch-fallback-'))
  const path = join(dir, 'named')
  const onChange = vi.fn()
  const close = vi.fn()
  let native!: () => void
  let fail!: (error: Error) => void
  const report = vi.fn()
  const watcher = watchOrFallback(
    (change, onError) => { native = change; fail = onError; return { close } },
    onChange,
    change => pollFiles(() => [path], change, report),
  )
  const tick = () => vi.advanceTimersByTimeAsync(WATCH_POLL_MS)
  try {
    await tick()
    expect(onChange).not.toHaveBeenCalled()
    native()
    expect(onChange).toHaveBeenCalledOnce()
    fail(new Error('EMFILE'))
    fail(new Error('EMFILE'))
    native()
    writeFileSync(join(dir, 'ignored'), 'elsewhere')
    await tick()
    expect(onChange).toHaveBeenCalledOnce()
    writeFileSync(path, 'a')
    await tick()
    writeFileSync(path, 'longer')
    await tick()
    const replacement = join(dir, 'replace')
    writeFileSync(replacement, 'longer')
    renameSync(replacement, path)
    await tick()
    unlinkSync(path)
    await tick()
    expect(onChange).toHaveBeenCalledTimes(5)
    expect(report).not.toHaveBeenCalled()
    watcher.close()
    writeFileSync(path, 'after stop')
    await tick()
    expect(onChange).toHaveBeenCalledTimes(5)
    expect(close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    watcher.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('polls after a start failure without overlapping slow reads or scheduling after disposal', async () => {
  vi.useFakeTimers()
  let finish!: () => void
  const read = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const watcher = watchOrFallback(
    () => { throw new Error('EMFILE') },
    () => {},
    () => poll(read, vi.fn()),
  )
  try {
    await vi.advanceTimersByTimeAsync(4 * WATCH_POLL_MS)
    expect(read).toHaveBeenCalledOnce()
    finish()
    await vi.advanceTimersByTimeAsync(WATCH_POLL_MS)
    expect(read).toHaveBeenCalledTimes(2)
    watcher.close()
    finish()
    await vi.advanceTimersByTimeAsync(4 * WATCH_POLL_MS)
    expect(read).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    watcher.close()
  }
})
