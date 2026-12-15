import { Button, DropdownSelect, Input, Text } from '@orbit/design-system'
import { useCallback, useState } from 'react'
import { capacityKey, DEFAULT_CAPACITY, parseCapacity, validCapacity, DAY_SHORT, defaultSchedule, isTime, minutesOf, parseSchedule, SCHEDULE_KEY } from '../shared/schedule'
import type { WeekHours, WorkSchedule } from '../shared/schedule'
import type { OrbitBridge } from '../shared/types'
import { SettingsError } from './HousekeepingPicker'
import styles from './Settings.module.css'
import { useSettingsChoice } from './state/useSettingsChoice'
import { coverage, formatRatio, hoursSummary } from './usage/format'
import { useWeekHours } from './usage/useWeekHours'

type Settings = OrbitBridge['settings']

export const SYSTEM_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Every IANA timezone the runtime knows, read once; underscores read as spaces. */
let zones: { value: string; label: string }[] | null = null
const zoneOptions = (current: string) => {
  zones ??= Intl.supportedValuesOf('timeZone').map((value) => ({ value, label: value.replace(/_/g, ' ') }))
  // A zone the list does not carry (an alias the system reports) still shows as chosen.
  return zones.some((z) => z.value === current) ? zones : [{ value: current, label: current.replace(/_/g, ' ') }, ...zones]
}

export const readSchedule = async (settings: Settings): Promise<WorkSchedule> => parseSchedule(await settings.get(SCHEDULE_KEY), SYSTEM_TZ)

/** Why a start and end cannot be saved, or null when they can. */
const timesProblem = (start: string, end: string) => {
  if (!isTime(start) || !isTime(end)) return 'Enter a start and an end time'
  return minutesOf(end) > minutesOf(start) ? null : 'End must be after start'
}

const hoursLine = (h: WeekHours) => `${hoursSummary(h)} · ${formatRatio(h.ratio)}`

/** A row of day buttons, Sun to Sat, each pressed while its day is on; a press turns it on or off (the days kept in order). */
export function DayToggles({ label, days, onChange }: { label: string; days: readonly number[]; onChange(days: number[]): void }) {
  const toggle = (day: number) => onChange(days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b))
  return (
    <div role="group" aria-label={label} className={styles.days}>
      {DAY_SHORT.map((name, day) => {
        const on = days.includes(day)
        return (
          <Button key={name} hierarchy={on ? 'primary' : 'secondary'} size="xs" aria-pressed={on} onClick={() => toggle(day)}>
            {name}
          </Button>
        )
      })}
    </div>
  )
}

function CapacitySettings({ settings, week }: { settings: Settings; week: WeekHours }) {
  const key = capacityKey(week.weekStart)
  const read = useCallback(async (s: Settings) => parseCapacity(await s.get(key)), [key])
  const { value, write, error, loaded } = useSettingsChoice(settings, DEFAULT_CAPACITY, read)
  const [draft, setDraft] = useState<{ eligible: string; leave: string } | null>(null)
  const fields = draft ?? { eligible: String(value.eligible), leave: String(value.leave) }
  const change = (field: keyof typeof fields, text: string) => {
    const next = { ...fields, [field]: text }
    const eligible = Number(next.eligible)
    const leave = Number(next.leave)
    if (!next.eligible || !next.leave || !validCapacity({ eligible, leave })) {
      setDraft(next)
      return
    }
    setDraft(null)
    write({ eligible, leave }, [[key, JSON.stringify({ eligible, leave })]])
  }
  return (
    <>
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">This week</Text>
        <Text variant="body-sm" tone="primary" role="status">{hoursLine(week)}</Text>
      </div>
      <Text variant="body-sm" tone="secondary">
        The ratio uses capacity through today. Orbit spreads this week’s eligible hours minus leave evenly across five weekdays. Each counts from midnight Eastern. The schedule above applies to shifts.
      </Text>
      {(['eligible', 'leave'] as const).map((field) => {
        const label = field === 'eligible' ? 'Eligible hours' : 'Planned leave (hours)'
        return (
          <div key={field} className={styles.row}>
            <Text variant="body-sm" tone="secondary">{label}</Text>
            <Input type="number" min={0} max={40} step="any" aria-label={label} className={styles.time}
              disabled={!loaded} value={fields[field]} onChange={(e) => change(field, e.target.value)} />
          </div>
        )
      })}
      {draft && <SettingsError error="Enter 0 to 40 eligible hours and leave within those hours." />}
      {error && <SettingsError error={error} />}
      <Text variant="body-sm" tone="secondary">{week.partial && 'Some execution records are incomplete. '}{coverage}</Text>
    </>
  )
}

export function ScheduleSettings({ settings }: { settings: Settings }) {
  const { value: saved, write, error } = useSettingsChoice(settings, defaultSchedule(SYSTEM_TZ), readSchedule)
  // Times being edited that cannot be saved yet; null when what shows is what is saved.
  const [draft, setDraft] = useState<{ start: string; end: string } | null>(null)
  const week = useWeekHours()

  const save = (next: WorkSchedule) => write(next, [[SCHEDULE_KEY, JSON.stringify(next)]])

  const times = draft ?? { start: saved.start, end: saved.end }
  const problem = draft && timesProblem(draft.start, draft.end)

  const setTime = (field: 'start' | 'end', value: string) => {
    const next = { ...times, [field]: value }
    if (timesProblem(next.start, next.end)) {
      setDraft(next)
      return
    }
    setDraft(null)
    save({ ...saved, ...next })
  }

  return (
    <div role="group" aria-label="Schedule" className={styles.group}>
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">
          Work days
        </Text>
        <DayToggles label="Work days" days={saved.days} onChange={(days) => save({ ...saved, days })} />
      </div>
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">
          Hours
        </Text>
        <div className={styles.times}>
          <Input type="time" aria-label="Start" className={styles.time} value={times.start} onChange={(e) => setTime('start', e.target.value)} />
          <Text variant="body-sm" tone="tertiary">
            to
          </Text>
          <Input type="time" aria-label="End" className={styles.time} value={times.end} onChange={(e) => setTime('end', e.target.value)} />
        </div>
      </div>
      {problem && <SettingsError error={problem} />}
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">
          Time zone
        </Text>
        <DropdownSelect
          name="Time zone"
          options={zoneOptions(saved.timeZone)}
          value={saved.timeZone}
          onValueChange={(timeZone) => timeZone !== saved.timeZone && save({ ...saved, timeZone })}
          size="xs"
          hierarchy="secondary"
        />
      </div>
      {week && <CapacitySettings key={week.weekStart} settings={settings} week={week} />}
      {error && <SettingsError error={error} />}
    </div>
  )
}
