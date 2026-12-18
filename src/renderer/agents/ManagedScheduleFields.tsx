import { DropdownSelect, Text } from '@orbit/design-system'
import { isManagedCadence, type ManagedCadence, type ManagedTiming } from '../../shared/managedRuns'
import { DAY_SHORT } from '../../shared/schedule'
import { DayToggles } from '../DayToggles'

const CADENCES = [
  { value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'custom', label: 'Specific days' },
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
