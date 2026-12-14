import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { SCREENSHOT_LIFETIME, type OrbitBridge } from '../../shared/types'

interface Offer {
  label: string
  title: string
  read(): Promise<File>
}
interface Options {
  paste?: Offer
  toggle?: { label: string; change(): Promise<void> }
  other?: Offer
}

const Screenshots = createContext<Options>({})
export const useScreenshots = () => useContext(Screenshots)

/** One listener per window, including while moving between composers. No image bytes live here. */
export function ScreenshotProvider({ bridge, children }: { bridge: OrbitBridge; children: ReactNode }) {
  const api = bridge.screenshots
  const [clipboard, setClipboard] = useState<number | null>(null)
  const [desktop, setDesktop] = useState<Awaited<ReturnType<typeof api.desktop>>>({ enabled: false, shot: null })
  const changing = useRef(false)
  const version = useRef(0)
  const refresh = async (enabled?: boolean) => {
    if (changing.current) return
    changing.current = enabled !== undefined
    const current = ++version.current
    try {
      const state = await api.desktop(enabled)
      if (current === version.current) setDesktop(state)
    } catch (err) {
      // Only the composer that asked for access should show the error.
      if (enabled !== undefined) throw err
      if (current === version.current) setDesktop({ enabled: false, shot: null })
    } finally {
      if (enabled !== undefined) changing.current = false
    }
  }

  useEffect(() => {
    const check = () => void refresh()
    check()
    window.addEventListener('focus', check)
    const off = bridge.onChange((event) => {
      if (event.kind === 'screenshots') check()
    })
    return () => {
      version.current++
      window.removeEventListener('focus', check)
      off()
    }
  }, [bridge])

  useEffect(() => {
    const source = navigator.clipboard
    let checkId = 0
    const check = (event?: Event) => {
      const id = ++checkId
      void api.hasClipboardImage().catch(() => false).then((has) => {
        if (id !== checkId) return
        // A refocus alone doesn't make an old clipboard image newer than a fresh Desktop capture.
        const observed = Date.now()
        setClipboard((was) => {
          if (!has) return null
          if (event?.type === 'clipboardchange' || (event?.type === 'focus' && was === null)) return observed
          return was ?? 0
        })
      })
    }
    check()
    window.addEventListener('focus', check)
    source?.addEventListener('clipboardchange', check)
    return () => {
      checkId++
      window.removeEventListener('focus', check)
      source?.removeEventListener('clipboardchange', check)
    }
  }, [api])

  const { shot, enabled } = desktop
  useEffect(() => {
    if (!shot) return
    const timer = setTimeout(() => setDesktop({ enabled: true, shot: null }), shot.modified + SCREENSHOT_LIFETIME - Date.now())
    return () => clearTimeout(timer)
  }, [shot])

  const toggle = {
    label: enabled ? 'Hide Desktop screenshots' : 'Show Desktop screenshots',
    change: () => refresh(!enabled),
  }
  const offer = (name?: string): Offer => ({
    label: name ? 'Attach latest screenshot' : 'Paste image',
    title: name ?? 'Paste image from clipboard',
    read: async () => {
      try {
        const bytes = await api.read(name)
        return new File([bytes], name ?? 'Clipboard.png', { type: 'image/png' })
      } catch (err) {
        if (name) void refresh()
        else setClipboard(null)
        throw err
      }
    },
  })
  const copied = clipboard === null ? undefined : offer()
  const saved = shot ? offer(shot.name) : undefined
  const [paste, other] = shot && shot.modified >= (clipboard ?? 0) ? [saved, copied] : [copied, saved]
  return <Screenshots.Provider value={{ paste, other, toggle }}>{children}</Screenshots.Provider>
}
