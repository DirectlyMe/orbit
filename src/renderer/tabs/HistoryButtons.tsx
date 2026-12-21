import { Button } from '@orbit/design-system'
import { ArrowLeft, ArrowRight, Mail, MailOpen } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { OrbitBridge } from '../../shared/types'
import { unreadShortcut, directions, shortcut, type HistoryPreferences } from './historyShortcuts'
import { useNavigationInputs } from './useNavigationInputs'
import styles from './HistoryButtons.module.css'

interface Props {
  back: (() => void) | null
  forward: (() => void) | null
  unread: boolean
  toggle: (() => void) | null
  blocked: boolean
  preferences: HistoryPreferences
  menu: OrbitBridge['historyMenu']
}

const blocker = 'dialog[open], [role="dialog"], [role="alertdialog"], [data-record-shortcut]'
const covered = () => !!document.querySelector(blocker)
const containsBlocker = (node: Node) => node instanceof Element && (node.matches(blocker) || !!node.querySelector(blocker))

function useHistoryBlocked() {
  const [blocked, setBlocked] = useState(covered)
  useLayoutEffect(() => {
    let composing = false
    let focused = true
    const refresh = () => setBlocked(composing || !focused || covered())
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

export function HistoryButtons({ back, forward, toggle, unread, blocked, preferences, menu }: Props) {
  const inactive = useHistoryBlocked() || blocked
  const guard = (action: Props['back']) => inactive || !action ? null : () => {
    if (!covered()) action()
  }
  const commands = { back: guard(back), forward: guard(forward), toggle: guard(toggle) }
  const { mouseEnabled, trackpadEnabled } = preferences
  useNavigationInputs({ back: commands.back, forward: commands.forward, blocked: inactive, mouseEnabled, trackpadEnabled })

  // Visit callbacks change on every render. Keep a single subscription across the preload bridge.
  const latest = useRef(commands)
  useLayoutEffect(() => { latest.current = commands })
  const canBack = !!commands.back
  const canForward = !!commands.forward
  useLayoutEffect(() => menu?.update(canBack, canForward), [menu, canBack, canForward])
  useLayoutEffect(() => {
    const unsubscribe = menu?.subscribe(direction => latest.current[direction]?.())
    return () => {
      unsubscribe?.()
      menu?.update(false, false)
    }
  }, [menu])
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return
      const binding = shortcut(e)
      const direction = binding === unreadShortcut ? 'toggle' : directions.find(dir => preferences[dir].includes(binding))
      const action = direction && latest.current[direction]
      if (!action || covered()) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [preferences])
  const label = unread ? 'Mark as read' : 'Mark as unread'
  return (
    <div role="group" aria-label="Visit history" className={styles.history}>
      <Button iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowLeft />} aria-label="Navigate back"
        title={`Back (${preferences.back.join(', ')})`} disabled={!canBack} onClick={commands.back ?? undefined} />
      <Button iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowRight />} aria-label="Navigate forward"
        title={`Forward (${preferences.forward.join(', ')})`} disabled={!canForward} onClick={commands.forward ?? undefined} />
      {toggle && <Button iconOnly size="sm" hierarchy="ghost" startIcon={unread ? <MailOpen /> : <Mail />}
        aria-label={label} title={label + ' (' + unreadShortcut + ')'} disabled={!commands.toggle} onClick={commands.toggle ?? undefined} />}
    </div>
  )
}
