import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Scorecard } from '../../src/renderer/agents/Scorecard'
import { Agents } from '../../src/renderer/agents/Agents'
import * as weekly from '../../src/renderer/agents/weekly'
import { summarize } from '../../src/renderer/agents/weekly'
import type { StandingAgent } from '../../src/shared/standing'
import type { ChangeEvent } from '../../src/shared/types'
import type { DraftList, PortableBridge } from '../../src/shared/portableAgents'

const monday = Date.parse('2026-12-21T05:00:00Z')
const now = monday + 3600000
const attempt = {
  id: 'one', at: monday, trigger: 'scheduled', outcome: 'completed', runId: 'r', sessionLink: null,
  costUsd: 2, activeMs: 120000,
} as const
const snapshot = { folder: '/Projects/Atlas', provider: 'codex' as const, history: [attempt] }
const entry = { id: 'a', name: 'Reviewer', snapshot }
const assumptions = { minutes: { a: 15 }, useful: { one: monday }, rate: 60 }

it('keeps time saved separate from execution, charges for unconfirmed runs and withholds incomplete totals', () => {
  expect(summarize(entry, monday, now, assumptions)).toMatchObject({ cost: 2, runtime: 120000, net: 13, saved: 900000, roi: 6.5 })
  expect(summarize(entry, monday, now, { ...assumptions, useful: {} })).toMatchObject({ net: -2, saved: 0, roi: -1 })
  const free = { ...snapshot, history: [{ ...attempt, costUsd: 0 }] }
  expect(summarize({ ...entry, snapshot: free }, monday, now, assumptions)).toMatchObject({ net: 15, roi: null })
  const unpriced = { ...snapshot, history: [{ ...attempt, costUsd: null }] }
  expect(summarize({ ...entry, snapshot: unpriced }, monday, now, assumptions)).toMatchObject({ net: null, roi: null, runtime: 120000, saved: 900000 })
  const full = { ...snapshot, history: Array.from({ length: 10 }, (_, i) => ({ ...attempt, id: String(i) })) }
  expect(summarize({ ...entry, snapshot: full }, monday, now, assumptions))
    .toMatchObject({ count: 10, partial: true, runtime: null, cost: null, net: null, saved: null })
})

const latest = { id: 'latest', at: new Date(now).toISOString(), result: 'ok' as const, opens: true }
const external: StandingAgent = {
  key: 'claude-desktop:brief', name: 'Brief', provider: 'claude', source: 'claude-desktop',
  schedule: '0 9 * * *', enabled: true, state: 'scheduled', lastRun: latest, nextRunAt: null,
  runs: [{ ...latest, id: 'old', at: new Date(monday - 1).toISOString() }], opens: true, freshness: { kind: 'live' },
}

it('counts a provider trigger ahead of its listing only once as the listing catches up', () => {
  const row = { id: external.key, name: external.name, external }
  expect(summarize(row, monday, now, assumptions).count).toBe(1)
  expect(summarize({ ...row, external: { ...external, runs: [latest] } }, monday, now, assumptions).count).toBe(1)
  const sunday = { ...latest, at: new Date(monday - 1).toISOString() }
  expect(summarize({ ...row, external: { ...external, runs: [sunday] } }, monday, now, assumptions).count).toBe(0)
})

function mount() {
  const data: DraftList = {
    drafts: [{ id: 'a', revision: 1, updatedAt: new Date(now).toISOString(),
      definition: { schemaVersion: 2, name: entry.name, instructions: 'Review new work.' } }],
    portfolio: { a: { ...snapshot, history: [attempt, { ...attempt, id: 'old', at: monday - 1 }] } },
    problems: [], model: null,
  }
  let change: (event: ChangeEvent) => void
  const list = vi.fn(async (ids?: string[]) => {
    const next = structuredClone(data)
    if (ids) next.portfolio = Object.fromEntries(Object.entries(next.portfolio!).filter(([id]) => ids.includes(id)))
    return next
  })
  const bridge = {
    portable: { list } as unknown as PortableBridge,
    onChange: (cb: typeof change) => { change = cb; return () => {} },
  }
  const standing = { agents: [external], problems: [] }
  const view = (focus?: { key: string }, at = now) => <Agents bridge={bridge} timeZone="America/New_York" focus={focus ?? null}
    standing={standing}
    errors={[]} running={[]} now={at} onRefresh={vi.fn()} onOpen={vi.fn()} onGoTo={vi.fn()} />
  const { rerender } = render(view())
  return { list, data, boardChange: () => rerender(view(undefined, now + 10)), focus: (key?: string) => rerender(view(key ? { key } : undefined)), emit: (event: ChangeEvent) => act(async () => change(event)) }
}

it('combines Home filters, reviews only results since local Monday and recalculates with local assumptions', async () => {
  mount()
  await screen.findByText('Reviewer')
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Managed by Orbit')
  click('Anthropic only')
  expect(screen.queryByText('Reviewer')).toBeNull()
  click('Anthropic only')
  fireEvent.click(screen.getByText('Reviewer'))
  expect(screen.getAllByRole('button', { name: /Open session for/ })[0]!.querySelector('svg')).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox', { name: /Useful result/ }))
  click('Adjust assumptions')
  fireEvent.change(screen.getByLabelText('Reviewer minutes saved'), { target: { value: '15' } })
  const table = within(screen.getByRole('table', { name: 'Weekly agent value' }))
  expect(table.getByText('650%')).toBeVisible()
  expect(table.getByText('$13.00')).toBeVisible()
  fireEvent.change(screen.getByRole('slider'), { target: { value: '100' } })
  expect(table.getByText('$23.00')).toBeVisible()
  expect(table.getByText('2m')).toBeVisible()
  expect(table.getByText('15m')).toBeVisible()
  click('Reset assumptions')
  expect(table.getByText('Set minutes saved')).toBeVisible()
})

it('keeps a search result visible alongside the unsaved editor after consuming the landing', async () => {
  const { focus } = mount()
  fireEvent.click(await screen.findByText('Reviewer'))
  fireEvent.click(screen.getByRole('button', { name: 'Manage agent' }))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Unsaved' } })
  focus(external.key)
  focus()
  expect(screen.getByText('Brief')).toBeVisible()
  expect(screen.getByLabelText('Name')).toHaveValue('Unsaved')
})

it('coalesces hidden changes, patching only linked sessions even when pricing arrives after completion', async () => {
  const { list, data, emit } = mount()
  await screen.findByText('Reviewer')
  expect(list).toHaveBeenCalledTimes(1)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    data.portfolio!.a!.history[0]!.outcome = 'handed_off'
    await emit({ kind: 'portable' })
    await emit({ kind: 'managed' })
    expect(list).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(list).toHaveBeenCalledTimes(2)
    await emit({ kind: 'sessions', runIds: ['elsewhere'] })
    expect(list).toHaveBeenCalledTimes(2)
    data.portfolio!.a!.history[0]!.outcome = 'completed'
    await emit({ kind: 'sessions', runIds: ['r'] })
    expect(list).toHaveBeenCalledTimes(3)
    expect(list).toHaveBeenLastCalledWith(['a'])
    data.portfolio!.a!.history[0]!.costUsd = 6
    await emit({ kind: 'sessions', runIds: ['r'] })
    expect(screen.getByText('$6.00 API est.')).toBeVisible()
    expect(list).toHaveBeenCalledTimes(4)
    expect(list).toHaveBeenLastCalledWith(['a'])
    await emit({ kind: 'managed', agentId: 'a' })
    expect(list).toHaveBeenCalledTimes(5)
    expect(list).toHaveBeenLastCalledWith(['a'])
  } finally { hidden.mockRestore() }
})

it('renders just the card with new coverage and ignores a late handoff after archive', async () => {
  const { list, data, emit, boardChange } = mount()
  await screen.findByText('Reviewer')
  data.drafts.push({ ...data.drafts[0]!, id: 'b', definition: { schemaVersion: 2, name: 'Second', instructions: 'Inspect updates.' } })
  data.portfolio!.b = { ...snapshot, history: [{ ...attempt, runId: 'other' }] }
  await emit({ kind: 'portable' })
  const renders = vi.spyOn(weekly, 'activity')
  try {
    boardChange()
    data.portfolio!.a!.history[0]!.costUsd = 7
    await emit({ kind: 'managed-coverage', agentIds: ['a'] })
    expect(list).toHaveBeenLastCalledWith(['a'])
    expect(screen.getByText('$7.00 API est.')).toBeVisible()
    expect(renders.mock.calls.map(([s]) => s.id)).toEqual(['a'])
  } finally { renders.mockRestore() }
  delete data.portfolio!.a
  data.drafts.shift()
  await emit({ kind: 'portable', archivedId: 'a' })
  const count = list.mock.calls.length
  await emit({ kind: 'managed', agentId: 'a' })
  expect(list).toHaveBeenCalledTimes(count)
  expect(screen.getByText('Second')).toBeVisible()
})

it('opens the provider card independently of its app link and closes its detail panel', async () => {
  mount()
  await screen.findByText('Reviewer')
  fireEvent.click(screen.getByRole('button', { name: 'Brief' }))
  const panel = within(screen.getByRole('complementary', { name: 'Brief' }))
  expect(panel.getByRole('button', { name: 'Open Brief' })).toBeEnabled()
  fireEvent.click(panel.getByRole('button', { name: 'Close panel' }))
  expect(screen.queryByRole('complementary')).toBeNull()
})

it('keeps assumptions closed on entry to ROI until explicitly opened', async () => {
  mount()
  await screen.findByText('Reviewer')
  const view = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
  const panel = () => screen.queryByRole('complementary', { name: 'Assumptions' })
  view('ROI')
  expect(panel()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show assumptions' }))
  expect(panel()).toBeVisible()
  view('Overview')
  view('ROI')
  expect(panel()).toBeNull()
})

it('opens the agent panel from both a metric and the name button in the ROI row', async () => {
  mount()
  await screen.findByText('Reviewer')
  fireEvent.click(screen.getByRole('radio', { name: 'ROI' }))
  const row = within(screen.getByRole('row', { name: /Reviewer/ }))
  fireEvent.click(row.getByRole('cell', { name: '2m' }))
  expect(screen.getByRole('complementary', { name: 'Reviewer' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))
  fireEvent.click(row.getByRole('button', { name: 'Reviewer' }))
  expect(screen.getByRole('complementary', { name: 'Reviewer' })).toBeVisible()
})

it('opens the panel from the activity cell of an unconfigured ROI draft', async () => {
  const { data, emit } = mount()
  await screen.findByText('Reviewer')
  delete data.portfolio!.a
  await emit({ kind: 'portable' })
  fireEvent.click(screen.getByRole('radio', { name: 'ROI' }))
  fireEvent.click(screen.getByRole('cell', { name: 'No attempts this week' }))
  const panel = within(screen.getByRole('complementary', { name: 'Reviewer' }))
  expect(panel.getByText('Review new work.')).toBeVisible()
  expect(panel.getByRole('button', { name: 'Manage agent' })).toBeEnabled()
})

it('groups ROI by manager and keeps activity-only provider rows out of the return calculation', async () => {
  mount()
  await screen.findByText('Reviewer')
  fireEvent.click(screen.getByRole('radio', { name: 'ROI' }))
  const managed = within(screen.getByRole('region', { name: 'Orbit Managed' }))
  expect(managed.getByRole('table')).toHaveTextContent('Reviewer')
  expect(managed.getByRole('table')).not.toHaveTextContent('Brief')
  const provider = within(screen.getByRole('region', { name: '3rd Party Agents' }))
  expect(provider.getByText('Activity only')).toBeVisible()
  fireEvent.click(provider.getByRole('button', { name: /Brief.*1 attempt/ }))
  expect(screen.getByRole('complementary', { name: 'Brief' })).toHaveTextContent('Provider history includes activity only')
})

it('calculates portfolio ROI from totals, sorts by return and excludes incomplete evidence', () => {
  const rows = [2, 8, null].map((costUsd, i) => summarize({
    ...entry, id: String(i), name: 'Agent ' + i, snapshot: { ...snapshot, history: [{ ...attempt, costUsd }] },
  }, monday, now, { ...assumptions, minutes: { [i]: 15 } }))
  render(<Scorecard rows={rows} select={vi.fn()} />)
  expect(screen.getByText('200%')).toBeVisible()
  expect(screen.getByText(/2 of 3 agents included/)).toBeVisible()
  const table = within(screen.getByRole('table'))
  const sort = table.getByRole('button', { name: 'ROI' })
  fireEvent.click(sort)
  expect(table.getAllByRole('rowheader').map(el => el.querySelector('button')?.textContent)).toEqual(['Agent 0', 'Agent 1', 'Agent 2'])
  fireEvent.click(sort)
  expect(table.getAllByRole('rowheader').map(el => el.querySelector('button')?.textContent)).toEqual(['Agent 1', 'Agent 0', 'Agent 2'])
})
