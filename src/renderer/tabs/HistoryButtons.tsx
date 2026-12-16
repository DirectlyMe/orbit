import { Button } from '@orbit/design-system'
import { ArrowLeft, ArrowRight, Mail, MailOpen } from 'lucide-react'
import { useEffect } from 'react'

interface Props {
  back: (() => void) | null
  forward: (() => void) | null
  unread: boolean
  toggle: (() => void) | null
  blocked: boolean
}

export function HistoryButtons({ back, forward, toggle, unread, blocked }: Props) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (blocked || !e.metaKey || !e.altKey || e.ctrlKey || e.shiftKey || e.isComposing || e.defaultPrevented || document.querySelector('[role="dialog"]')) return
      const action = e.code === 'BracketLeft' ? back : e.code === 'BracketRight' ? forward : e.code === 'KeyU' ? toggle : null
      if (!action) return
      e.preventDefault()
      if (!e.repeat || action !== toggle) action()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [back, forward, toggle, blocked])
  const label = unread ? 'Mark as read' : 'Mark as unread'
  return (
    <div role="group" aria-label="Visit history" style={{ display: 'flex' }}>
      <Button iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowLeft />} aria-label="Navigate back" title="Back (⌥⌘[)" disabled={!back} onClick={() => back?.()} />
      <Button iconOnly size="sm" hierarchy="ghost" startIcon={<ArrowRight />} aria-label="Navigate forward" title="Forward (⌥⌘])" disabled={!forward} onClick={() => forward?.()} />
      {toggle && <Button iconOnly size="sm" hierarchy="ghost" startIcon={unread ? <MailOpen /> : <Mail />} aria-label={label} title={label + ' (⌥⌘U)'} onClick={toggle} />}
    </div>
  )
}
