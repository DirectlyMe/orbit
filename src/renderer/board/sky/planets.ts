import { clamp, cloud, dot, mix, random, rgba, smooth, surface, turn, type Brush, type Palette } from './paint'

const { cos, sin, sqrt, abs, floor } = Math
const worlds = [
  { kind: 'stone', orbit: 150, start: -0.5, radius: 14, tilt: 0.12, spin: 240 },
  { kind: 'ocean', orbit: 257, start: 1.04, radius: 21, tilt: -0.22, spin: 290 },
  { kind: 'stone', orbit: 321, start: 3.65, radius: 17, tilt: 0.03, spin: 390 },
  { kind: 'gas', orbit: 389, start: 2.7, radius: 40, tilt: -0.052, spin: 440 },
  { kind: 'rings', orbit: 474, start: 0.16, radius: 46, tilt: -0.17, spin: 660 },
  { kind: 'stone', orbit: 652, start: 5.31, radius: 13, tilt: 0.13, spin: 520 },
] as const
type World = (typeof worlds)[number]
export const solarRadius = 1.5 * Math.max(...worlds.map((p) => p.radius))
export const period = (orbit: number) => 480 * (orbit / 150) ** 1.5
export const inclination = 0.3

const textures = new Map<string, Float32Array>()

/** A wrapping latitude/longitude map. Share the storm bands and rock between like planets. */
function* texture(kind: 'gas' | 'ocean' | 'stone') {
  const stored = textures.get(kind)
  if (stored) return stored
  const rand = random(291)
  const values = new Float32Array(256 * 128)
  for (let row = 0; row < 128; row++) {
    if (row % 16 === 0) yield
    for (let col = 0; col < 256; col++) {
      const x = col / 256,
        y = row / 128
      const v = cloud(x * 9, y * 12),
        w = cloud(21 + x * 22, 74 + y * 17)
      const z = y + 0.052 * (v - 0.5) + 0.013 * sin(x * turn * 2) + 0.007 * (w - 0.5)
      const bands = 0.18 * sin(z * 43) + 0.1 * cos(z * 93) + 0.085 * sin(z * 352) + 0.07 * sin(z * 766) + 0.48 * (w - 0.5)
      values[row * 256 + col] = clamp(
        kind === 'gas'
          ? 0.5 + 1.38 * (bands - 0.02)
          : kind === 'ocean'
            ? 0.1 + 0.76 * smooth(clamp((w - 0.446) * 4)) + 0.19 * sin(v * 41)
            : 0.6 * v + 0.36 * w + 0.14 * rand(),
      )
    }
    for (let col = 0; col < 17; col++) {
      const i = row * 256 + col,
        f = smooth(col / 17)
      values[i] = values[i] * f + values[i + 239] * (1 - f)
    }
  }
  textures.set(kind, values)
  return values
}

/** Project the rotating surface onto a sphere. Keep the light facing the sun even as the texture turns. */
function globe({ kind, radius, spin }: World, map: Float32Array, { light, ice, plum, base }: Palette) {
  const n = radius * 3
  const g = surface(n),
    data = g.createImageData(n, n),
    pix = data.data
  const albedo = kind === 'gas' ? [190, 105, 53] : kind === 'rings' ? plum : kind === 'ocean' ? ice : [165, 130, 113]
  const pale = kind === 'ocean' ? [205, 235, 255] : [255, 233, 212],
    shade = mix(base, plum, 0.19)
  let last = -Infinity
  return (t: number, lx: number, ly: number, lz: number) => {
    // At this scale the surface moves less than a design pixel per second.
    if (t - last < 1) return g.canvas
    last = t
    const phase = ((t / spin) % 1) * 256
    for (let i = 0; i < n * n; i++) {
      const x = (((i % n) + 0.5) * 2) / n - 1,
        y = ((floor(i / n) + 0.5) * 2) / n - 1
      if (x * x + y * y >= 1) continue
      const z = sqrt(1 - x * x - y * y),
        u = (Math.atan2(x, z) / turn + 0.5) * 256 + phase
      const row = floor((0.5 + Math.asin(y) / Math.PI) * 128) * 256,
        f = u - floor(u)
      const tex = map[row + (u & 255)] * (1 - f) + map[row + ((u + 1) & 255)] * f
      const cosine = x * lx + y * ly + z * lz,
        day = clamp(cosine + 0.04) ** 0.65
      const edge = (1 - z) ** 3 * (0.17 + 0.83 * clamp(cosine * 3))
      let v = clamp(0.05 + 0.095 * z + day * 1.06)
      // Cast the ring's shadow where the ray to the sun intersects its tilted plane.
      if (kind === 'rings' && abs(ly - 0.21 * lz) > 0.003) {
        const d = (0.21 * z - y) / (ly - 0.21 * lz),
          rr = (x + lx * d) ** 2 + (z + lz * d) ** 2
        if (d > 0 && rr > 1.34 && rr < 5.7) v *= 0.56
      }
      for (let b = 0; b < 3; b++) {
        const col = (albedo[b] * (1 - tex) + pale[b] * tex) * (0.42 + 0.78 * tex)
        pix[4 * i + b] = light
          ? 0.18 * albedo[b] + col * (0.16 + 0.79 * v) + v * 54 + edge * 60
          : shade[b] * (1 - v) * 0.44 + col * v + edge * 180 + day ** 4 * 42
      }
      pix[4 * i + 3] = 255
    }
    g.putImageData(data, 0, 0)
    return g.canvas
  }
}

function rings(r: number, { plum, sun }: Palette) {
  const rand = random(899),
    g = surface(r * 15, r * 4)
  g.scale(3, 3)
  g.translate(r * 2.5, 0)
  g.lineWidth = r * 0.0095
  for (let i = 0; i < 132; i++) {
    const s = 1.22 + i * 0.0088
    if ((s > 1.92 && s < 2) || (s > 2.25 && s < 2.274)) continue
    g.beginPath()
    g.ellipse(0, 0, r * s, r * s * 0.194, 0, 0, Math.PI)
    g.strokeStyle = rgba(
      mix(plum, sun, rand()),
      (0.12 + 0.81 * rand()) * (s < 1.43 ? 0.32 : 1) * (0.86 + 0.14 * sin(s * 48)),
    )
    g.stroke()
  }
  return (c: Brush, near: boolean) => {
    c.save()
    if (!near) c.scale(1, -1)
    c.drawImage(g.canvas, -r * 2.5, 0, r * 5, (r * 4) / 3)
    c.restore()
  }
}

export function* preparePlanets(colors: Palette) {
  const gas = yield* texture('gas'),
    stone = yield* texture('stone'),
    ocean = yield* texture('ocean')
  return worlds.map((p) => {
    const { kind, orbit, start, radius: r, tilt } = p
    const ball = globe(p, kind === 'stone' ? stone : kind === 'ocean' ? ocean : gas, colors)
    const ring = kind === 'rings' ? rings(r, colors) : null
    return (c: Brush, t: number) => {
      const a = start + (t * turn) / period(orbit),
        u = cos(a),
        v = sin(a)
      const lx = -u * cos(tilt) - v * inclination * sin(tilt),
        ly = u * sin(tilt) - v * inclination * cos(tilt),
        lz = -v * sqrt(1 - inclination ** 2)
      const depth = orbit * v
      function draw() {
        c.save()
        c.translate(orbit * u, depth * inclination)
        c.rotate(tilt)
        const scale = 1 + 0.12 * v
        c.scale(scale, scale)
        ring?.(c, false)
        c.drawImage(ball(t, lx, ly, lz), -r, -r, r * 2, r * 2)
        ring?.(c, true)
        if (kind === 'gas' || kind === 'rings') {
          const b = (t * turn) / (ring ? 276 : 240) + start,
            x = cos(b) * r * (ring ? 2.65 : 1.82),
            y = sin(b) * r * 0.53
          if (sin(b) > 0 || x * x + y * y > r * r) {
            const moon = c.createRadialGradient(x + lx * 2.7, y + ly * 2.7, 0, x, y, 4.7)
            moon.addColorStop(0, rgba(colors.sun))
            moon.addColorStop(1, rgba(mix(colors.plum, colors.base, 0.67)))
            dot(c, x, y, 4, moon)
          }
        }
        c.restore()
      }
      return { depth, draw }
    }
  })
}
