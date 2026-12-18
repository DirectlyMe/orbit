import { arrangeBoard, byBandThenNewest, pinnedOnBoard, sessionToOpen } from './board'
import { activityAt, familyMembers, RECENT_MS, type SessionFamily } from './outside'
import type { BoardLayout, OutsideRow } from './types'

type Member = SessionFamily['children'][number]

/** The output an arrow visit opened. Keep its priority until the session works again or its output ages. */
export type OpenedOutput = ReadonlyMap<string, string>

export function threadNeighbors(
  families: SessionFamily[],
  layout: BoardLayout,
  now: number,
  current: string | null,
  start: string | null = current,
  opened?: OpenedOutput,
) {
  const pinned = pinnedOnBoard(layout)
  const rank = ({ row, placement }: Member, lead?: true) => {
    const activity = activityAt(row)
    const at = Date.parse(activity)
    const fresh = now - at < RECENT_MS && (placement.unseen || opened?.get(row.cardKey) === activity)
    const priority = placement.column === 'working' ? (placement.background ? 1 : 2) : fresh ? 3 : 0
    return { row, priority, at, lead, pinned: pinned(row) }
  }
  type Candidate = ReturnType<typeof rank>
  const byPriority = (a: Candidate, b: Candidate) => b.priority - a.priority || byBandThenNewest(a, b)
  const waiting: OutsideRow[] = []
  const other: Candidate[] = []
  let anchor: OutsideRow | undefined

  for (const card of arrangeBoard(families, layout)) {
    if (card.column === 'previous') continue
    // Start a waiting card with the session Home opens, then include every other waiting member of the card.
    const first = card.column === 'needs_you' ? sessionToOpen(card) : null
    if (first) waiting.push(first)
    for (const family of card.kind === 'session' ? [card.family] : card.members) {
      const members = familyMembers(family)
      for (const { row, placement } of members) {
        if (placement.column === 'needs_you' && row !== first) waiting.push(row)
      }
      const eligible = members.filter(({ placement }) => !placement.done && (placement.column === 'working' || placement.column === 'recent'))
      const origin = eligible.find(({ row }) => row.cardKey === start)
      if (origin) anchor = origin.row
      else if (family.placement.column !== 'needs_you') {
        const representative = eligible.map((member) => rank(member, card.lead)).sort(byPriority)[0]
        if (representative) other.push(representative)
      }
    }
  }

  // A non-waiting entry sits just before the whole queue, even if it is a side session normally skipped by the arrows.
  const order = [...waiting, ...other.sort(byPriority).map(({ row }) => row), ...(anchor ? [anchor] : [])]
  const at = order.findIndex((row) => row.cardKey === current)
  if (!order.length || (order.length === 1 && at === 0)) return { waiting, previous: undefined, next: undefined }
  return {
    waiting,
    previous: order[at <= 0 ? order.length - 1 : at - 1],
    next: order[(at + 1) % order.length],
  }
}
