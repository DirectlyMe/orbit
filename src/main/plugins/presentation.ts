import { crc32, inflateSync } from 'node:zlib'
import { isRecord } from '../../shared/guards'

const MAX_DETAILS_BYTES = 32 * 1024
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_DIMENSION = 2048
const MAX_PIXELS = 2 * 1024 * 1024
const MAX_GIF_FRAMES = 60
const MAX_GIF_PIXELS = 16 * 1024 * 1024
const UTF8 = new TextDecoder('utf-8', { fatal: true })
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const PNG_DEPTHS: Readonly<Partial<Record<number, readonly number[]>>> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
}
const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const PNG_ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
] as const
// Only admit known uncompressed ancillary data. Compressed metadata and APNG chunks are outside the preview format.
const PNG_ANCILLARY_SIZES = new Map([['cHRM', 32], ['gAMA', 4], ['sRGB', 1], ['pHYs', 9]])
const GIF_LOOP_APPLICATIONS = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0'])
const PLAIN_TEXT_EXCLUSIONS = /[<>\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\p{Cs}]/u

type PreviewFile = 'preview.png' | 'preview.gif'
type PluginDetails = { summary: string; description: string; preview?: PreviewFile }
type PluginPresentation = { details?: PluginDetails; preview?: string }

function plainText(value: unknown, field: 'summary' | 'description', limit: number) {
  const normalized = typeof value === 'string' ? value.replace(/\r\n/g, '\n') : ''
  const text = normalized.trim()
  if (!text || PLAIN_TEXT_EXCLUSIONS.test(normalized) || (field === 'summary' && text.includes('\n')) || [...text].length > limit) {
    throw new Error(`Invalid plugin details ${field}`)
  }
  return text
}

export function readPluginPresentation(files: ReadonlyMap<string, Buffer>): PluginPresentation {
  const bytes = files.get('orbit-details.json')
  if (!bytes) return {}
  if (bytes.length === 0 || bytes.length > MAX_DETAILS_BYTES) throw new Error('Plugin details exceed the 32 KiB size limit or are empty')
  let value: unknown
  try {
    value = JSON.parse(UTF8.decode(bytes))
  } catch {
    throw new Error('Plugin details must be UTF-8 JSON')
  }
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'summary' && key !== 'description' && key !== 'preview')) {
    throw new Error('Invalid plugin details fields')
  }
  const summary = plainText(value.summary, 'summary', 140)
  const description = plainText(value.description, 'description', 2000)
  const name = value.preview
  if (name === undefined) return { details: { summary, description } }
  if (name !== 'preview.png' && name !== 'preview.gif') throw new Error('Invalid plugin details preview filename')
  const image = files.get(name)
  if (!image?.length || image.length > MAX_PREVIEW_BYTES) throw new Error('Plugin preview is missing, empty or exceeds 2 MiB')
  if (name === 'preview.png') validatePng(image)
  else validateGif(image)
  const mime = name === 'preview.png' ? 'image/png' : 'image/gif'
  return { details: { summary, description, preview: name }, preview: `data:${mime};base64,${image.toString('base64')}` }
}

function requireRaster(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid plugin preview raster')
}

function checkDimensions(width: number, height: number) {
  if (width === 0 || height === 0 || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
    throw new Error('Plugin preview exceeds its raster dimension limits or has zero dimensions')
  }
}

function paeth(left: number, above: number, upperLeft: number) {
  const estimate = left + above - upperLeft
  const leftDistance = Math.abs(estimate - left)
  const aboveDistance = Math.abs(estimate - above)
  const diagonalDistance = Math.abs(estimate - upperLeft)
  if (leftDistance <= aboveDistance && leftDistance <= diagonalDistance) return left
  return aboveDistance <= diagonalDistance ? above : upperLeft
}

function validatePngRows(compressed: Buffer, width: number, height: number, color: number, depth: number, interlaced: boolean, palette: number) {
  const passes = (interlaced ? PNG_ADAM7 : [[0, 0, 1, 1]]).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx)
    const rows = Math.ceil((height - y) / dy)
    return { columns, rows, stride: Math.ceil(columns * PNG_CHANNELS[color] * depth / 8) }
  }).filter(({ columns, rows }) => columns > 0 && rows > 0)
  const size = passes.reduce((total, { rows, stride }) => total + rows * (stride + 1), 0)
  let decoded: Buffer
  try {
    // Node returns the engine with info enabled, but its declarations only expose the default return type.
    const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: size }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    requireRaster(engine.bytesWritten === compressed.length && buffer.length === size)
    decoded = buffer
  } catch {
    throw new Error('Invalid plugin preview PNG image data')
  }
  let offset = 0
  for (const { columns, rows, stride } of passes) {
    let previous: Buffer | undefined
    for (let row = 0; row < rows; row++) {
      const filter = decoded[offset++]
      requireRaster(filter <= 4)
      if (color === 3 && palette < 2 ** depth) {
        const pixels = decoded.subarray(offset, offset + stride)
        // Indexed color needs unfiltering when the bit depth can encode indices outside the palette.
        for (let byte = 0; byte < stride; byte++) {
          const left = pixels[byte - 1] ?? 0
          const above = previous?.[byte] ?? 0
          const upperLeft = previous?.[byte - 1] ?? 0
          switch (filter) {
            case 1:
              pixels[byte] += left
              break
            case 2:
              pixels[byte] += above
              break
            case 3:
              pixels[byte] += (left + above) >>> 1
              break
            case 4:
              pixels[byte] += paeth(left, above, upperLeft)
              break
          }
        }
        const mask = (1 << depth) - 1
        for (let column = 0; column < columns; column++) {
          const bit = column * depth
          requireRaster(((pixels[bit >>> 3] >>> (8 - depth - (bit & 7))) & mask) < palette)
        }
        previous = pixels
      }
      offset += stride
    }
  }
}

function validatePng(bytes: Buffer) {
  requireRaster(bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.length >= 33)
  requireRaster(bytes.readUInt32BE(8) === 13 && bytes.toString('latin1', 12, 16) === 'IHDR')
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  checkDimensions(width, height)
  const [depth, color, compression, filter, interlace] = bytes.subarray(24, 29)
  requireRaster(PNG_DEPTHS[color]?.includes(depth) && compression === 0 && filter === 0 && interlace <= 1)
  requireRaster(crc32(bytes.subarray(12, 29)) === bytes.readUInt32BE(29))

  let offset = 33
  let palette = 0
  const seen = new Set<string>()
  const imageData: Buffer[] = []
  for (let chunks = 1; chunks < 1024 && offset + 12 <= bytes.length; chunks++) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 8 + length
    requireRaster(end + 4 <= bytes.length)
    const name = bytes.toString('latin1', offset + 4, offset + 8)
    requireRaster(crc32(bytes.subarray(offset + 4, end)) === bytes.readUInt32BE(end))
    const data = bytes.subarray(offset + 8, end)
    offset = end + 4

    if (name === 'IDAT') {
      imageData.push(data)
      continue
    }
    if (name === 'IEND') {
      requireRaster(length === 0 && offset === bytes.length && imageData.length > 0 && (color !== 3 || palette > 0))
      validatePngRows(Buffer.concat(imageData), width, height, color, depth, interlace === 1, palette)
      return
    }
    requireRaster(imageData.length === 0 && !seen.has(name))
    seen.add(name)
    if (name === 'PLTE') {
      requireRaster(color !== 0 && color !== 4 && !seen.has('tRNS') && length >= 3 && length % 3 === 0 && length <= 768)
      palette = length / 3
      requireRaster(color !== 3 || palette <= 2 ** depth)
    } else if (name === 'tRNS') {
      if (color === 3) {
        requireRaster(length > 0 && length <= palette)
      } else {
        requireRaster((color === 0 && length === 2) || (color === 2 && length === 6))
        for (let sample = 0; sample < length; sample += 2) requireRaster(data.readUInt16BE(sample) < 2 ** depth)
      }
    } else {
      requireRaster(PNG_ANCILLARY_SIZES.get(name) === length)
      requireRaster(name === 'pHYs' || palette === 0)
      if (name === 'gAMA') requireRaster(data.readUInt32BE(0) > 0)
      if (name === 'sRGB') requireRaster(data[0] <= 3)
      if (name === 'pHYs') requireRaster(data[8] <= 1)
    }
  }
  throw new Error('Invalid plugin preview PNG chunk sequence')
}

function skipGifBlocks(bytes: Buffer, offset: number) {
  while (offset < bytes.length) {
    const length = bytes[offset++]
    if (length === 0) return offset
    offset += length
  }
  throw new Error('Invalid plugin preview GIF sub-blocks')
}

function validateGifImage(bytes: Buffer, offset: number, expectedPixels: number, colors: number) {
  const minimum = bytes[offset++]
  requireRaster(minimum >= 2 && minimum <= 8)
  const clear = 1 << minimum
  const end = clear + 1
  const lengths = new Uint16Array(4096)
  lengths.fill(1, 0, clear)
  let width = minimum + 1
  let next = end + 1
  let previous = 0
  let pixels = 0
  let remaining = 0
  let bits = 0
  let value = 0
  let first = true
  while (offset < bytes.length || bits >= width) {
    while (bits < width) {
      if (remaining === 0) {
        remaining = bytes[offset++]
        requireRaster(remaining > 0 && offset + remaining <= bytes.length)
      }
      value |= bytes[offset++] << bits
      remaining--
      bits += 8
    }
    const code = value & ((1 << width) - 1)
    value >>>= width
    bits -= width
    requireRaster(!first || code === clear)
    first = false
    if (code === clear) {
      width = minimum + 1
      next = end + 1
      previous = 0
      continue
    }
    if (code === end) {
      requireRaster(pixels === expectedPixels && remaining === 0 && bytes[offset] === 0)
      return offset + 1
    }
    requireRaster(code < next || (code === next && previous > 0))
    if (code < clear) requireRaster(code < colors)
    const length = code === next ? previous + 1 : lengths[code]
    pixels += length
    requireRaster(pixels <= expectedPixels)
    // Every dictionary entry concatenates previously validated strings. Their lengths suffice to bound output.
    if (previous > 0 && next < lengths.length) {
      lengths[next++] = previous + 1
      if (next === 1 << width && width < 12) width++
    }
    previous = length
  }
  throw new Error('Invalid plugin preview GIF image data')
}

function gifColors(flags: number) {
  return flags & 0x80 ? 2 << (flags & 7) : 0
}

function validateGif(bytes: Buffer) {
  const signature = bytes.toString('latin1', 0, 6)
  requireRaster(bytes.length >= 13 && (signature === 'GIF87a' || signature === 'GIF89a'))
  const width = bytes.readUInt16LE(6)
  const height = bytes.readUInt16LE(8)
  checkDimensions(width, height)
  const globalColors = gifColors(bytes[10])
  requireRaster(!globalColors || bytes[11] < globalColors)
  let offset = 13 + globalColors * 3
  let frames = 0
  let loop = false
  let graphicControl = false
  let transparentIndex: number | undefined
  while (offset < bytes.length) {
    const marker = bytes[offset++]
    if (marker === 0x3b) {
      requireRaster(offset === bytes.length && frames > 0 && !graphicControl)
      return
    }
    if (marker === 0x21) {
      requireRaster(signature === 'GIF89a')
      const extension = bytes[offset++]
      if (extension === 0xf9) {
        const flags = bytes[offset + 1]
        requireRaster(!graphicControl && bytes[offset] === 4 && (flags & 0xe0) === 0 && ((flags >>> 2) & 7) <= 3 && bytes[offset + 5] === 0)
        graphicControl = true
        transparentIndex = flags & 1 ? bytes[offset + 4] : undefined
        offset += 6
      } else if (extension === 0xff) {
        requireRaster(!loop && frames === 0 && bytes[offset] === 11 && GIF_LOOP_APPLICATIONS.has(bytes.toString('latin1', offset + 1, offset + 12)))
        requireRaster(bytes[offset + 12] === 3 && bytes[offset + 13] === 1 && bytes[offset + 16] === 0)
        loop = true
        offset += 17
      } else {
        requireRaster(extension === 0xfe)
        offset = skipGifBlocks(bytes, offset)
      }
      continue
    }
    requireRaster(marker === 0x2c && offset + 9 <= bytes.length)
    const left = bytes.readUInt16LE(offset)
    const top = bytes.readUInt16LE(offset + 2)
    const frameWidth = bytes.readUInt16LE(offset + 4)
    const frameHeight = bytes.readUInt16LE(offset + 6)
    const flags = bytes[offset + 8]
    requireRaster(frameWidth > 0 && frameHeight > 0 && left + frameWidth <= width && top + frameHeight <= height && (flags & 0x18) === 0)
    const localColors = gifColors(flags)
    const colors = localColors || globalColors
    requireRaster(colors > 0 && (transparentIndex === undefined || transparentIndex < colors))
    frames++
    if (frames > MAX_GIF_FRAMES || frames * width * height > MAX_GIF_PIXELS) throw new Error('Plugin preview GIF exceeds its frame limits')
    offset = validateGifImage(bytes, offset + 9 + localColors * 3, frameWidth * frameHeight, colors)
    graphicControl = false
    transparentIndex = undefined
  }
  throw new Error('Invalid plugin preview GIF block sequence')
}
