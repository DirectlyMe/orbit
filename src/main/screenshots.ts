import { constants, watch, type FSWatcher } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Clipboard } from 'electron'
import { IMAGE_TOO_LARGE, MAX_IMAGE_BYTES } from '../shared/attachments'
import { todayLocal } from '../shared/dates'
import { SCREENSHOT_LIFETIME, type DesktopShot } from '../shared/types'

/** Only materialize the PNG when the user clicks, and never fall through to another clipboard format. */
export async function clipboardImage(clipboard: Clipboard): Promise<ArrayBuffer> {
  const item = (await clipboard.read()).find((item) => item.types.includes('image/png'))
  if (!item) throw new Error('The clipboard no longer contains an image.')
  const image = await item.getType('image/png')
  if (image.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
  return image.arrayBuffer()
}

// The standard macOS name, including a narrow space before AM/PM and a possible duplicate number.
const screenshot = /^Screenshot (\d{4}-\d\d-\d\d) at \d{1,2}\.\d\d\.\d\d(?:\s[AP]M)?(?: \(\d+\))?\.png$/i
const gone = 'That screenshot is no longer available.'

/** Desktop access is opt-in. Only names and file metadata are checked until a click. */
export class DesktopScreenshots {
  private watcher?: FSWatcher
  private version = 0
  private last: DesktopShot | null = null
  constructor(private folder: string, private changed: () => void) {}

  stop() {
    this.version++
    this.watcher?.close()
    this.watcher = undefined
    this.last = null
  }

  async latest(now = Date.now()): Promise<DesktopShot | null> {
    const version = ++this.version
    const names = await readdir(this.folder)
    if (version !== this.version) return null
    // Watch is best effort. Even if the system runs out of watches, a refocus still offers the latest capture.
    if (!this.watcher) {
      try {
        const watcher = watch(this.folder, { persistent: false }, (_, name) => {
          if (!name || screenshot.test(name)) this.changed()
        })
        this.watcher = watcher
        watcher.on('error', () => {
          watcher.close()
          if (this.watcher === watcher) this.watcher = undefined
        })
      } catch {
        // Try again on focus.
      }
    }
    // A Desktop can hold years of captures. Stat only today's names and yesterday's just after midnight.
    const today = todayLocal(now)
    const start = todayLocal(now - SCREENSHOT_LIFETIME)
    let latest: DesktopShot | null = null
    for (const name of names) {
      if (version !== this.version) return null
      const day = screenshot.exec(name)?.[1]
      if (!day || (day !== today && day !== start)) continue
      const file = await lstat(join(this.folder, name)).catch(() => null)
      if (!file?.isFile() || !file.size || file.mtimeMs >= now + 1 || file.mtimeMs <= now - SCREENSHOT_LIFETIME) continue
      if (!latest || file.mtimeMs > latest.modified) latest = { name, modified: file.mtimeMs }
    }
    if (version !== this.version) return null
    this.last = latest
    return latest
  }

  async read(name: unknown): Promise<ArrayBuffer> {
    // No renderer-supplied paths. Open the offered file itself, never a replacement link.
    const shot = this.last
    if (!shot || name !== shot.name || Date.now() - shot.modified >= SCREENSHOT_LIFETIME) throw new Error(gone)
    const file = await open(join(this.folder, shot.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
    if (!file) throw new Error(gone)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.mtimeMs !== shot.modified) throw new Error(gone)
      if (stat.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
      const bytes = new ArrayBuffer(stat.size)
      const { bytesRead } = await file.read(new Uint8Array(bytes))
      if (bytesRead !== stat.size) throw new Error(gone)
      return bytes
    } finally {
      await file.close()
    }
  }
}
