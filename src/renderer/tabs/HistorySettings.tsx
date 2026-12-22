import { Button, Text, ToggleGroup } from '@orbit/design-system'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { composing } from '../composer/keys'
import { SettingsError } from '../HousekeepingPicker'
import settings from '../Settings.module.css'
import { conflict, defaults, directions, shortcut, type Direction, type HistoryPreferences } from './historyShortcuts'
import styles from './HistoryButtons.module.css'

function SettingRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className={settings.row}>
      <div>
        <Text variant="body-sm" tone="secondary">{label}</Text>
        <Text variant="body-xs" tone="tertiary">{hint}</Text>
      </div>
      {children}
    </div>
  )
}

const states = [{ label: 'On', value: 'on' }, { label: 'Off', value: 'off' }]
const labels = { back: 'Back', forward: 'Forward' }

function ShortcutRow({ direction, value, save }: {
  direction: Direction
  value: HistoryPreferences
  save: (next: HistoryPreferences) => void
}) {
  const [recording, record] = useState<number | null>(null)
  const [error, setError] = useState('')
  const bindings = value[direction]
  const label = labels[direction]
  const change = (next: string[]) => {
    save({ ...value, [direction]: next })
    cancel()
  }
  const cancel = () => { record(null); setError('') }
  const capture = (event: KeyboardEvent) => {
    if (recording === null || event.key === 'Tab' || composing(event)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') return cancel()
    if (event.repeat || ['Meta', 'Shift', 'Control', 'Alt'].includes(event.key)) return
    const binding = shortcut(event.nativeEvent)
    const reason = conflict(binding)
    if (reason) return setError(reason)
    if (binding === bindings[recording]) return cancel()
    const owner = directions.find(dir => value[dir].includes(binding))
    if (owner) return setError(`${binding} is already assigned to ${labels[owner]}.`)
    const next = [...bindings]
    next[recording] = binding
    change(next)
  }
  return (
    <>
      <SettingRow label={label} hint={recording === null ? 'Select a shortcut to replace it.' : 'Press a shortcut or Escape to cancel.'}>
        <div className={styles.bindings} data-record-shortcut={recording === null ? undefined : ''}
          onBlur={cancel} onKeyDown={capture}>
          {[...bindings, 'Add'].map((binding, index) => (
            <Button key={index} size="sm" hierarchy="secondary"
              aria-label={binding === 'Add' ? `Add ${label} shortcut` : `Replace ${label} ${binding}`}
              onClick={event => { event.currentTarget.focus(); record(index) }}>
              {recording === index ? 'Press keys…' : binding}
            </Button>
          ))}
          <Button size="sm" hierarchy="ghost" aria-label={`Reset ${label} shortcuts`}
            onClick={() => {
              const other = direction === 'back' ? 'forward' : 'back'
              const used = defaults[direction].find(key => value[other].includes(key))
              if (used) return setError(`Replace ${used} in ${labels[other]} first.`)
              change(defaults[direction])
            }}>Reset</Button>
        </div>
      </SettingRow>
      {error && <SettingsError error={error} />}
    </>
  )
}

export function HistorySettings({ value, save }: { value: HistoryPreferences; save: (next: HistoryPreferences) => void }) {
  return (
    <>
      {directions.map(direction => <ShortcutRow key={direction} direction={direction} value={value} save={save} />)}
      {(['mouseEnabled', 'trackpadEnabled'] as const).map(key => {
        const mouse = key === 'mouseEnabled'
        const label = mouse ? 'Mouse buttons' : 'Trackpad swipes'
        return (
          <SettingRow key={key} label={label} hint={mouse ? 'Navigate with the side buttons.' : 'Swipe horizontally to go back or forward.'}>
            <ToggleGroup aria-label={label} items={states} value={value[key] ? 'on' : 'off'}
              onValueChange={next => save({ ...value, [key]: next === 'on' })} />
          </SettingRow>
        )
      })}
    </>
  )
}
