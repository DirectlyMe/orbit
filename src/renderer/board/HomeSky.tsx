import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import { useDocumentVisible } from '../state/attended'
import { useCovered } from '../state/covered'
import { useTheme, type ThemeDef } from '../theme/core'
import { prepareSky } from './sky/scene'
import styles from './HomeSky.module.css'

function makeScene(theme: ThemeDef | undefined) {
  const stars = document.createElement('canvas')
  const system = document.createElement('canvas')
  const artwork = prepareSky(stars, system, theme?.kind === 'light')
  return { theme, stars, system, artwork, elapsed: 0 }
}

type Cache = MutableRefObject<ReturnType<typeof makeScene> | undefined>

/** One cache per shell. Leaving Home detaches the canvases but keeps their artwork and orbital positions.
 * Turning the preference off drops the entire cache. */
export function useHomeSky(enabled: boolean) {
  return useMemo(() => (enabled ? <HomeSky cache={{ current: undefined }} /> : undefined), [enabled])
}

/** An independent clock for the decoration. No board reads or React updates per frame. */
function HomeSky({ cache }: { cache: Cache }) {
  const visible = useDocumentVisible()
  const covered = useCovered()
  const paused = !visible || covered
  const theme = useTheme('color')
  const host = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (cache.current?.theme !== theme) cache.current = undefined
    if (paused || !window.requestIdleCallback) return
    const scene = (cache.current ??= makeScene(theme))
    const layer = host.current!
    layer.replaceChildren(scene.stars, scene.system)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let idle: number
    let timer: number
    let started = performance.now()
    function paint(deadline: IdleDeadline) {
      // Generate textures in small batches when Home has time to spare.
      do {
        const step = scene.artwork.next()
        if (step.done) return
        if (step.value) {
          const now = performance.now()
          if (!motion.matches) scene.elapsed += (now - started) / 1000
          started = now
          step.value(scene.elapsed)
          if (!motion.matches) timer = window.setTimeout(schedule, 200)
          return
        }
      } while (deadline.timeRemaining() > 4)
      schedule()
    }
    function schedule() {
      idle = window.requestIdleCallback(paint)
    }
    function stop() {
      window.clearTimeout(timer)
      window.cancelIdleCallback(idle)
    }
    function change() {
      stop()
      started = performance.now()
      schedule()
    }
    schedule()
    motion.addEventListener('change', change)
    return () => {
      stop()
      layer.replaceChildren()
      motion.removeEventListener('change', change)
    }
  }, [cache, paused, theme])

  return <div ref={host} className={styles.sky} aria-hidden="true" data-paused={paused} />
}
