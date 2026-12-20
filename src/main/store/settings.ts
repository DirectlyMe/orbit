import type { DatabaseSync } from 'node:sqlite'
import { SENDING, sendingOf, type SettingKey } from '../../shared/settingKeys'
import { afterCommit, stmt, transaction } from './db'
import { keepNotice } from './sessionNotices'

/** Before this time an older Orbit may have pruned recorded waits. */
export const HOURS_WAITS_SINCE = 'hours.waitsSince'

export function getSetting(db: DatabaseSync, key: SettingKey): string | null {
  const row = stmt(db, 'SELECT value FROM settings WHERE key = ?').get(key) as { value: string | null } | undefined
  return row?.value ?? null
}

/** Per database: what hears a sending notice kept (onSendingNotice). */
const sendingListeners = new WeakMap<DatabaseSync, () => void>()

/**
 * Has `listener` hear each sending notice setSetting keeps, once its write commits: the app shows it on the desktop
 * (Notifications.takeUnshownSending). One per database.
 */
export function onSendingNotice(db: DatabaseSync, listener: () => void): void {
  sendingListeners.set(db, listener)
}

/**
 * Writes a setting. Every write goes through here, so when it turns a sending setting (SENDING) from off to on, by any
 * path, it keeps that setting's notice in the bell, not yet shown on the desktop, in the same transaction, and tells the
 * listener once that commits. A write that leaves it on, or turns it off, keeps none.
 */
export function setSetting(db: DatabaseSync, key: SettingKey, value: string): void {
  const write = () => stmt(db, 'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  const id = sendingOf(key)
  if (!id) {
    write()
    return
  }
  const sending = SENDING[id]
  const sendingNow = () => sending.on((k) => getSetting(db, k))
  transaction(db, () => {
    const before = sendingNow()
    write()
    if (before || !sendingNow()) return
    keepNotice(db, { title: sending.title, body: sending.body, session: '', link: '', at: Date.now(), sending: id })
    afterCommit(db, () => sendingListeners.get(db)?.())
  })
}
