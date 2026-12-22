import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProjectReadQueue } from '../../src/shared/projectReadQueue'
import { deferred } from '../deferred'

describe('createProjectReadQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('limits overlapping batches to four distinct reads and starts them in order', async () => {
    const queue = createProjectReadQueue()
    const reads = Array.from({ length: 32 }, () => deferred<number>())
    const started: number[] = []
    const run = (index: number) => queue.run(`project-${index}`, () => {
      started.push(index)
      return reads[index].promise
    })
    const first = reads.slice(0, 16).map((_, index) => run(index))
    await Promise.resolve()
    const second = reads.slice(16).map((_, index) => run(index + 16))
    const results = [...first, ...second]
    const otherRead = vi.fn(async () => -1)
    const activeDuplicate = queue.run('project-0', otherRead)
    const waitingDuplicate = queue.run('project-16', otherRead)
    expect(activeDuplicate).toBe(results[0])
    expect(waitingDuplicate).toBe(results[16])

    for (let index = 0; index < reads.length; index++) {
      await Promise.resolve()
      expect(started).toEqual(reads.slice(0, index + 4).map((_, next) => next))
      reads[index].resolve(index)
      await expect(results[index]).resolves.toBe(index)
    }

    expect(otherRead).toHaveBeenCalledTimes(0)
    await expect(queue.run('project-0', otherRead)).resolves.toBe(-1)
    expect(otherRead).toHaveBeenCalledTimes(1)
  })

  it('drains after both a rejected promise and a synchronous throw', async () => {
    const queue = createProjectReadQueue(1)
    const held = deferred<string>()
    const first = queue.run('a', () => held.promise)
    const throwRead = vi.fn(() => { throw new Error('sync failure') })
    const second = queue.run('b', throwRead)
    const lastRead = vi.fn(async () => 'ok')
    const third = queue.run('c', lastRead)
    const firstFailure = expect(first).rejects.toMatchObject({ message: 'offline', statusCode: 503, retryAfterMs: 15_000 })
    const secondFailure = expect(second).rejects.toMatchObject({ message: 'sync failure', retryAfterMs: 15_000 })
    await Promise.resolve()
    expect(throwRead).toHaveBeenCalledTimes(0)
    expect(lastRead).toHaveBeenCalledTimes(0)

    held.reject({ message: 'offline', statusCode: 503, retryAfterMs: 60_000 })
    await Promise.all([firstFailure, secondFailure])
    await expect(third).resolves.toBe('ok')
    await expect(queue.run('a', lastRead)).rejects.toMatchObject({ statusCode: 503, retryAfterMs: 15_000 })
    await expect(queue.run('b', lastRead)).rejects.toMatchObject({ message: 'sync failure', retryAfterMs: 15_000 })
    expect(lastRead).toHaveBeenCalledTimes(1)
  })

  it('doubles per-key cooldowns to two minutes and clears the streak on success', async () => {
    const queue = createProjectReadQueue()
    const read = vi.fn(async () => { throw new Error('offline') })
    let now = 0

    for (const [index, delay] of [15_000, 30_000, 60_000, 120_000, 120_000].entries()) {
      await expect(queue.run('a', read)).rejects.toMatchObject({ message: 'offline', retryAfterMs: delay })
      vi.setSystemTime(now + delay - 1)
      await expect(queue.run('a', read)).rejects.toMatchObject({ message: 'offline', retryAfterMs: 1 })
      now += delay
      vi.setSystemTime(now)
      await Promise.resolve()
      expect(read).toHaveBeenCalledTimes(index + 1)
      expect(vi.getTimerCount()).toBe(0)
    }

    await expect(queue.run('a', async () => 'recovered')).resolves.toBe('recovered')
    await expect(queue.run('a', read)).rejects.toMatchObject({ retryAfterMs: 15_000 })
  })

  it('uses a longer normalized 429 delay without increasing the next exponential step', async () => {
    const queue = createProjectReadQueue()
    const rateLimited = vi.fn(async () => {
      throw Object.assign(new Error('rate limited'), { statusCode: 429, retryAfterMs: 180_000 })
    })
    const first = queue.run('a', rateLimited)
    await expect(first).rejects.toBeInstanceOf(Error)
    await expect(first).rejects.toMatchObject({ message: 'rate limited', statusCode: 429, retryAfterMs: 180_000 })
    vi.setSystemTime(30_000)
    await expect(queue.run('a', rateLimited)).rejects.toMatchObject({
      message: 'rate limited', statusCode: 429, retryAfterMs: 150_000,
    })
    expect(rateLimited).toHaveBeenCalledTimes(1)
    await expect(queue.run('b', async () => 'independent')).resolves.toBe('independent')

    vi.setSystemTime(180_000)
    const retry = () => Promise.reject({ message: 'rate limited again', statusCode: 429, retryAfterMs: 1_000 })
    await expect(queue.run('a', retry)).rejects.toMatchObject({ statusCode: 429, retryAfterMs: 30_000 })
  })

  it.each(['resolve', 'reject'] as const)('resets active and queued reads and ignores a stale %s', async (settle) => {
    const queue = createProjectReadQueue(1)
    await expect(queue.run('cooling', async () => { throw new Error('offline') })).rejects.toThrow('offline')
    const stale = deferred<string>()
    const oldRead = vi.fn(() => stale.promise)
    const active = queue.run('a', oldRead)
    const queuedRead = vi.fn(async () => 'old queued')
    const queued = queue.run('b', queuedRead)
    const invalidated = [active, queued].map((read) => expect(read).rejects.toThrow('Project read queue reset'))
    await Promise.resolve()
    expect(oldRead).toHaveBeenCalledTimes(1)

    queue.reset()
    await Promise.all(invalidated)

    const current = deferred<string>()
    const currentRead = vi.fn(() => current.promise)
    const fresh = queue.run('a', currentRead)
    const clearedRead = vi.fn(async () => 'cooldown cleared')
    const cleared = queue.run('cooling', clearedRead)
    await Promise.resolve()
    expect(currentRead).toHaveBeenCalledTimes(1)

    if (settle === 'resolve') stale.resolve('old')
    else stale.reject(new Error('old failure'))
    await stale.promise.catch(() => undefined)
    expect(queue.run('a', queuedRead)).toBe(fresh)
    expect(clearedRead).toHaveBeenCalledTimes(0)
    expect(queuedRead).toHaveBeenCalledTimes(0)

    current.resolve('new')
    await expect(fresh).resolves.toBe('new')
    await expect(cleared).resolves.toBe('cooldown cleared')
    await expect(queue.run('a', async () => 'read again')).resolves.toBe('read again')
  })

  it('keeps fresh cooldown state when old reads settle after their replacements', async () => {
    const queue = createProjectReadQueue(2)
    const oldSuccess = deferred<string>()
    const oldFailure = deferred<string>()
    const invalidated = [
      queue.run('a', () => oldSuccess.promise),
      queue.run('b', () => oldFailure.promise),
    ].map((read) => expect(read).rejects.toThrow('Project read queue reset'))
    await Promise.resolve()
    queue.reset()
    await Promise.all(invalidated)

    const freshFailure = async () => { throw new Error('fresh failure') }
    const freshSuccess = async () => 'fresh success'
    await expect(queue.run('a', freshFailure)).rejects.toThrow('fresh failure')
    await expect(queue.run('b', freshSuccess)).resolves.toBe('fresh success')

    oldSuccess.resolve('stale success')
    oldFailure.reject(new Error('stale failure'))
    await Promise.allSettled([oldSuccess.promise, oldFailure.promise])
    await expect(queue.run('a', freshSuccess)).rejects.toMatchObject({ message: 'fresh failure', retryAfterMs: 15_000 })
    await expect(queue.run('b', freshSuccess)).resolves.toBe('fresh success')
  })
})
