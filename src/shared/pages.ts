/**
 * A conversation read a page at a time from its newest back, whatever reads it (a Claude Project's chat or thread, a
 * session's subagent): how two reads join.
 */

/** One page read from the newest back: its entries, oldest first, and the cursor of the page before (null at the start). */
export interface ConversationPage<M> {
  messages: M[]
  earlier: string | null
}

/**
 * Two reads' entries together, each once by id: a newer read's copy wins, in the older one's place, and new ones follow
 * in their order, or all go in `order` when given (a stable sort). An entry the newer read has unchanged stays the same
 * object, and when nothing was added or changed `older` itself comes back, so a poll that found nothing new renders
 * nothing again.
 */
export function mergeById<M extends { id: string }>(older: readonly M[], newer: readonly M[], order?: (a: M, b: M) => number): M[] {
  const byId = new Map(older.map((m) => [m.id, m]))
  let changed = false
  for (const m of newer) {
    const had = byId.get(m.id)
    if (had && JSON.stringify(had) === JSON.stringify(m)) continue
    byId.set(m.id, m)
    changed = true
  }
  const merged = [...byId.values()]
  if (order) merged.sort(order)
  if (!changed && merged.every((m, i) => m === older[i])) return older as M[]
  return merged
}

/**
 * Whether a newest page leaves a gap after what is shown: it does not reach back to the start, and none of its entries
 * (past the first `skip`, which every page repeats) is one already shown. More came in between reads than a page holds,
 * so what is shown is set aside for the page, which reads back from there.
 */
export function pageGap<M extends { id: string }>(shown: ConversationPage<M>, page: ConversationPage<M>, skip = 0): boolean {
  if (page.earlier === null) return false
  const known = new Set(shown.messages.map((m) => m.id))
  const fresh = page.messages.slice(skip)
  return fresh.length > 0 && !fresh.some((m) => known.has(m.id))
}

/**
 * The page of `items` ending before the item `cursor` names (the newest page for null), and the cursor of the page
 * before it; an empty page when the cursor is not among them (the conversation changed under it).
 */
export function pageOf<M extends { id: string }>(items: readonly M[], cursor: string | null, size: number): ConversationPage<M> {
  const end = cursor === null ? items.length : items.findIndex((i) => i.id === cursor)
  if (end === -1) return { messages: [], earlier: null }
  const start = Math.max(0, end - size)
  return { messages: items.slice(start, end), earlier: start > 0 ? items[start]!.id : null }
}
