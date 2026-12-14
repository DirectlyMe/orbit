// @vitest-environment node
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Clipboard } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clipboardImage, DesktopScreenshots } from '../../src/main/screenshots'
import { IMAGE_TOO_LARGE, MAX_IMAGE_BYTES } from '../../src/shared/attachments'

it('reads only the PNG on click, and refuses a clipboard that changed to text or an oversized image', async () => {
  const getType = vi.fn(async () => new Blob(['image']))
  const item = { types: ['text/plain'], getType }
  const clipboard = { read: async () => [item] } as unknown as Clipboard
  await expect(clipboardImage(clipboard)).rejects.toThrow('no longer')
  expect(getType).not.toHaveBeenCalled()
  item.types.push('image/png')
  expect(Buffer.from(await clipboardImage(clipboard)).toString()).toBe('image')
  expect(getType).toHaveBeenCalledWith('image/png')
  getType.mockResolvedValue(new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)]))
  await expect(clipboardImage(clipboard)).rejects.toThrow(IMAGE_TOO_LARGE)
})

let folder: string
let shots: DesktopScreenshots
const now = new Date(2026, 11, 14, 0, 4).getTime()
const first = 'Screenshot 2026-12-13 at 11.59.00 PM.png'
const last = 'Screenshot 2026-12-14 at 00.03.58.png'
function save(name: string, seconds: number) {
  const path = join(folder, name)
  writeFileSync(path, name)
  utimesSync(path, now / 1000, now / 1000 - seconds)
}
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orbit-shots-'))
  shots = new DesktopScreenshots(folder, () => {})
})
afterEach(() => {
  shots.stop()
  rmSync(folder, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('offers the newest recent capture across midnight and ignores unrelated files, links and old captures', async () => {
  save(first, 300)
  save('photo.png', 1)
  save('Screenshot 2026-12-13 at 11.50.00 PM.png', 840)
  symlinkSync(join(folder, 'photo.png'), join(folder, last))
  expect((await shots.latest(now))?.name).toBe(first)
  unlinkSync(join(folder, last))
  save(last, 2)
  expect((await shots.latest(now))?.name).toBe(last)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  await expect(shots.read(first)).rejects.toThrow('no longer')
  await expect(shots.read('../photo.png')).rejects.toThrow('no longer')
  expect(Buffer.from(await shots.read(last)).toString()).toBe(last)
  expect(await shots.latest(now + 600_000)).toBeNull()
})

it('refuses a file replaced by a link after the offer or after switching the feature off', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  save(last, 2)
  await shots.latest(now)
  unlinkSync(join(folder, last))
  save('other.png', 2)
  symlinkSync(join(folder, 'other.png'), join(folder, last))
  await expect(shots.read(last)).rejects.toThrow('no longer')
  shots.stop()
  await expect(shots.read(last)).rejects.toThrow('no longer')
})
