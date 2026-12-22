import { watch } from 'node:fs'
import { expect, vi } from 'vitest'
import { watchFixture } from './watchFixture'

// Import before the module under test so the spy sees its subscription.
// Observe real fixture writes with watchFixture. Native folder watches can fail with EMFILE
// before the first write. Keep the subscription options, listener and close path under test.
vi.mock('node:fs', async (actual) => {
  const fs = await actual<typeof import('node:fs')>()
  const { EventEmitter } = await import('node:events')
  const watch = vi.fn((dir: string, _options: unknown, listener: (event: string, name: string) => void) => {
    fs.statSync(dir) // Preserve the missing-folder error.
    const folder = new EventEmitter()
    folder.on('change', listener)
    return Object.assign(folder, { close: () => { folder.emit('close') } })
  })
  return { ...fs, watch }
})

export function observeFixture(dir: string, relativePath: string, recursive = false) {
  const spy = vi.mocked(watch)
  const index = spy.mock.calls.findIndex(([path]) => path === dir)
  expect(spy).toHaveBeenCalledWith(dir, recursive ? { recursive, persistent: false } : { persistent: false }, expect.any(Function))
  const result = spy.mock.results[index]!
  if (result.type !== 'return') throw new Error('Expected an open folder watcher', { cause: result.value })
  const folder = result.value
  const fixture = watchFixture(relativePath)(dir, () => folder.emit('change', 'rename', relativePath))
  folder.once('close', fixture.close)
  folder.once('error', fixture.close)
}
