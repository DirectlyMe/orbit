import { mkdirSync, readdirSync, readFileSync, watch } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { BrowserWindow, nativeTheme } from 'electron'
import { errorMessage } from '../shared/errors'
import { AGENT_PREFERRED_KEY, ONBOARDED_KEY, ONBOARDING_PENDING_KEY, wasOnboarded } from '../shared/agents'
import { APPEARANCE_KEY, checkThemeFile, checkWindowGround, GROUNDS, SYSTEM_COLOR, themeFileLevels, type ThemeFiles, type ThemeKind, WINDOW_GROUND_KEY, type WindowGround } from '../shared/themes'
import { isMissing } from './fsErrors'
import { getSetting, setSetting } from './store/settings'
import { pollFiles, watchOrFallback } from './watchFallback'

function themeNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter(name => name.endsWith('.json')).sort()
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

/**
 * The theme files in `dir`, checked: every `*.json` file's themes, or why the file was rejected. A rejected file is
 * logged and listed, never skipped silently. A folder that does not exist yet holds none.
 */
export function readThemeFiles(dir: string): ThemeFiles {
  const result: ThemeFiles = { themes: [], errors: [] }
  for (const file of themeNames(dir)) {
    let text = ''
    try {
      text = readFileSync(join(dir, file), 'utf8')
      for (const def of checkThemeFile(text)) result.themes.push({ file, def })
    } catch (err) {
      const message = errorMessage(err)
      console.warn(`[themes] ${file} rejected: ${message}`)
      result.errors.push({ file, message, levels: themeFileLevels(text) })
    }
  }
  return result
}

type ObserveThemes = (dir: string, change: () => void, fail: (error: unknown) => void) => { close(): void }

const watchFolder: ObserveThemes = (dir, change, fail) =>
  watch(dir, { persistent: false }, change).on('error', fail)

/** Calls onChange once per burst whenever a file in `dir` is added, edited or removed. Creates the folder. */
export function watchThemes(
  dir: string,
  onChange: () => void,
  burstMs = 100,
  observe = watchFolder,
): () => void {
  mkdirSync(dir, { recursive: true })
  let pending: NodeJS.Timeout | undefined
  const watcher = watchOrFallback(
    (change, fail) => observe(dir, change, fail),
    () => {
      if (pending) return
      pending = setTimeout(() => {
        pending = undefined
        onChange()
      }, burstMs)
      pending.unref()
    },
    (change, error, wasWatching) => {
      console.warn(`[themes] watching ${dir} failed, polling: ${errorMessage(error)}`)
      if (wasWatching) change()
      return pollFiles(() => themeNames(dir).map(name => join(dir, name)),
        change, err => console.warn(`[themes] polling ${dir} failed: ${errorMessage(err)}`))
    },
  )
  return () => { watcher.close(); clearTimeout(pending) }
}

/** The ground the renderer last drew, for a new window; the default dark before any was saved or when unreadable. */
export function savedGround(db: DatabaseSync): WindowGround {
  const raw = getSetting(db, WINDOW_GROUND_KEY)
  if (raw === null) return GROUNDS.dark
  try {
    return checkWindowGround(JSON.parse(raw))
  } catch (err) {
    console.warn(`[themes] saved window ground unreadable, drawing the default: ${errorMessage(err)}`)
    return GROUNDS.dark
  }
}

/**
 * Launch: reads the Mac's light or dark (System Settings > Appearance) while nativeTheme still answers for the Mac, and
 * on a first run with no color theme stored, starts Orbit on its own theme of that kind (the window opening on its
 * ground), which setup's theme step then shows as picked. Then pins the native theme to the ground as last drawn: from
 * there on nativeTheme answers for Orbit's color theme. A finished setup keeps whatever it has, chosen or not. A seed
 * that cannot be stored is logged and the launch goes on, on the default dark, as before there was a seed.
 */
export function startThemes(db: DatabaseSync): void {
  const system: ThemeKind = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  try {
    const firstRun = !wasOnboarded(getSetting(db, ONBOARDED_KEY), getSetting(db, AGENT_PREFERRED_KEY), getSetting(db, ONBOARDING_PENDING_KEY))
    if (firstRun && getSetting(db, APPEARANCE_KEY) === null) {
      setSetting(db, APPEARANCE_KEY, JSON.stringify({ color: SYSTEM_COLOR[system] }))
      setSetting(db, WINDOW_GROUND_KEY, JSON.stringify(GROUNDS[system]))
    }
  } catch (err) {
    console.warn(`[themes] first run's color theme not stored, starting on the default: ${errorMessage(err)}`)
  }
  nativeTheme.themeSource = savedGround(db).kind
}

/** Takes the ground the renderer drew: saved for the next launch, and painted now (native light or dark, open windows). */
export function setGround(db: DatabaseSync, value: unknown): void {
  const ground = checkWindowGround(value)
  setSetting(db, WINDOW_GROUND_KEY, JSON.stringify(ground))
  nativeTheme.themeSource = ground.kind
  for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(ground.background)
}
