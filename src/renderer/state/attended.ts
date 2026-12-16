import { useEffect, useState } from 'react'

const isAttended = (): boolean => document.visibilityState === 'visible' && document.hasFocus()

/** Whether the window is visible and focused, re-checked as either changes. With useCovered, whether output counts as seen. */
export function useAttended(): boolean {
  const [attended, setAttended] = useState(isAttended)
  useEffect(() => {
    const update = () => setAttended(isAttended())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return attended
}

/** Whether the window can be seen (not minimized, hidden or on another Space), re-checked as that changes. */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}
