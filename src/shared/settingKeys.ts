import { DOT_ENABLED_KEY, DOT_UPDATES_KEY, dotUpdatesOn } from './dot'
import { offUnlessOn, onUnlessOff } from './onOff'
import { REMOTE_CONTROL_KEYS } from './remoteControl'
import type { Provider } from './types'

/**
 * Every key of Orbit's settings table, in one registry: who may write it and the shape its value takes. SENDING, below,
 * names the keys whose turning on makes Orbit send session content to a provider beyond the session's own model call.
 *
 * `getSetting` and `setSetting` take only a SettingKey, and the window's settings calls only a key registered here (a
 * write only a `window` key), so a key read or written anywhere but here fails the typecheck, and one the window names
 * that is not here is refused.
 */

/**
 * What a value must look like when the window writes it (main's own writes are trusted): `on-off` is 'on' or 'off';
 * `flag` is '0' or '1'; `json` parses as JSON; `number` is a finite number; `text` is any string.
 */
export type SettingShape = 'on-off' | 'flag' | 'json' | 'number' | 'text'

/** The settings that send session content to a provider once on: each a key of SENDING. */
export type SendingId = 'claudeRemoteControl' | 'codexRemoteControl' | 'dotUpdates'

interface SettingSpec {
  /** Whether the window may write it through its settings call; false for what only main writes. */
  window: boolean
  shape: SettingShape
}

const main = (shape: SettingShape = 'text'): SettingSpec => ({ window: false, shape })
const win = <S extends SettingShape>(shape: S) => ({ window: true, shape }) as const

const KEYS = {
  // Agents and models.
  'agent.default': win('text'),
  'agent.preferred': win('text'),
  'providers.hidden': win('json'),
  'models.shown': win('json'),
  'openrouter.shown': win('text'),
  'onboarding.done': win('flag'),
  'onboarding.pending': win('flag'),
  // Providers: Chrome, approval hooks (written by their own call), the phone.
  'claude.chrome': win('on-off'),
  'codex.chrome': win('on-off'),
  'claude.approval_hook': main(),
  'codex.approval_hook': main(),
  'claude.remoteControl': win('on-off'),
  'codex.remoteControl': win('on-off'),
  // The ChatGPT dot.
  'dot.enabled': win('on-off'),
  'dot.updates': win('on-off'),
  // Housekeeping, Tasks, delegation, shifts and the schedule.
  'housekeeping.backend': win('text'),
  'housekeeping.suggestedReplies': win('on-off'),
  'foryou.mode': win('text'),
  'foryou.provider': win('text'),
  'foryou.model': win('text'),
  'foryou.enabled_at': main(),
  delegation: win('json'),
  shifts: win('json'),
  'shifts.nightSlot': main(),
  schedule: win('json'),
  // Voice.
  'voice.live.voice': win('text'),
  'voice.live.style': win('text'),
  'voice.speak.voice': win('text'),
  // Appearance and the window.
  appearance: win('json'),
  'window.ground': main(),
  'window.place': main(),
  // The composer and the shell's layout.
  'composer.folder': win('text'),
  'composer.permission': win('text'),
  'composer.openStarted': win('text'),
  'ui.layout': win('text'),
  'ui.topLabels': win('text'),
  'ui.railLabels': win('text'),
  'ui.navLabels': main(),
  'ui.railWidth': win('number'),
  'ui.threadWidth': win('text'),
  'ui.selected': win('text'),
  'ui.markedUnread': win('json'),
  'ui.board.previousCollapsed': win('flag'),
  // Orbit's own bookkeeping.
  'notifications.firstSeenVersion': main(),
  'notifications.lastReadVersion': main(),
  'notifications.lastReadUpdate': main(),
  'notifications.updateShown': main(),
  'orbit.folderGrants': main(),
  'orbit.lastQuitAt': main(),
  'tasks.extraFolders': main(),
  'outside.orbitPosters': main(),
  'retention.attachmentRefsSince': main(),
  'search.sessionRows': main(),
  'search.home': main(),
  'scan.records.version': main(),
  'hours.waitsSince': main(),
} as const satisfies Record<string, SettingSpec>

/**
 * Keys made per something (a version, a provider, a run, a scan table): each family by a pattern its keys match, the
 * same as its template type in SettingKey.
 */
const FAMILIES: { pattern: RegExp; spec: SettingSpec }[] = [
  // When this Mac first launched each version (notifications.ts).
  { pattern: /^notifications\.installed\.[^\s]+$/, spec: main() },
  // Each provider's built-in commands, as last read (skills/catalog.ts).
  { pattern: /^commands\.builtins\.3\.[a-z]+$/, spec: main() },
  // A session's own delegation choice (the composer's picker writes it).
  { pattern: /^delegation\.run\.[^\s]+$/, spec: win('text') },
  // Each provider's scan cursor and its app's title log offset (outside/watcher.ts).
  { pattern: /^outside\.cursor\.[a-z]+(\.v\d+)?$/, spec: main() },
  { pattern: /^[a-z]+\.index\.offset$/, spec: main() },
  // A scan table's one-time requeue of compressed records (outside/sources/records.ts).
  { pattern: /^scan\.[a-z_]+\.compressed$/, spec: main() },
]

type FixedKey = keyof typeof KEYS
type WindowFixedKey = { [K in FixedKey]: (typeof KEYS)[K]['window'] extends true ? K : never }[FixedKey]

/** A key of a family the window writes. */
export type WindowFamilyKey = `delegation.run.${string}`

/** Every key of the settings table: those in the registry, and the families' keys. */
export type SettingKey =
  | FixedKey
  | WindowFamilyKey
  | `notifications.installed.${string}`
  | `commands.builtins.3.${Provider}`
  | `outside.cursor.${string}`
  | `${Provider}.index.offset`
  | `scan.${string}.compressed`

/** A key the window may write through its settings call. */
export type WindowSettingKey = WindowFixedKey | WindowFamilyKey

const specOf = (key: string): SettingSpec | null =>
  Object.hasOwn(KEYS, key) ? KEYS[key as FixedKey] : (FAMILIES.find((f) => f.pattern.test(key))?.spec ?? null)

/** Whether `key` is a key Orbit knows (SettingKey). */
export const isSettingKey = (key: unknown): key is SettingKey => typeof key === 'string' && specOf(key) !== null

/** Whether the window may write `key` through its settings call. */
export const isWindowSettingKey = (key: unknown): key is WindowSettingKey => typeof key === 'string' && specOf(key)?.window === true

/** Whether `value` has the shape `key`'s values take (SettingShape); false for a key Orbit does not know. */
export function settingValueFits(key: string, value: unknown): value is string {
  const spec = specOf(key)
  if (!spec || typeof value !== 'string') return false
  switch (spec.shape) {
    case 'on-off':
      return value === 'on' || value === 'off'
    case 'flag':
      return value === '0' || value === '1'
    case 'number':
      return value.trim() !== '' && Number.isFinite(Number(value))
    case 'json':
      try {
        JSON.parse(value)
        return true
      } catch {
        return false
      }
    case 'text':
      return true
  }
}

/** The Settings pages where a sending setting is turned off, by their section in Settings. */
export type SendingSection = 'providers' | 'experimental'

/** What a sending setting sends once on, and how Orbit tells someone it turned on. */
export interface Sending {
  /** The settings it is read from: a write to one of them can turn it on. */
  keys: readonly SettingKey[]
  /** Whether it is sending, from the settings as stored. */
  on(get: (key: SettingKey) => string | null): boolean
  /** The notice: what is now on, then what is sent, to whom, and where it is turned off. */
  title: string
  body: string
  section: SendingSection
}

/**
 * The settings that make Orbit send session content to a provider beyond the session's own model call. A notice is
 * posted when one goes from off to on (store/settings.ts), by whatever path: never when it was already on.
 */
export const SENDING: Record<SendingId, Sending> = {
  claudeRemoteControl: {
    keys: [REMOTE_CONTROL_KEYS.claude],
    on: (get) => offUnlessOn(get(REMOTE_CONTROL_KEYS.claude)),
    title: 'Claude remote control is on',
    body: "Anthropic now keeps your Claude sessions' conversations on its servers so the Claude app can show them. Turn it off in Settings > Providers.",
    section: 'providers',
  },
  codexRemoteControl: {
    keys: [REMOTE_CONTROL_KEYS.codex],
    on: (get) => offUnlessOn(get(REMOTE_CONTROL_KEYS.codex)),
    title: 'Codex remote control is on',
    body: "OpenAI now keeps your Codex sessions' conversations on its servers so the ChatGPT app can show them. Turn it off in Settings > Providers.",
    section: 'providers',
  },
  // The dot is on unless turned off (on when one is found), and so are its updates: both must be on for Orbit to send.
  dotUpdates: {
    keys: [DOT_ENABLED_KEY, DOT_UPDATES_KEY],
    on: (get) => onUnlessOff(get(DOT_ENABLED_KEY)) && dotUpdatesOn(get(DOT_UPDATES_KEY)),
    title: 'Updates to your dot are on',
    body: 'Orbit now tells your ChatGPT dot, through OpenAI, which sessions need you or are done, by title, and the text of new agent tasks. Turn it off in Settings > Experimental.',
    section: 'experimental',
  },
}

const SENDING_BY_KEY = new Map<string, SendingId>(
  Object.entries(SENDING).flatMap(([id, sending]) => sending.keys.map((key) => [key, id as SendingId] as const)),
)

/** The sending setting `key` is part of, if any. */
export const sendingOf = (key: string): SendingId | null => SENDING_BY_KEY.get(key) ?? null
