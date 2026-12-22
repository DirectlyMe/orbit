import { HistoryArrow, type HistoryItem } from './HistoryArrow'
import { Button } from '@orbit/design-system'
import { ArrowLeft, ArrowRight, Mail, MailOpen } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { OrbitBridge } from '../../shared/types'
import { unreadShortcut, directions, shortcut, type HistoryPreferences } from './historyShortcuts'
import { navigationBlocker, navigationCovered, useNavigationInputs } from './useNavigationInputs'
import styles from './HistoryButtons.module.css'

interface Props {
  back: (() => void) | null
  forward: (() => void) | null
  unread: boolean
  toggle: (() => void) | null
  backItems?: HistoryItem[]
  forwardItems?: HistoryItem[]
  blocked: boolean
  preferences: HistoryPreferences
  menu: OrbitBridge['historyMenu']
  children?: ReactNode
}

const containsBlocker = (node: Node) => node instanceof Element &&
  (node.matches(navigationBlocker) || !!node.querySelector(navigationBlocker))

function useHistoryBlocked() {
  const [blocked, setBlocked] = useState(navigationCovered)
  useLayoutEffect(() => {
    let composing = false
    let focused = true
    const refresh = () => setBlocked(composing || !focused || navigationCovered())
    const start = () => { composing = true; refresh() }
    const end = () => { composing = false; refresh() }
    const blur = () => { focused = false; end() }
    const focus = () => { focused = true; refresh() }
    // Avoid searching the entire thread on each streaming text update.
    const observer = new MutationObserver(records => {
      if (records.some(r => r.type === 'attributes' ||
        Array.from(r.addedNodes).some(containsBlocker) || Array.from(r.removedNodes).some(containsBlocker))) refresh()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['role', 'open', 'data-record-shortcut'] })
    window.addEventListener('compositionstart', start, true)
    window.addEventListener('compositionend', end, true)
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    refresh()
    return () => {
      observer.disconnect()
      window.removeEventListener('compositionstart', start, true)
      window.removeEventListener('compositionend', end, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', focus)
    }
  }, [])
  return blocked
}

export function HistoryButtons({ back, forward, toggle, unread, blocked, preferences, menu, backItems, forwardItems, children }: Props) {
  const inactive = useHistoryBlocked() || blocked
  // A visit changes the destination even when availability stays the same. Keep the listeners
  // stable across those changes and dispatch to the latest committed destination.
  const latest = useRef({ back, forward, toggle })
  useLayoutEffect(() => { latest.current = { back, forward, toggle } })
  const canBack = !inactive && !!back
  const canForward = !inactive && !!forward
  const canToggle = !inactive && !!toggle
  const commands = useMemo(() => {
    const run = (name: keyof typeof latest.current) => () => {
      if (!navigationCovered()) latest.current[name]?.()
    }
    return {
      back: canBack ? run('back') : null,
      forward: canForward ? run('forward') : null,
      toggle: canToggle ? run('toggle') : null,
    }
  }, [canBack, canForward, canToggle])
  const { mouseEnabled, trackpadEnabled } = preferences
  useNavigationInputs({ back: commands.back, forward: commands.forward, blocked: inactive, mouseEnabled, trackpadEnabled })

  const backShortcut = preferences.back[0]
  const forwardShortcut = preferences.forward[0]
  useLayoutEffect(() => {
    menu?.update({
      back: { enabled: canBack, shortcut: backShortcut },
      forward: { enabled: canForward, shortcut: forwardShortcut },
    })
  }, [menu, canBack, canForward, backShortcut, forwardShortcut])
  useLayoutEffect(() => () => menu?.update(null), [menu])
  useLayoutEffect(() => {
    const unsubscribe = menu?.subscribe(direction => commands[direction]?.())
    const key = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return
      const binding = shortcut(e)
      const direction = binding === unreadShortcut ? 'toggle' : directions.find(dir => preferences[dir].includes(binding))
      const action = direction && commands[direction]
      if (!action || navigationCovered()) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', key)
    return () => {
      unsubscribe?.()
      window.removeEventListener('keydown', key)
    }
  }, [commands, menu, preferences])
  const label = unread ? 'Mark as read' : 'Mark as unread'
  return (
    <>
      <div role="group" aria-label="Visit history" className={styles.history}>
        <HistoryArrow items={backItems} blocked={inactive} iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowLeft />} aria-label="Navigate back"
          title={`Back (${preferences.back.join(', ')})`} disabled={!canBack} onClick={commands.back ?? undefined} />
        <HistoryArrow items={forwardItems} blocked={inactive} iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowRight />} aria-label="Navigate forward"
          title={`Forward (${preferences.forward.join(', ')})`} disabled={!canForward} onClick={commands.forward ?? undefined} />
      </div>
      {children}
      {toggle && <Button iconOnly size="sm" hierarchy="ghost" startIcon={unread ? <MailOpen /> : <Mail />}
        aria-label={label} title={label + ' (' + unreadShortcut + ')'} disabled={!commands.toggle} onClick={commands.toggle ?? undefined} />}
    </>
  )
}
