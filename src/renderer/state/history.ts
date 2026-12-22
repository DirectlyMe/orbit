import type { SettingsSection } from '../SettingsPage'
import type { SearchSnapshot } from '../search/Search'
import type { SideFilter } from '../board/boardVisit'
import type { Provider } from '../../shared/types'
import { viewFromKey, type View } from '../views'

export interface Visit {
  key: string
  /** Overlays share the mounted page's scroll, draft and breadcrumb context. */
  page?: Visit
  settings?: SettingsSection | 'schedule'
  search?: SearchSnapshot
  host?: Provider | null
  folded?: boolean
  expansions?: Map<string, boolean>
  sideFilters?: Map<string, SideFilter | null>
  horizontal?: number
  fromShift?: string
  scroll?: number
  /** Restore a paged conversation by reading it again within the same access period. */
  conversation?: { generation: number; earlier: number; top?: number }
  /** The first mounted row in a visit whose earlier messages have yet to be revealed. */
  threadStart?: { id: string; index: number }
}

export interface History {
  entries: Visit[]
  at: number
}

export const initialHistory = (key: string): History => ({ entries: [{ key }], at: 0 })

/** A filed reply renames only its visits. Sibling Settings sections still share one page. */
export function moveVisits(history: History, from: string, to: string): History {
  if (from === to || !history.entries.some(entry => entry.key === from)) return history
  const pages = new Map<Visit, Visit>()
  const entries = history.entries.map(entry => {
    if (entry.key !== from) return entry
    const page = entry.page ?? entry
    const moved = pages.get(page) ?? { ...page, key: to }
    pages.set(page, moved)
    return entry.page ? { ...entry, key: to, page: moved } : moved
  })
  return { ...history, entries }
}

export function openSection(history: History, settings: NonNullable<Visit['settings']>): History {
  const current = history.entries[history.at]
  if (current.settings === settings) return history
  const page = current.page ?? current
  const { entries, at } = history
  // Settings overlays the page without discarding places already ahead of it.
  const forward = entries.slice(at + 1).filter(entry => entry.page !== page)
  const next = [...entries.slice(0, at + 1), { key: current.key, page, settings }].slice(-100)
  return { entries: [...next, ...forward].slice(0, 100), at: next.length - 1 }
}

export function dismiss(history: History): History {
  const current = history.entries[history.at]
  if (!current.page) return history
  const at = history.entries.indexOf(current.page)
  // The original page can have fallen off the bounded stack.
  return at >= 0 ? { ...history, at } : { entries: [current.page, ...history.entries.slice(1)], at: 0 }
}

export function visit(history: History, key: string, fromShift?: string): History {
  const current = history.entries[history.at]
  if (current.key === key && !current.page) return history
  return append(history, { key, fromShift })
}

function append(history: History, entry: Visit): History {
  const { entries, at } = history
  const next = [...entries.slice(0, at + 1), entry].slice(-100)
  return { entries: next, at: next.length - 1 }
}

/** Substitute a fallback for the current visit and keep the visits on both sides. */
export function replaceVisit(history: History, key: string): History {
  const { entries, at } = history
  if (entries[at].key === key && !entries[at].page) return history
  const next = entries.slice()
  next[at] = { key }
  return { entries: next, at }
}

/** The menu and one-step commands use the same order, including repeated visits separated by another page. */
export function destinations(history: History, delta: 1 | -1, labelFor: (view: View, entry: Visit) => string | undefined) {
  const targets = []
  let last = history.entries[history.at]
  for (let i = history.at + delta; history.entries[i]; i += delta) {
    const entry = history.entries[i]
    if (entry.key === last.key && entry.settings === last.settings) continue
    const view = viewFromKey(entry.key)
    const label = labelFor(view, entry)
    if (label === undefined) continue
    targets.push({ view, index: i, entry, label })
    last = entry
  }
  return targets
}
