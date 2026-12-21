// @vitest-environment node
import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { MAX_ARCHIVE_ENTRIES, MAX_ENTRY_PATH, MAX_EXPANDED_BYTES, readPluginArchive } from '../../../src/main/plugins/archive'
import { MAX_ARCHIVE_BYTES } from '../../../src/main/plugins/github'
import { sampleFiles, zipFiles } from './releaseFixture'

const details = { summary: 'Find your saved views', description: 'Open the view.\n\nChoose a saved item.' }

function presentationArchive(value: unknown, entries: Record<string, Buffer> = {}) {
  return readPluginArchive(zipFiles({ ...sampleFiles(), 'orbit-details.json': JSON.stringify(value), ...entries }, true), 'v1.0.0')
}

function pngChunk(name: string, data: Buffer = Buffer.alloc(0)) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(name, 4, 'ascii')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

function png({
  width = 1, height = 1, color = 6, depth = 8, interlace = 0, chunks = [],
  compressed = deflateSync(Buffer.from([0, 255, 0, 0, 255])),
}: {
  width?: number; height?: number; color?: number; depth?: number; interlace?: number
  chunks?: Buffer[]; compressed?: Buffer
} = {}) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = depth
  header[9] = color
  header[12] = interlace
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    ...chunks, pngChunk('IDAT', compressed), pngChunk('IEND'),
  ])
}

function gif({
  width = 1, height = 1, frames = 1, frameWidth = 1, pixels = Buffer.from([0x44, 0x01]),
}: { width?: number; height?: number; frames?: number; frameWidth?: number; pixels?: Buffer } = {}) {
  const screen = Buffer.alloc(7)
  screen.writeUInt16LE(width)
  screen.writeUInt16LE(height, 2)
  screen[4] = 0x80
  const frame = Buffer.from([0x2c, 0, 0, 0, 0, frameWidth, 0, 1, 0, 0, 2, pixels.length])
  const control = Buffer.from('21f9040105000000', 'hex')
  const loop = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0])])
  const table = Buffer.from([0, 0, 0, 255, 255, 255])
  return Buffer.concat([
    Buffer.from('GIF89a'), screen, table, loop,
    ...Array.from({ length: frames }, () => Buffer.concat([control, frame, pixels, Buffer.from([0])])),
    Buffer.from([0x3b]),
  ])
}

describe('plugin ZIP validation', () => {
  it('reads the standalone manifest and the selected view', async () => {
    const files = sampleFiles('1.1.0', { view: 'views/start.js' })
    const result = await readPluginArchive(zipFiles({ 'manifest.json': files['manifest.json'], 'views/start.js': files['view.js'] }), 'v1.1.0')
    expect(result.manifest.version).toBe('1.1.0')
    expect(result.code.toString()).toContain('Session shortcut 1.1.0')
    expect(Object.keys(result)).toEqual(['manifest', 'code'])
  })

  it('binds a scoped tag to both the manifest ID and the complete stable version', async () => {
    const archive = zipFiles(sampleFiles('1.0.0', { id: 'tools-v2' }))
    for (const tag of ['tools-v2-v1.0.0', 'v1.0.0', '1.0.0']) {
      await expect(readPluginArchive(archive, tag)).resolves.toMatchObject({ manifest: { id: 'tools-v2' } })
    }
    for (const tag of ['other-v1.0.0', 'tools-v2-v1.0.1', 'tools-v2-1.0.0', 'tools-v2-v1.0.0-beta']) {
      await expect(readPluginArchive(archive, tag)).rejects.toThrow('GitHub tag')
    }
  })

  it('rejects mismatched tags, incompatible API, missing views and duplicate normalized names', async () => {
    await expect(readPluginArchive(zipFiles(sampleFiles()), 'v2.0.0')).rejects.toThrow('match the GitHub tag')
    await expect(readPluginArchive(zipFiles(sampleFiles('1.0.0', { orbitApi: '^2.0.0' })), 'v1.0.0')).rejects.toThrow('Unsupported')
    await expect(readPluginArchive(zipFiles(sampleFiles('1.0.0', { view: 'missing.js' })), 'v1.0.0')).rejects.toThrow('view entry')
    await expect(readPluginArchive(zipFiles({ ...sampleFiles(), 'VIEW.js': 'duplicate' }), 'v1.0.0')).rejects.toThrow('Duplicate')
  })

  it('rejects symbolic links and invalid archive paths', async () => {
    const files = sampleFiles()
    await expect(readPluginArchive(zipFiles(files, false, { 'extra.js': 'view.js' }), 'v1.0.0')).rejects.toThrow('only regular files')
    await expect(readPluginArchive(zipFiles({ ...files, 'bad name.js': 'x' }), 'v1.0.0')).rejects.toThrow('Unsafe')
  })

  it('enforces compressed, expanded, entry count and path limits', async () => {
    const files = sampleFiles()
    const size = Buffer.byteLength(files['manifest.json']) + Buffer.byteLength(files['view.js'])
    await expect(readPluginArchive(Buffer.alloc(MAX_ARCHIVE_BYTES + 1), 'v1.0.0')).rejects.toThrow('compressed size')
    await expect(readPluginArchive(zipFiles({ ...files, 'extra.txt': Buffer.alloc(MAX_EXPANDED_BYTES - size) }, true), 'v1.0.0')).resolves.toBeTruthy()
    await expect(readPluginArchive(zipFiles({ ...files, 'extra.txt': Buffer.alloc(MAX_EXPANDED_BYTES - size + 1) }, true), 'v1.0.0')).rejects.toThrow('expanded size')
    const entries = Object.fromEntries(Array.from({ length: MAX_ARCHIVE_ENTRIES - 2 }, (_, index) => [`entry-${index}`, '']))
    await expect(readPluginArchive(zipFiles({ ...files, ...entries, ['a'.repeat(MAX_ENTRY_PATH)]: 'x' }), 'v1.0.0')).rejects.toThrow('too many entries')
    await expect(readPluginArchive(zipFiles({ ...files, ...entries }), 'v1.0.0')).resolves.toBeTruthy()
    await expect(readPluginArchive(zipFiles({ ...files, ['a'.repeat(MAX_ENTRY_PATH)]: 'x' }), 'v1.0.0')).resolves.toBeTruthy()
    await expect(readPluginArchive(zipFiles({ ...files, ['a'.repeat(MAX_ENTRY_PATH + 1)]: 'x' }), 'v1.0.0')).rejects.toThrow('Unsafe')
  })
})

describe('plugin ZIP presentation', () => {
  it('returns trimmed plain text with LF paragraph breaks and optional fields omitted', async () => {
    const result = await presentationArchive({ summary: '  Find your saved views  ', description: ' Open the view.\r\n\r\nChoose a saved item. ' })
    expect(result.details).toEqual(details)
    expect(result).not.toHaveProperty('preview')
    expect(result.code.toString()).toContain('Session shortcut 1.0.0')
  })

  it('accepts the inclusive text limits as Unicode code points', async () => {
    const boundary = { summary: '📌'.repeat(140), description: 'd'.repeat(2000) }
    await expect(presentationArchive(boundary)).resolves.toHaveProperty('details', boundary)
  })

  it.each([
    ['missing description', { summary: details.summary }],
    ['empty summary', { ...details, summary: '  ' }],
    ['wrong type', { ...details, description: [] }],
    ['overlong summary', { ...details, summary: 's'.repeat(141) }],
    ['overlong description', { ...details, description: 'd'.repeat(2001) }],
    ['multiline summary', { ...details, summary: 'first\nsecond' }],
    ['markup', { ...details, description: '<b>text</b>' }],
    ['control character', { ...details, description: 'text\u0000' }],
    ['lone surrogate', { ...details, summary: '\ud800' }],
    ['unknown field', { ...details, extra: true }],
  ])('rejects metadata with %s', async (_label, value) => {
    await expect(presentationArchive(value)).rejects.toThrow('Invalid plugin details')
  })

  it.each([
    ['oversized JSON', Buffer.alloc(32 * 1024 + 1, 32), /32 KiB/],
    ['invalid UTF-8', Buffer.from([0xff]), /UTF-8 JSON/],
    ['invalid JSON', Buffer.from('{'), /UTF-8 JSON/],
  ] as const)('rejects %s', async (_label, bytes, error) => {
    await expect(presentationArchive(details, { 'orbit-details.json': bytes })).rejects.toThrow(error)
  })

  it('ignores presentation-like files unless the exact root metadata references them', async () => {
    const result = await readPluginArchive(zipFiles({
      ...sampleFiles(), 'extra/orbit-details.json': '{', 'Orbit-details.json': '{', 'preview.png': 'unreferenced',
    }), 'v1.0.0')
    expect(Object.keys(result)).toEqual(['manifest', 'code'])
    await expect(presentationArchive(details, { 'preview.png': Buffer.from('unreferenced') })).resolves.not.toHaveProperty('preview')
  })

  it.each([
    ['PNG', 'preview.png', 'image/png', png()],
    ['indexed Adam7 PNG', 'preview.png', 'image/png', png({
      color: 3, depth: 2, interlace: 1,
      chunks: [pngChunk('PLTE', Buffer.alloc(6)), pngChunk('tRNS', Buffer.from([0]))],
      compressed: deflateSync(Buffer.from([4, 0x40])),
    })],
    ['animated GIF', 'preview.gif', 'image/gif', gif({ frames: 2 })],
    ['GIF whose LZW code width grows', 'preview.gif', 'image/gif',
      gif({ width: 4, frameWidth: 4, pixels: Buffer.from([0x44, 0x5c]) })],
  ] as const)('returns the checked %s as a data URI', async (_label, filename, mime, bytes) => {
    const result = await presentationArchive({ ...details, preview: filename }, { [filename]: bytes })
    expect(result.details).toEqual({ ...details, preview: filename })
    expect(result.preview).toBe(`data:${mime};base64,${bytes.toString('base64')}`)
  })

  it.each(['images/preview.png', 'Preview.png', 'preview.svg', 'https://example.invalid/preview.png', null])(
    'rejects the unsupported preview reference %s', async (preview) => {
      await expect(presentationArchive({ ...details, preview })).rejects.toThrow('preview filename')
    },
  )

  it('requires the referenced preview at the exact root name and enforces the byte limit', async () => {
    const metadata = { ...details, preview: 'preview.png' }
    await expect(presentationArchive(metadata, { 'images/preview.png': png() })).rejects.toThrow('missing')
    await expect(presentationArchive(metadata, { 'Preview.png': png() })).rejects.toThrow('missing')
    await expect(presentationArchive(metadata, { 'preview.png': Buffer.alloc(0) })).rejects.toThrow('empty')
    await expect(presentationArchive(metadata, { 'preview.png': Buffer.alloc(2 * 1024 * 1024 + 1) })).rejects.toThrow('2 MiB')
  })

  it.each([
    ['SVG disguised as PNG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['GIF disguised as PNG', gif()],
    ['truncated PNG', png().subarray(0, -1)],
    ['PNG with trailing bytes', Buffer.concat([png(), Buffer.from('extra')])],
    ['PNG with a bad CRC', Buffer.from(png().map((byte, index) => index === 29 ? byte ^ 1 : byte))],
    ['PNG with a zero dimension', png({ width: 0 })],
    ['PNG over the edge limit', png({ width: 2049 })],
    ['PNG over the area limit', png({ width: 2048, height: 1025 })],
    ['APNG animation control', png({ chunks: [pngChunk('acTL', Buffer.alloc(8))] })],
    ['PNG with compressed metadata', png({ chunks: [pngChunk('iCCP', Buffer.from('profile\0\0'))] })],
    ['inflated PNG exceeding the declared scanline size', png({ compressed: deflateSync(Buffer.alloc(4096)) })],
    ['PNG zlib stream with trailing input', png({ compressed: Buffer.concat([deflateSync(Buffer.alloc(5)), Buffer.from([0])]) })],
    ['PNG with an invalid row filter', png({ compressed: deflateSync(Buffer.from([5, 0, 0, 0, 0])) })],
    ['PNG with an out-of-range palette index', png({
      color: 3, depth: 2, chunks: [pngChunk('PLTE', Buffer.alloc(6))], compressed: deflateSync(Buffer.from([0, 0xc0])),
    })],
  ] as const)('rejects %s', async (_label, bytes) => {
    await expect(presentationArchive({ ...details, preview: 'preview.png' }, { 'preview.png': bytes })).rejects.toThrow(/plugin preview/i)
  })

  it.each([
    ['PNG disguised as GIF', png()],
    ['truncated GIF', gif().subarray(0, -1)],
    ['GIF with trailing bytes', Buffer.concat([gif(), Buffer.from('extra')])],
    ['GIF without frames', gif({ frames: 0 })],
    ['GIF frame outside its canvas', gif({ frameWidth: 2 })],
    ['GIF without an LZW end code', gif({ pixels: Buffer.from([0x44, 0x00]) })],
    ['GIF with an out-of-range palette index', gif({ pixels: Buffer.from([0x54, 0x01]) })],
    ['GIF whose LZW stream produces too many pixels', gif({ pixels: Buffer.from([0x84, 0x0b]) })],
  ] as const)('rejects %s', async (_label, bytes) => {
    await expect(presentationArchive({ ...details, preview: 'preview.gif' }, { 'preview.gif': bytes })).rejects.toThrow(/plugin preview/i)
  })

  it('bounds both GIF frame count and cumulative canvas pixels', async () => {
    const archive = (bytes: Buffer) => presentationArchive({ ...details, preview: 'preview.gif' }, { 'preview.gif': bytes })
    await expect(archive(gif({ frames: 60 }))).resolves.toHaveProperty('preview')
    await expect(archive(gif({ frames: 61 }))).rejects.toThrow('frame limits')
    await expect(archive(gif({ width: 1024, height: 1024, frames: 16 }))).resolves.toHaveProperty('preview')
    await expect(archive(gif({ width: 1024, height: 1024, frames: 17 }))).rejects.toThrow('frame limits')
  })
})
