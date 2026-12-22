import type { OrbitBridge } from '../../shared/types'

export const historyKey = 'ui.historyInputs'
export const directions = ['back', 'forward'] as const
export type Direction = typeof directions[number]
export const defaults = {
  back: ['⌘[', '⌥⌘['],
  forward: ['⌘]', '⌥⌘]'],
  mouseEnabled: true,
  trackpadEnabled: true,
}
export type HistoryPreferences = typeof defaults

// Preserve the session unread shortcut, Orbit search, editing and native menu commands.
export const unreadShortcut = '⌥⌘U'
const reserved = new Set([
  unreadShortcut, '⌃⌘P',
  ...Array.from('ABCFGHIKMNPQRSTUVWXYZ,./-=0', key => '⌘' + key),
  '⇧⌘3', '⇧⌘4', '⇧⌘5', '⇧⌘Z', '⇧⌘V', '⇧⌘W', '⇧⌘Q', '⇧⌘R', '⇧⌘P', '⇧⌘/', '⇧⌘=', '⌥⌘H', '⌥⌘I', '⌥⌘M', '⌥⌘V', '⌃⌘F', '⌃⌘Q',
])

export function conflict(binding: string) {
  if (!/^⌃?⌥?⇧?⌘[A-Z0-9\[\],.\/=\-]$/.test(binding)) return 'Use Command with a letter, number or bracket.'
  if (reserved.has(binding)) return 'This shortcut is reserved by Orbit or macOS.'
  return null
}

const physicalKeys: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Equal: '=', Minus: '-',
}

// Mapped shortcuts may only have a logical key. Option and Shift can change it to a symbol on macOS.
export function shortcut(e: KeyboardEvent) {
  if (!e.metaKey) return ''
  const physical = physicalKeys[e.code] ?? (/^(Key[A-Z]|Digit\d)$/.test(e.code) ? e.code.slice(-1) : '')
  // Keep the original physical Option aliases when a keyboard layout produces a different letter.
  if (e.altKey && !e.ctrlKey && !e.shiftKey && ['[', ']', 'U'].includes(physical)) return '⌥⌘' + physical
  const logical = e.key?.toUpperCase()
  const key = logical && /^[A-Z0-9\[\],.\/=\-]$/.test(logical) ? logical : physical
  return (e.ctrlKey ? '⌃' : '') + (e.altKey ? '⌥' : '') + (e.shiftKey ? '⇧' : '') + '⌘' + key
}

export async function readHistory(settings: OrbitBridge['settings']): Promise<HistoryPreferences> {
  const raw = await settings.get(historyKey)
  if (!raw) return defaults
  try {
    const value = JSON.parse(raw)
    const seen = new Set<string>()
    for (const dir of directions) {
      const list = value[dir]
      if (!Array.isArray(list) || !list.length) return defaults
      for (const binding of list) {
        if (typeof binding !== 'string' || conflict(binding) || seen.has(binding)) return defaults
        seen.add(binding)
      }
    }
    return { back: value.back, forward: value.forward, mouseEnabled: value.mouseEnabled !== false, trackpadEnabled: value.trackpadEnabled !== false }
  } catch {
    return defaults
  }
}
