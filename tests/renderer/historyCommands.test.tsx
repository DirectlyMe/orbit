import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { App } from '../../src/renderer/App'
import { createFixtureBridge } from '../../src/renderer/fixtures/orbit.fixture'
import { HistoryButtons } from '../../src/renderer/tabs/HistoryButtons'
import { defaults, historyKey, readHistory, type Direction } from '../../src/renderer/tabs/historyShortcuts'
import { openSettingsSection } from './settingsPage'

it('dispatches each bracket and alias once with text focus, including mapped keys, without taking text navigation', () => {
  const back = vi.fn()
  const forward = vi.fn()
  render(<><textarea /><HistoryButtons unread={false} toggle={null} {...{ back, forward }} menu={undefined} preferences={defaults} blocked={false} /></>)
  const box = screen.getByRole('textbox')
  box.focus()
  for (const key of ['[', ']']) {
    const code = key === '[' ? 'BracketLeft' : 'BracketRight'
    expect(fireEvent.keyDown(box, { metaKey: true, key, code })).toBe(false)
    expect(fireEvent.keyDown(box, { metaKey: true, key, code: 'Unidentified' })).toBe(false)
    expect(fireEvent.keyDown(box, { metaKey: true, altKey: true, key: '“', code })).toBe(false)
    for (const flags of [{ repeat: true }, { shiftKey: true }, { ctrlKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(box, { metaKey: true, key, code, ...flags })).toBe(true)
    }
    expect(fireEvent.keyDown(box, { key, code })).toBe(true)
  }
  for (const key of ['ArrowLeft', 'ArrowRight']) expect(fireEvent.keyDown(box, { key, metaKey: true })).toBe(true)
  expect(back).toHaveBeenCalledTimes(3)
  expect(forward).toHaveBeenCalledTimes(3)
})

it('shares availability and guards across toolbar, keyboard and menu', async () => {
  let invoke: (dir: Direction) => void
  const menu = { update: vi.fn(), subscribe: (cb: typeof invoke) => { invoke = cb; return () => {} } }
  const back = vi.fn()
  const buttons = (blocked: boolean) => <HistoryButtons unread={false} toggle={null} {...{ back, menu, blocked }} forward={null} preferences={defaults} />
  const view = render(buttons(false))
  const button = screen.getByRole('button', { name: 'Navigate back' })
  expect(menu.update).toHaveBeenLastCalledWith({
    back: { enabled: true, shortcut: '⌘[' }, forward: { enabled: false, shortcut: '⌘]' },
  })
  invoke!('back')
  expect(back).toHaveBeenCalledOnce()
  const check = () => {
    expect(button).toBeDisabled()
    expect(menu.update).toHaveBeenLastCalledWith({
      back: { enabled: false, shortcut: '⌘[' }, forward: { enabled: false, shortcut: '⌘]' },
    })
    invoke('back')
    fireEvent.click(button)
    fireEvent.keyDown(window, { metaKey: true, key: '[' })
    expect(back).toHaveBeenCalledOnce()
  }
  fireEvent.compositionStart(document.body)
  check()
  fireEvent.compositionEnd(document.body)
  expect(button).toBeEnabled()
  fireEvent.blur(window)
  check()
  fireEvent.focus(window)
  expect(button).toBeEnabled()
  view.rerender(buttons(true))
  check()
  view.rerender(<>{buttons(false)}<div role="dialog" /></>)
  await waitFor(check)
})

it('records, validates, persists and resets shortcuts and toggles in General', async () => {
  const bridge = createFixtureBridge()
  render(<App bridge={bridge} />)
  const panel = within(await openSettingsSection('General'))
  const button = (name: string) => panel.getByRole('button', { name })
  const add = button('Add Back shortcut')
  fireEvent.click(add)
  fireEvent.keyDown(add, { metaKey: true, ctrlKey: true, key: 'p' })
  expect(panel.getByRole('alert')).toHaveTextContent('reserved')
  fireEvent.keyDown(add, { metaKey: true, key: 'k' })
  expect(panel.getByRole('alert')).toHaveTextContent('reserved')
  fireEvent.keyDown(add, { metaKey: true, altKey: true, code: 'KeyU', key: 'Dead' })
  expect(panel.getByRole('alert')).toHaveTextContent('reserved')
  fireEvent.keyDown(add, { metaKey: true, key: ']' })
  expect(panel.getByRole('alert')).toHaveTextContent('Forward')
  fireEvent.keyDown(add, { metaKey: true, key: 'j' })
  const replace = button('Replace Forward ⌘]')
  fireEvent.click(replace)
  fireEvent.keyDown(replace, { metaKey: true, key: 'l' })
  fireEvent.click(within(panel.getByRole('radiogroup', { name: 'Mouse buttons' })).getByRole('radio', { name: 'Off' }))
  expect(await readHistory(bridge.settings)).toEqual({
    ...defaults, back: [...defaults.back, '⌘J'], forward: ['⌘L', '⌥⌘]'], mouseEnabled: false,
  })
  expect(screen.getByRole('button', { name: 'Navigate back' })).toHaveAttribute('title', 'Back (⌘[, ⌥⌘[, ⌘J)')
  fireEvent.click(button('Reset Back shortcuts'))
  fireEvent.click(button('Reset Forward shortcuts'))
  expect(JSON.parse((await bridge.settings.get(historyKey))!)).toEqual({ ...defaults, mouseEnabled: false })
})

it('uses saved bindings after launch and falls back for conflicting stored commands', async () => {
  const saved = { ...defaults, back: ['⌘J'], trackpadEnabled: false }
  const bridge = createFixtureBridge({ settings: { [historyKey]: JSON.stringify(saved) } })
  render(<App bridge={bridge} />)
  await openSettingsSection('General')
  const tabs = screen.getByRole('tablist', { name: 'Settings sections' })
  expect(within(screen.getByRole('radiogroup', { name: 'Trackpad swipes' })).getByRole('radio', { name: 'Off' }))
    .toHaveAttribute('aria-checked', 'true')
  expect(fireEvent.keyDown(window, { metaKey: true, key: '[' })).toBe(true)
  expect(tabs).toBeVisible()
  expect(fireEvent.keyDown(window, { metaKey: true, key: 'j' })).toBe(false)
  await waitFor(() => expect(screen.queryByRole('tablist', { name: 'Settings sections' })).toBeNull())
  await bridge.settings.set(historyKey, JSON.stringify({ ...saved, forward: saved.back }))
  expect(await readHistory(bridge.settings)).toEqual(defaults)
})

it('keeps the unread alias and sends a side press to the current visit after the destination changes', () => {
  const toggle = vi.fn()
  const old = vi.fn()
  const next = vi.fn()
  const buttons = (back: () => void) => (
    <HistoryButtons unread={false} toggle={toggle} back={back} forward={null} menu={undefined} preferences={defaults} blocked={false} />
  )
  const view = render(buttons(old))
  const unread = { metaKey: true, altKey: true, code: 'KeyU', key: 'Dead' }
  fireEvent.keyDown(window, unread)
  fireEvent.keyDown(window, { ...unread, repeat: true })
  expect(toggle).toHaveBeenCalledOnce()
  view.rerender(buttons(next))
  fireEvent.mouseDown(document.body, { button: 3 })
  expect(old).not.toHaveBeenCalled()
  expect(next).toHaveBeenCalledOnce()
})

it('lets a customized Control-Command-K navigate without focusing search', async () => {
  const saved = { ...defaults, back: ['⌃⌘K'] }
  const bridge = createFixtureBridge({ settings: { [historyKey]: JSON.stringify(saved) } })
  render(<App bridge={bridge} />)
  const panel = await openSettingsSection('General')
  fireEvent.keyDown(window, { metaKey: true, ctrlKey: true, key: 'k' })
  await waitFor(() => expect(panel).not.toBeInTheDocument())
  expect(screen.queryByRole('dialog', { name: 'Search Orbit' })).toBeNull()
  fireEvent.keyDown(window, { metaKey: true, key: 'k' })
  expect(await screen.findByRole('combobox', { name: 'Search' })).toHaveFocus()
})
