import { app, BrowserWindow, ipcMain, Menu, MenuItem, type WebContents } from 'electron'
import { HISTORY_AVAILABILITY_CHANNEL, HISTORY_COMMAND_CHANNEL, type HistoryDirection } from '../shared/navigate'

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
      if (contents?.isFocused()) contents.send(HISTORY_COMMAND_CHANNEL, direction)
    },
  })
  const back = item('Back', 'back')
  const forward = item('Forward', 'forward')
  const go = new Menu()
  go.append(back)
  go.append(forward)
  menu.append(new MenuItem({ label: 'Go', submenu: go }))
  Menu.setApplicationMenu(menu)
  const availability = new WeakMap<WebContents, { back: boolean; forward: boolean }>()
  const refresh = () => {
    const focused = BrowserWindow.getFocusedWindow()
    const state = focused && availability.get(focused.webContents)
    back.enabled = !!state?.back
    forward.enabled = !!state?.forward
  }
  ipcMain.on(HISTORY_AVAILABILITY_CHANNEL, ({ sender, senderFrame }, previous: boolean, next: boolean) => {
    if (senderFrame !== sender.mainFrame || !BrowserWindow.fromWebContents(sender)) return
    availability.set(sender, { back: previous === true, forward: next === true })
    refresh()
  })
  app.on('browser-window-focus', refresh)
  app.on('browser-window-blur', () => { back.enabled = forward.enabled = false })
  app.on('render-process-gone', (_, contents) => {
    availability.delete(contents)
    refresh()
  })
}
