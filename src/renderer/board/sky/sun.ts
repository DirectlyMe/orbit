import { cloud, dot, random, rgba, surface, turn, type Brush, type Palette } from './paint'

const { cos, sin } = Math

/** Paint the warm disk once. The halo, rays and prominences move independently around it. */
export function* prepareSun(radius: number, { light, sun }: Palette) {
  const rand = random(973)
  const filaments = Array.from({ length: 480 }, () => [rand() * turn, 3 + rand() ** 4 * 64, rand() - 0.5, rand()])
  const eruptions = Array.from({ length: 11 }, (_, i) => [
    (turn * (i + 0.4 * rand())) / 11,
    0.06 + rand() * 0.09,
    9 + rand() ** 2 * 26,
    rand() * turn,
  ])
  const r = 128
  const brush = surface(2 * r),
    glow = brush.createRadialGradient(r, r, 0, r, r, r)
  const tones = light
    ? ['#ffeac6', '#fbd9a5', '#f2bc82', '#d48b50', '#c9864c']
    : ['#d9b480', '#ce9e69', '#ba8249', '#a86837', '#edb471']
  const stops = [0, 0.43, 0.81, 0.97, 1]
  stops.forEach((at, i) => glow.addColorStop(at, tones[i]))
  dot(brush, r, r, r, glow)
  const field = brush.getImageData(0, 0, 2 * r, 2 * r)
  for (let y = 0; y < 2 * r; y++) {
    if (y % 16 === 0) yield
    for (let x = 0; x < 2 * r; x++) {
      const i = 4 * (2 * r * y + x)
      if (!field.data[i + 3]) continue
      const u = x / r - 1,
        v = y / r - 1,
        z = Math.sqrt(Math.max(0, 1 - u * u - v * v))
      const a = u / (1 + z),
        b = v / (1 + z)
      const flow = cloud(41 + 4 * a, 93 + 4 * b)
      const wisps = cloud(8 * a + flow * 2, 10 * b - flow * 2)
      const detail = cloud(31 * a + wisps, 31 * b + flow)
      const amount = (flow - 0.525) * 42 + (wisps - 0.525) * 73 + (detail - 0.525) * 38
      field.data[i] += amount * (light ? 0.32 : 0.8)
      field.data[i + 1] += amount
      field.data[i + 2] += amount * 1.15
    }
  }
  brush.putImageData(field, 0, 0)
  const disk = brush.canvas
  const corona = surface(radius * 8)
  corona.translate(corona.canvas.width / 2, corona.canvas.height / 2)
  corona.scale(2, 2)
  let last = -Infinity
  function rays(t: number) {
    const c = corona, r = radius
    c.clearRect(-r * 2, -r * 2, 4 * r, 4 * r)
    for (const [a, len, d, e] of filaments) {
      const b = a + 0.03 * sin(t / 33 + a * 7),
        q = r + len * (0.87 + 0.13 * sin(t / 16 + e * 30)),
        bend = d * 0.18
      c.beginPath()
      c.moveTo(cos(b) * (r - 1), sin(b) * (r - 1))
      c.quadraticCurveTo(
        cos(b + bend) * (r + len * 0.55),
        sin(b + bend) * (r + len * 0.55),
        cos(b + bend * 0.54) * q,
        sin(b + bend * 0.54) * q,
      )
      c.lineWidth = 0.45 + e * 0.95
      c.strokeStyle = rgba(sun, 0.055 + e * 0.13)
      c.stroke()
    }
    for (const [a, w, h, phase] of eruptions) {
      c.save()
      c.rotate(a)
      const strength = (0.5 + 0.5 * cos(phase + t / 32)) ** 2
      for (let j = 0; j < 13; j++) {
        const spread = w * r * (1 + j * 0.043),
          top = r + h * (0.35 + 0.65 * strength) * (1 - 0.038 * j)
        c.beginPath()
        c.moveTo(r - 3, -spread * 0.64)
        c.bezierCurveTo(top + 4, -spread * 2, top - 2, spread * 1.8, r - 3, spread * 0.89)
        c.strokeStyle = rgba(sun, (0.08 + 0.3 * strength) * (1 - j / 16))
        c.lineWidth = 0.95
        c.stroke()
      }
      c.restore()
    }
  }
  return (c: Brush, t: number) => {
    if (t - last >= 2) {
      rays(t)
      last = t
    }
    const glow = c.createRadialGradient(0, 0, radius - 1, 0, 0, radius * 3.35)
    for (const [stop, strength] of [
      [0, 0.66],
      [0.055, 0.39],
      [0.18, 0.19],
      [0.45, 0.064],
      [1, 0],
    ])
      glow.addColorStop(stop, rgba(sun, strength * (light ? 0.66 : 1)))
    dot(c, 0, 0, radius * 3.35, glow)
    c.save()
    c.rotate((t * turn) / 1400)
    c.drawImage(corona.canvas, -2 * radius, -2 * radius, 4 * radius, 4 * radius)
    c.drawImage(disk, -radius, -radius, 2 * radius, 2 * radius)
    c.restore()
  }
}
