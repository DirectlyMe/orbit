import { app, BrowserWindow, ipcMain, Menu, MenuItem, type WebContents } from 'electron'
import { HISTORY_AVAILABILITY_CHANNEL, HISTORY_COMMAND_CHANNEL, type HistoryDirection, type HistoryMenuState } from '../shared/navigate'

export function attachHistoryMenu() {
  if (process.platform !== 'darwin') return
  const menu = Menu.getApplicationMenu()
  if (!menu) return
  // Only the renderer handles accelerators. Native accelerators would intercept composition
  // and shortcut recording before keydown reaches the focused control.
  const item = (label: string, direction: HistoryDirection) => new MenuItem({
    label, enabled: false,
    click: () => {
      const contents = BrowserWindow.getFocusedWindow()?.webContents
      contents?.send(HISTORY_COMMAND_CHANNEL, direction)
    },
  })
  const back = item('Back', 'back')
  const forward = item('Forward', 'forward')
  const go = new Menu()
  go.append(back)
  go.append(forward)
  const goMenu = new MenuItem({ label: 'Go', submenu: go })
  const windowOrHelp = menu.items.findIndex(({ role }) => /^(windowmenu|help)$/i.test(role ?? ''))
  if (windowOrHelp === -1) menu.append(goMenu)
  else menu.insert(windowOrHelp, goMenu)
  Menu.setApplicationMenu(menu)

  const states = new WeakMap<WebContents, HistoryMenuState>()
  const refresh = () => {
    const focused = BrowserWindow.getFocusedWindow()
    const state = focused && states.get(focused.webContents)
    back.enabled = state?.back.enabled === true
    forward.enabled = state?.forward.enabled === true
    if (!state) return
    // macOS lacks display-only Electron accelerators. Show the current binding in the label
    // so DOM key handling still gets first refusal during composition and shortcut recording.
    back.label = state.back.shortcut ? `Back (${state.back.shortcut})` : 'Back'
    forward.label = state.forward.shortcut ? `Forward (${state.forward.shortcut})` : 'Forward'
  }
  ipcMain.on(HISTORY_AVAILABILITY_CHANNEL, ({ sender, senderFrame }, state: HistoryMenuState | null) => {
    if (senderFrame !== sender.mainFrame || !BrowserWindow.fromWebContents(sender)) return
    if (state === null) states.delete(sender)
    else {
      if (typeof state?.back?.shortcut !== 'string' || typeof state?.forward?.shortcut !== 'string') return
      states.set(sender, state)
    }
    refresh()
  })
  app.on('browser-window-focus', refresh)
  app.on('browser-window-blur', () => { back.enabled = forward.enabled = false })
  app.on('render-process-gone', (_, contents) => {
    states.delete(contents)
    refresh()
  })
}
