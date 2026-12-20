import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Notifications } from '../../src/main/notifications'
import { openDb, transaction } from '../../src/main/store/db'
import { onSendingNotice, setSetting } from '../../src/main/store/settings'
import { shownThrough, type SendingNotification } from '../../src/shared/notifications'
import { SENDING, type SendingId, type SettingKey } from '../../src/shared/settingKeys'
import { writeStaleSetting } from './helpers'

let dir: string
let file: string
let db: DatabaseSync
let heard: ReturnType<typeof vi.fn>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orbit-sending-'))
  file = join(dir, 'orbit.db')
  db = openDb(file)
  heard = vi.fn()
  onSendingNotice(db, heard)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const bell = (on = db) => new Notifications(on, '0.1.0', () => ({ releases: null, error: null }))
const sendingNotices = (on = db): SendingNotification[] => bell(on).list().filter((n): n is SendingNotification => n.kind === 'sending')

/** Each sending setting, by the key that turns it on, with what it must already have on (the dot's two keys). */
const CASES: { id: SendingId; key: SettingKey; before?: [SettingKey, string][] }[] = [
  { id: 'claudeRemoteControl', key: 'claude.remoteControl' },
  { id: 'codexRemoteControl', key: 'codex.remoteControl' },
  // The dot and its updates are each on unless turned off: turning either back on with the other on starts the updates.
  { id: 'dotUpdates', key: 'dot.updates', before: [['dot.updates', 'off']] },
  { id: 'dotUpdates', key: 'dot.enabled', before: [['dot.enabled', 'off']] },
]

describe('a notice when a setting starts sending session content', () => {
  it.each(CASES)('turning $key on keeps exactly one $id notice, unread in the bell, and tells the listener once', ({ id, key, before = [] }) => {
    for (const [k, v] of before) setSetting(db, k, v)
    expect(sendingNotices()).toEqual([])
    setSetting(db, key, 'on')
    const [notice, ...rest] = sendingNotices()
    expect(rest).toEqual([])
    expect(notice).toMatchObject({ kind: 'sending', title: SENDING[id].title, body: SENDING[id].body, section: SENDING[id].section, read: false })
    expect(heard).toHaveBeenCalledTimes(1)
    // It is shown on the desktop once: taken, it is never taken again, and stays listed.
    expect(bell().takeUnshownSending().map((n) => n.id)).toEqual([notice!.id])
    expect(bell().takeUnshownSending()).toEqual([])
    expect(sendingNotices()).toHaveLength(1)
  })

  it.each(CASES)('setting $key on again, or off, keeps no other notice', ({ key, before = [] }) => {
    for (const [k, v] of before) setSetting(db, k, v)
    setSetting(db, key, 'on')
    setSetting(db, key, 'on')
    setSetting(db, key, 'off')
    expect(sendingNotices()).toHaveLength(1)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('turns on again after being turned off: one notice for each turn-on', () => {
    setSetting(db, 'claude.remoteControl', 'on')
    setSetting(db, 'claude.remoteControl', 'off')
    setSetting(db, 'claude.remoteControl', 'on')
    expect(sendingNotices().map((n) => n.title)).toEqual([SENDING.claudeRemoteControl.title, SENDING.claudeRemoteControl.title])
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it("keeps none when the dot's updates are on but the dot stays off, and one once the dot turns on", () => {
    setSetting(db, 'dot.enabled', 'off')
    setSetting(db, 'dot.updates', 'off')
    setSetting(db, 'dot.updates', 'on')
    expect(sendingNotices()).toEqual([])
    setSetting(db, 'dot.enabled', 'on')
    expect(sendingNotices().map((n) => n.title)).toEqual([SENDING.dotUpdates.title])
  })

  it("keeps none for the dot's first on: unset, both are already on", () => {
    setSetting(db, 'dot.enabled', 'on')
    setSetting(db, 'dot.updates', 'on')
    expect(sendingNotices()).toEqual([])
    expect(heard).not.toHaveBeenCalled()
  })

  it('a launch with a setting already on posts none', () => {
    // As a database from before this launch holds it: on, with no notice kept.
    writeStaleSetting(db, 'claude.remoteControl', 'on')
    db.close()
    db = openDb(file)
    expect(bell().takeUnshownSending()).toEqual([])
    setSetting(db, 'claude.remoteControl', 'on')
    expect(sendingNotices()).toEqual([])
  })

  it('a turn-on before anything listens (a migration at launch) is shown once, at the launch, and not again at the next', () => {
    db.close()
    db = openDb(file)
    // No listener on this database yet, as when a migration writes before the app is wired.
    setSetting(db, 'codex.remoteControl', 'on')
    expect(heard).not.toHaveBeenCalled()
    expect(bell().takeUnshownSending().map((n) => n.title)).toEqual([SENDING.codexRemoteControl.title])
    db.close()
    db = openDb(file)
    expect(bell().takeUnshownSending()).toEqual([])
    expect(sendingNotices()).toHaveLength(1)
  })

  it('a write that rolls back keeps no notice and tells no one', () => {
    expect(() =>
      transaction(db, () => {
        setSetting(db, 'claude.remoteControl', 'on')
        throw new Error('rolled back')
      }),
    ).toThrow('rolled back')
    expect(sendingNotices()).toEqual([])
    expect(heard).not.toHaveBeenCalled()
  })

  it('a sending notice is marked read with the session notices the bell showed, and one after them stays unread', () => {
    const store = bell()
    store.addSessionNotice({ title: 'Done', body: '', session: 'Rename the widgets', link: 'orbit://session/claude/s1' })
    setSetting(db, 'claude.remoteControl', 'on')
    const shown = shownThrough(store.list())
    setSetting(db, 'codex.remoteControl', 'on')
    store.markAllRead(shown)
    expect(store.list().map((n) => [n.kind === 'sending' ? n.title : n.kind, n.read])).toEqual([
      [SENDING.codexRemoteControl.title, false],
      [SENDING.claudeRemoteControl.title, true],
      ['session', true],
    ])
  })
})
