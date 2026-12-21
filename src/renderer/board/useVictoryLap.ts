import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { arrangeBoard, boardCardKey, cardTitle, groupCardKey, type BoardCard } from '../../shared/board'
import { familyMembers, familyOf, type SessionFamily } from '../../shared/outside'
import type { BoardLayout, OutsideRow } from '../../shared/types'
import type { VictoryLap } from '../views'
import { useCovered } from '../state/covered'
import { cardSelector, type partitionCards } from './boardCards'
import styles from './Board.module.css'

// A completed, detached row can also mean the user removed a group member.
// Give the matching key change a brief chance to arrive without polling.
const REKEY_GRACE_MS = 2000
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

const canCelebrate = (covered: boolean) =>
  !covered && document.visibilityState !== 'hidden' && !window.matchMedia?.(REDUCED_MOTION).matches

type Origin = { bounds: DOMRect; title: string }
type Completion = VictoryLap & { origin?: Origin; detachedAt?: number }

export function savedLap(top: OutsideRow, layout: BoardLayout, rows: readonly OutsideRow[]): VictoryLap {
  const marked = new Map<string, string | null>()
  for (const row of rows) {
    marked.set(row.cardKey, row.markedDoneAt)
    marked.set(row.id, row.markedDoneAt)
  }
  return { key: top.cardKey, id: top.id, target: boardCardKey(layout, top.cardKey), marked }
}

function completedFamily(card: BoardCard | undefined, { id, key }: VictoryLap) {
  const matches = (f: SessionFamily) => f.row.cardKey === key || f.row.id === id
  if (card?.kind === 'session') return matches(card.family) ? card.family : undefined
  return card?.members.find(matches)
}

const cardElement = (page: HTMLElement, key: string) =>
  page.querySelector<HTMLElement>(cardSelector({ cardKey: key }))

function playLap(page: HTMLElement, target: string, title: string, origin?: Origin) {
  const lap = document.createElement('span')
  lap.className = styles.victoryLap
  lap.dataset.victoryLap = ''
  lap.setAttribute('aria-hidden', 'true')
  for (let i = 0; i < 13; i++) {
    const particle = document.createElement('i')
    particle.style.setProperty('--particle', String(i))
    lap.append(particle)
  }
  const destination = cardElement(page, target)
  // Home has just mounted after a session closes. Reveal the finished card before the lap starts.
  if (!origin) destination?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const bounds = destination?.getBoundingClientRect()
  const viewport = page.parentElement?.getBoundingClientRect()
  const board = destination?.closest(`.${styles.board}`)?.getBoundingClientRect()
  if (destination && bounds && viewport && board &&
      bounds.bottom >= viewport.top && bounds.top <= viewport.bottom &&
      bounds.right >= board.left && bounds.left <= board.right) {
    destination.append(lap)
  } else if (!origin) {
    lap.classList.add(styles.departed, styles.returned)
    if (viewport) {
      lap.style.left = `${viewport.left + viewport.width / 2}px`
      lap.style.top = `${viewport.bottom}px`
      lap.style.maxWidth = `${viewport.width * 0.9}px`
    }
    lap.dataset.title = title
    page.append(lap)
  } else {
    // Previous work can be folded or scrolled out of view. Trace the old outline without revealing it.
    lap.classList.add(styles.departed)
    lap.dataset.title = origin.title
    const { left, top, width, height, right, bottom } = origin.bounds
    if (viewport) {
      const edges = [viewport.top - top, right - viewport.right, bottom - viewport.bottom, viewport.left - left]
      lap.style.clipPath = `inset(${edges.map((n) => n + 'px').join(' ')})`
    }
    Object.assign(lap.style, {
      left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
    })
    page.append(lap)
  }
  return lap
}

/** Play on the rendered destination card, after both the write and its board refresh. */
export function useVictoryLap(
  page: RefObject<HTMLDivElement>,
  families: SessionFamily[],
  cards: ReturnType<typeof partitionCards>,
  layout: BoardLayout,
  arrival?: VictoryLap,
  arriving?: SessionFamily[],
) {
  const covered = useCovered()
  const generation = useRef(0)
  const pending = useRef(new Map<string, Completion>())
  const active = useRef(new Map<string, HTMLElement>())
  const flush = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const motion = window.matchMedia?.(REDUCED_MOTION)
    const clear = () => {
      generation.current++
      pending.current.clear()
      for (const lap of active.current.values()) lap.remove()
      active.current.clear()
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') clear() }
    const onMotion = () => { if (motion?.matches) clear() }
    document.addEventListener('visibilitychange', onVisibility)
    motion?.addEventListener('change', onMotion)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      motion?.removeEventListener('change', onMotion)
      clear()
    }
  }, [covered])

  // Navigation replaces this intent on every visit. Enqueue it once without a
  // shell update. Uncovering Home must not replay a previously received lap.
  useLayoutEffect(() => {
    if (arrival && canCelebrate(covered)) pending.current.set(arrival.key, { ...arrival })
  }, [arrival]) // eslint-disable-line react-hooks/exhaustive-deps

  // The write acknowledgement and the refreshed board can arrive in either order.
  // Try both without forcing a board render just to start a CSS animation.
  const playReady = useCallback(() => {
    if (!page.current || !pending.current.size) return
    for (const [key, completion] of pending.current) {
      const { id, target: original, origin, marked, detachedAt } = completion
      if (detachedAt !== undefined && performance.now() - detachedAt > REKEY_GRACE_MS) {
        pending.current.delete(key)
        continue
      }
      let card = cards.byId.get(id) ?? cards.byKey.get(boardCardKey(layout, key))
      // Prefer the group as Home displays it when the completed member is visible.
      if (!origin && arriving?.length && !completedFamily(card, completion)) {
        card = arrangeBoard(arriving, layout).find((c) => completedFamily(c, completion))
      }
      const family = completedFamily(card, completion)
      const group = card?.kind === 'group' ? card.members : undefined
      const split = original !== key && card?.key !== original
      if (!card || !family || (split && !layout.groups.some((g) => groupCardKey(g.id) === original))) {
        pending.current.delete(key)
        continue
      }
      const members = familyMembers(family)
      // Wait for the saved stamps, however late the board read arrives. A new stamp
      // that was already overtaken by fresh activity settles without celebrating.
      if (members.some(({ row, placement }) => !placement.done &&
        (marked.get(row.cardKey) === row.markedDoneAt || marked.get(row.id) === row.markedDoneAt))) continue
      const complete = members.every((m) => m.placement.done)
      if (split && complete) {
        // The row and layout refresh independently. If the layout arrived
        // first, only a replacement key can reunite this family with its group.
        if (family.row.cardKey === key) {
          completion.detachedAt ??= performance.now()
          continue
        }
        if (boardCardKey(layout, key) === original) continue
      }
      pending.current.delete(key)
      if (detachedAt !== undefined && family.row.cardKey === key) continue
      if (split || !complete || !card.done) continue
      const target = card.key
      if (group?.some((f) => f.children.some((child) => !child.placement.done))) continue
      active.current.get(target)?.remove()
      const lap = playLap(page.current, target, cardTitle(card), origin)
      lap.addEventListener('animationend', (event) => {
        if (event.target !== lap) return
        lap.remove()
        if (active.current.get(target) === lap) active.current.delete(target)
      })
      active.current.set(target, lap)
    }
  }, [page, cards, layout, arriving])

  useLayoutEffect(() => {
    for (const [key, lap] of active.current) {
      if (!lap.isConnected) active.current.delete(key)
    }
  })

  // Drag and other UI-only commits cannot settle a pending save.
  useLayoutEffect(() => {
    flush.current = playReady
    playReady()
  }, [playReady, arrival])

  return (row: OutsideRow, done: boolean) => {
    const family = familyOf(families, row.id)
    if (!family || !page.current || !canCelebrate(covered)) return
    const key = family.row.cardKey
    const target = boardCardKey(layout, key)
    if (!done) {
      pending.current.delete(key)
      active.current.get(target)?.remove()
      active.current.delete(target)
    }
    // Even a checked parent can still offer Mark all done for its children.
    const source = cardElement(page.current, target)
    const card = cards.byKey.get(target)
    if (!source || !card) return
    const origin = { bounds: source.getBoundingClientRect(), title: cardTitle(card) }
    const visit = generation.current
    return (rows: readonly OutsideRow[]) => {
      if (visit !== generation.current || !canCelebrate(covered)) return
      pending.current.set(key, { ...savedLap(family.row, layout, rows), origin })
      flush.current()
    }
  }
}
