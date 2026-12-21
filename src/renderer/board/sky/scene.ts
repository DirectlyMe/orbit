import { clamp, cloud, dot, mix, palette, random, rgba, surface, turn, type Brush, type Palette } from './paint'
import { inclination, period, preparePlanets, solarRadius } from './planets'
import { prepareSun } from './sun'

/** Dust and pinpoints never move. Render them to their own transparent layer once per palette. */
function* starfield(g: Brush, { ink, ice, plum, sun }: Palette) {
  const rand = random(359)
  const dust = surface(553, 307),
    pixels = dust.createImageData(553, 307)
  for (let y = 0; y < 307; y++) {
    if (y % 12 === 0) yield
    for (let x = 0; x < 553; x++) {
      const k = 4 * (x + y * 553),
        z = y * 3 - 222 + (x * 3 - 830) * 0.166
      const w = Math.min(Math.abs(z), Math.abs(z - 444) * 1.65)
      if (w > 200) continue
      const n = cloud(x * 0.012, y * 0.018),
        f = clamp(n * 2.1 - 0.85)
      const alpha = Math.exp(-Math.abs(w + (n - 0.54) * 125) / 60) * clamp(2 * n - 0.51) ** 3 * clamp((200 - w) / 50)
      for (let j = 0; j < 3; j++) pixels.data[k + j] = plum[j] * (1 - f) + sun[j] * f
      pixels.data[k + 3] = alpha * (0.3 + rand() * 0.7) * 153
    }
  }
  dust.putImageData(pixels, 0, 0)
  g.canvas.width = 1800
  g.canvas.height = 1500
  g.translate(900, 750)
  g.rotate(-0.181)
  g.drawImage(dust.canvas, -830, -460, 1660, 920)
  for (let i = 0; i < 5900; i++) {
    if (i % 500 === 0) yield
    const x = rand() * 2000 - 1000
    const y = i % 3 === 0 ? -238 - x * 0.164 + (rand() + rand() - 1) * 130 : (rand() - 0.5) * 1900
    const t = rand() ** 8,
      color = i % 4 === 0 ? sun : i % 3 === 0 ? ice : ink
    dot(g, x, y, 0.37 + t * 0.84, rgba(color, 0.21 + t * 0.67))
    if (t > 0.965) dot(g, x, y, 2.6, rgba(color, 0.12))
  }
}

// Each rock moves once per frame. Bucket it by depth so it can pass behind or in front of a planet.
function asteroidBelt({ ink, plum, sun }: Palette) {
  const rand = random(754)
  const colors = [sun, ink, plum, mix(sun, ink, 0.6), sun].map((p, i) => rgba(p, 0.39 + i * 0.125))
  const rocks = Array.from({ length: 1840 }, () => {
    const radius = 550 + (rand() + rand() + rand() - 1.5) * 32
    return {
      radius,
      phase: rand() * turn,
      speed: turn / period(radius),
      offset: (rand() - 0.5) * 10,
      size: 0.42 + rand() ** 6 * 2.2,
      color: Math.floor(rand() * colors.length),
    }
  })
  return (c: Brush, t: number, objects: { depth: number; draw: () => void }[]) => {
    const layers = Array.from({ length: objects.length + 1 }, () => colors.map(() => new Path2D()))
    for (const rock of rocks) {
      const angle = rock.phase + t * rock.speed,
        depth = rock.radius * Math.sin(angle)
      let i = 0
      while (i < objects.length && objects[i].depth < depth) i++
      layers[i][rock.color].rect(
        rock.radius * Math.cos(angle),
        depth * inclination + rock.offset,
        rock.size * 1.2,
        rock.size,
      )
    }
    layers.forEach((layer, i) => {
      layer.forEach((path, color) => {
        c.fillStyle = colors[color]
        c.fill(path)
      })
      objects[i]?.draw()
    })
  }
}

/** The orbit takes minutes. At five frames per second even the inner planet moves under half a design pixel per step. */
export function* prepareSky(stars: HTMLCanvasElement, system: HTMLCanvasElement, light: boolean) {
  const sky = stars.getContext('2d'),
    c = system.getContext('2d')
  if (!sky || !c) return
  const colors = palette(light)
  yield* starfield(sky, colors)
  const star = yield* prepareSun(solarRadius, colors)
  const planets = yield* preparePlanets(colors)
  const belt = asteroidBelt(colors)
  system.width = 2880
  system.height = 1440
  c.translate(1440, 720)
  c.scale(2, 2)
  c.rotate(-0.181)
  const draw = (time: number) => {
    c.clearRect(-810, -510, 1620, 1020)
    const bodies = planets.map((position) => position(c, time))
    bodies.push({ depth: 0, draw: () => star(c, time) })
    belt(
      c,
      time,
      bodies.sort((a, b) => a.depth - b.depth),
    )
  }
  while (true) yield draw
}
