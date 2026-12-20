import { DropdownSelect, Input, Text } from '@orbit/design-system'
import { isManagedCadence, managedCronError, type ManagedCadence, type ManagedModel, type ManagedTiming } from '../../shared/managedRuns'
import { effortLabel } from '../../shared/models'
import { nextCronFire, scheduleInWords } from '../../shared/standing'
import { DAY_SHORT } from '../../shared/schedule'
import { DayToggles } from '../DayToggles'

const CADENCES = [
  { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'custom', label: 'Specific days' },
  { value: 'cron', label: 'Cron' },
]

export function managedDaysLabel({ cadence, days }: Pick<ManagedTiming, 'cadence' | 'days'>) {
  if (cadence === 'custom') return days?.length ? days.map((day) => DAY_SHORT[day]).join(', ') : 'Choose days'
  return cadence === 'weekdays' ? 'Weekdays' : 'Every day'
}

export function managedDate(at: number, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(at)
}

export function ManagedRepeat({ cadence, disabled, onChange }: {
  cadence: ManagedCadence
  disabled: boolean
  onChange(cadence: ManagedCadence): void
}) {
  return <DropdownSelect name="Repeat" options={CADENCES} hierarchy="secondary" value={cadence} disabled={disabled}
    onValueChange={(value) => { if (isManagedCadence(value)) onChange(value) }} />
}

export const MANAGED_DEFAULT_EFFORT = 'Provider default'
export const MANAGED_SESSION_CHANGE = 'Changing the folder, model, or reasoning effort starts a new session on the next run.'

export function ManagedEffort({ model, effort, disabled, onChange }: {
  model: ManagedModel
  effort: string | null
  disabled: boolean
  onChange(effort: string | null): void
}) {
  const options = [{ value: '', label: MANAGED_DEFAULT_EFFORT }, ...model.efforts.map((value) => ({ value, label: effortLabel(value) }))]
  if (effort !== null && !model.efforts.includes(effort))
    options.push({ value: effort, label: `${effortLabel(effort)} (unavailable)` })
  return <DropdownSelect name="Reasoning effort" options={options} hierarchy="secondary" value={effort ?? ''} disabled={disabled}
    onValueChange={(value) => onChange(value || null)} />
}

export function ManagedDays({ days, disabled, onChange }: {
  days: number[]
  disabled: boolean
  onChange(days: number[]): void
}) {
  return <>
    <DayToggles label="Schedule days" days={days} disabled={disabled} onChange={onChange} />
    {!days.length && <Text variant="body-sm" tone="secondary">Choose one or more days.</Text>}
  </>
}

export function cronLabel(cron: string) {
  const words = scheduleInWords(cron)
  return words === cron ? cron : words + ' · ' + cron
}

export function timingForm(saved?: ManagedTiming | null) {
  return { time: saved?.time ?? '', cadence: saved?.cadence ?? 'daily', days: saved?.days ?? [], cron: saved?.cron ?? '' }
}

export function scheduleEdit(form: ReturnType<typeof timingForm>, saved?: ManagedTiming | null) {
  const { time, cadence, days, cron } = form
  const prior = timingForm(saved)
  const timing: ManagedTiming = cadence === 'cron' ? { time: null, cadence, cron: cron.trim() }
    : { time: time || null, cadence, ...(cadence === 'custom' && { days }) }
  const dirty = cadence !== prior.cadence || (cadence === 'cron' ? cron.trim() !== prior.cron
    : time !== prior.time || (cadence === 'custom' && days.join() !== prior.days.join()))
  const invalid = cadence === 'cron' ? !!managedCronError(cron) : cadence === 'custom' && !days.length
  return { timing, dirty, invalid }
}

export function ManagedCron({ value, disabled, onChange }: {
  value: string
  disabled: boolean
  onChange(value: string): void
}) {
  const error = managedCronError(value)
  const next = error ? null : nextCronFire(value, new Date())
  const label = scheduleInWords(value)
  const hint = next && label === value
    ? 'Next local time ' + next.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : label
  return <>
    <label>
      Cron expression
      <Input value={value} placeholder="*/15 * * * *" disabled={disabled} maxLength={256}
        onChange={(event) => onChange(event.target.value)} />
    </label>
    <Text variant="body-sm" tone={error && value ? 'system-destructive' : 'secondary'}>
      {value ? error ?? hint : 'Minute, hour, day of month, month, weekday. Use */15 * * * * for every 15 minutes.'}
    </Text>
  </>
}
