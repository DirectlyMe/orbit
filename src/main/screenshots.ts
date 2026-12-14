import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Clipboard } from 'electron'
import { IMAGE_TOO_LARGE, MAX_IMAGE_BYTES } from '../shared/attachments'
import { readImageFile } from './localImages'
import { mapLimited } from './skills/common'

/** Only materialize the PNG when the user clicks, and never fall through to another clipboard format. */
export async function clipboardImage(clipboard: Clipboard): Promise<ArrayBuffer> {
  const item = (await clipboard.read()).find((item) => item.types.includes('image/png'))
  if (!item) throw new Error('The clipboard no longer contains an image.')
  const image = await item.getType('image/png')
  if (image.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
  return image.arrayBuffer()
}

// macOS's default screenshot name with either clock format and an optional duplicate number.
const screenshot = /^Screenshot \d{4}-\d\d-\d\d at \d{1,2}\.\d\d\.\d\d(?:\s[AP]M)?(?: \(\d+\))?\.png$/i

/** Called only by Paste last screenshot. The renderer never supplies a path. */
export async function lastScreenshot(desktop: string): Promise<ArrayBuffer> {
  try {
    const files = await readdir(desktop, { withFileTypes: true })
    const shots = files.filter((entry) => entry.isFile() && screenshot.test(entry.name))
    if (!shots.length) throw new Error('No screenshots found on your Desktop.')

    // Clock changes can reverse even the dates in the names. Use creation time for edited shots
    // and the earlier modification time for shots copied back to the Desktop.
    const captures = await mapLimited(shots, 8, async ({ name }) => {
      const path = join(desktop, name)
      const file = await lstat(path)
      if (!file.isFile()) throw new Error('That screenshot is no longer available.')
      return { path, size: file.size, time: Math.min(file.birthtimeMs || file.mtimeMs, file.mtimeMs) }
    })
    const last = captures.reduce((a, b) => a.time >= b.time ? a : b)
    if (last.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE)
    const data = await readImageFile(last.path, MAX_IMAGE_BYTES)
    if (!data || data.length !== last.size || !data.length) throw new Error('The screenshot changed while reading it. Try again.')
    return Uint8Array.from(data).buffer
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES') {
      throw new Error('Allow Orbit to access your Desktop in System Settings → Privacy & Security → Files and Folders.')
    }
    if (code) throw new Error('Could not read the last screenshot on your Desktop.')
    throw err
  }
}
