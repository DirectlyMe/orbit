import { expect, it } from 'vitest'
import { destinations, dismiss, initialHistory, moveVisits, openSection, visit } from '../../src/renderer/state/history'

it('skips unavailable runs and sessions without merging distinct Home visits across reachable pages', () => {
  const history = ['shifts:expired', 'for-you', 'board', 'session:run:gone', 'agents']
    .reduce((old, key) => visit(old, key), initialHistory('board'))
  const available = (view: { kind: string }) => view.kind === 'session' || view.kind === 'shifts' ? undefined : view.kind
  expect(destinations(history, -1, available).map(target => target.index)).toEqual([3, 2, 0])
  const jumped = { ...history, at: 0 }
  expect(destinations(jumped, 1, available).map(target => target.index)).toEqual([2, 3, 5])
  expect(destinations(visit(jumped, 'sites'), 1, available)).toEqual([])
})

it('keeps the underlying thread and its position through a rename under Settings', () => {
  const thread = initialHistory('session:run:a')
  thread.entries[0].scroll = 250
  const settings = openSection(openSection(thread, 'general'), 'providers')
  const renamed = moveVisits(settings, 'session:run:a', 'session:run:b')
  expect(renamed.entries[2].page).toBe(renamed.entries[0])
  expect(renamed.entries[0]).toMatchObject({ key: 'session:run:b', scroll: 250 })
  expect(dismiss(renamed).at).toBe(0)
  expect(destinations(renamed, -1, view => view.kind).map(target => target.index)).toEqual([1, 0])
})

it('still dismisses to the original page after more sections than the history limit', () => {
  let history = initialHistory('board')
  const page = history.entries[0]
  for (let i = 0; i < 110; i++) history = openSection(history, i % 2 ? 'general' : 'appearance')
  expect(history.entries).toHaveLength(100)
  expect(dismiss(history).entries[0]).toBe(page)
})
