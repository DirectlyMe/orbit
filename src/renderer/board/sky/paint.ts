import { colorBytes } from '../../theme/core'

export type Brush = CanvasRenderingContext2D
export type Color = number[]
export const turn = Math.PI * 2
export const clamp = (x: number) => Math.max(0, Math.min(1, x))
export const smooth = (x: number) => x * x * (3 - 2 * x)
export const mix = (a: Color, b: Color, t: number) => a.map((v, i) => v + (b[i] - v) * t)
export const rgba = (color: Color, alpha = 1) => `rgba(${color.join(',')},${alpha})`

export function palette(light: boolean) {
  const style = getComputedStyle(document.body)
  const read = (key: string, fallback: Color) => colorBytes(style.getPropertyValue(key).trim())?.slice(0, 3) ?? fallback
  const gold = read('--status-needs-you', light ? [156, 79, 0] : [251, 191, 36])
  return {
    light,
    sun: light ? mix(gold, [110, 47, 12], 0.51) : mix(gold, [255, 223, 189], 0.79),
    ink: read('--fg-primary', light ? [20, 20, 20] : [223, 223, 223]),
    ice: read('--fg-accent-blue', [51, 156, 255]),
    plum: read('--fg-accent-lilac', [180, 156, 255]),
    base: read('--bg-base', light ? [255, 255, 255] : [24, 24, 24]),
  }
}
export type Palette = ReturnType<typeof palette>

export function surface(width: number, height = width) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas.getContext('2d')!
}

export function dot(g: Brush, x: number, y: number, r: number, color: string | CanvasGradient) {
  g.fillStyle = color
  g.beginPath()
  g.arc(x, y, r, 0, turn)
  g.fill()
}

export function random(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

// Repeatable value noise shared by the dust lanes, the photosphere and the planet maps.
let table: Float32Array | undefined
function noise(x: number, y: number) {
  const values = (table ??= Float32Array.from({ length: 65536 }, random(92381)))
  const a = Math.floor(x),
    b = Math.floor(y),
    u = smooth(x - a),
    v = smooth(y - b),
    k = a + b * 256
  const row = (i: number) => values[i & 65535] * (1 - u) + values[(i + 1) & 65535] * u
  return row(k) * (1 - v) + row(k + 256) * v
}

export function cloud(x: number, y: number) {
  let n = 0,
    weight = 0.5
  for (let i = 0; i < 7; i++) {
    n += weight * noise(x, y)
    weight *= 0.53
    x = x * 2.08 + 23
    y = y * 2.08 + 31
  }
  return n
}
