/**
 * Watching named files through their folders, so a file that is replaced, or not there yet, is still seen: the Agents
 * tab's stores (app.ts) and Orbit's Codex server log (codex/remoteControl.ts). Electron-free.
 */
import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { errorMessage } from '../shared/errors'
import { isMissing } from './fsErrors'
import { pollFiles, watchOrFallback } from './watchFallback'

/** A folder watch: calls back with the changed file's name (null when the platform does not say). */
export type WatchFolder = (folder: string, onEvent: (name: string | null) => void) => Pick<FSWatcher, 'close' | 'on'>

const watchFolder: WatchFolder = (folder, onEvent) =>
  watch(folder, { persistent: false }, (_event, name) => onEvent(name === null ? null : name.toString()))

/**
 * Calls `onChange` on each write to one of `paths` (a store and its SQLite -wal, say); the caller collects a burst.
 * Watches each path's folder, not recursively, and counts only those file names, so the store's other files (its -shm,
 * which a reader's own open touches) never count. A folder that does not exist is not watched (the provider is not
 * installed, the log not written yet). Returns what stops every watch; nothing is told after it. `watch` is for tests.
 */
export function watchFiles(paths: string[], onChange: () => void, watch: WatchFolder = watchFolder): () => void {
  const byFolder = new Map<string, Set<string>>()
  for (const path of paths) {
    const names = byFolder.get(dirname(path)) ?? new Set<string>()
    names.add(basename(path))
    byFolder.set(dirname(path), names)
  }
  const watchers = [...byFolder].map(([folder, names]) => watchOrFallback(
    (change, fail) => {
      const watcher = watch(folder, name => {
        // An unnamed event still counts: a missed change would leave the reader stale.
        if (name === null || names.has(name)) change()
      })
      watcher.on('error', fail)
      return watcher
    },
    onChange,
    (change, error, wasWatching) => {
      if (isMissing(error)) return
      console.warn(`[orbit] watching ${folder} failed: ${errorMessage(error)}`)
      if (wasWatching) change()
      return pollFiles(() => [...names].map(name => join(folder, name)), change,
        err => console.warn(`[orbit] polling ${folder} failed: ${errorMessage(err)}`))
    },
  ))
  return () => { for (const watcher of watchers) watcher.close() }
}
