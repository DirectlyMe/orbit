import { useState } from 'react'
import { Button, DropdownSelect, Input, Text } from '@orbit/design-system'
import { ArrowUpRight, CalendarClock, FolderOpen } from 'lucide-react'
import type { ManagedBridge, ManagedCadence } from '../../shared/managedRuns'
import type { Revision } from '../../shared/portableAgents'
import { PROVIDER_NAME } from '../../shared/providerNames'
import type { OrbitBridge } from '../../shared/types'
import { useAction } from '../state/useAction'
import boardStyles from '../board/Board.module.css'
import styles from './ManagedAgents.module.css'
import { useManagedState } from './useManagedState'

const modelKey = (provider: string, id: string) => provider + '/' + id
const managedDateLabel = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(at)

export function ManagedRunControls({
  api, id, revision, changed, onChange, openRun,
}: Revision & {
  api: ManagedBridge
  changed: boolean
  onChange: OrbitBridge['onChange']
  openRun?: (id: string) => void
}) {
  const { state, readError } = useManagedState(api, { id, revision }, onChange)
  const [form, setForm] = useState<{ token: string | null; folder: string; model: string; time: string; cadence: ManagedCadence }>()
  const [confirmReset, setConfirmReset] = useState(false)
  const settings = useAction()
  const launch = useAction()
  const ref = { id, revision }
  const saved = state?.binding
  const token = saved?.token ?? null
  const savedModel = saved ? modelKey(saved.provider, saved.model) : ''
  const folder = form?.folder ?? saved?.folder ?? ''
  const model = form?.model ?? savedModel
  const time = form?.time ?? saved?.time ?? ''
  const cadence = form?.cadence ?? saved?.cadence ?? 'daily'
  const options = state?.models.map((m) => ({ value: modelKey(m.provider, m.id), label: PROVIDER_NAME[m.provider] + ' · ' + m.label })) ?? []
  const selected = state?.models.find((m) => modelKey(m.provider, m.id) === model)
  options.unshift({ value: '', label: 'Choose a model' })
  if (model && !selected && saved) options.push({ value: model, label: PROVIDER_NAME[saved.provider] + ' · ' + saved.model + ' (unavailable)' })
  const dirty = folder !== (saved?.folder ?? '') || model !== savedModel || time !== (saved?.time ?? '') || cadence !== (saved?.cadence ?? 'daily')
  const stale = !saved?.approved
  const formStale = !!form && form.token !== token
  const edit = (patch: Partial<Pick<NonNullable<typeof form>, 'folder' | 'model' | 'time' | 'cadence'>>) =>
    setForm({ token: form ? form.token : token, folder, model, time, cadence, ...patch })
  const error = readError ?? settings.error ?? state?.error ?? launch.error
  const ready = !dirty && !changed && !stale && !readError
  return (
    <section aria-label="Local execution" className={styles.execution}>
      <strong className={boardStyles.band}>
        <CalendarClock size={15} color="var(--status-working)" aria-hidden />
        Local execution
      </strong>
      {state && <>
        <div className={styles.actions}>
          <Button hierarchy="secondary" startIcon={<FolderOpen />} disabled={settings.busy} onClick={() => void settings.run(async () => {
            const path = await api.chooseFolder()
            if (path) edit({ folder: path })
          })}>
            Choose project folder
          </Button>
          <span>{folder || 'Choose where the agent will work'}</span>
        </div>
        <div className={styles.executionSettings}>
          <div className={styles.executionField}>
            Model
            <DropdownSelect
              name="Provider and model"
              options={options}
              value={model}
              onValueChange={(value) => edit({ model: value })}
              hierarchy="secondary"
              disabled={!state.models.length || settings.busy}
            />
          </div>
          <div className={styles.executionSettings}>
            <label>
              Schedule time
              <Input type="time" value={time} onChange={(e) => edit({ time: e.target.value })} disabled={settings.busy} />
            </label>
            <div className={styles.executionField}>
              Repeat
              <DropdownSelect
                name="Repeat"
                options={[{ value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }]}
                value={cadence}
                onValueChange={(value) => edit({ cadence: value === 'weekdays' ? 'weekdays' : 'daily' })}
                hierarchy="secondary"
                disabled={settings.busy}
              />
            </div>
          </div>
        </div>
        <span>{state.timeZone}</span>
        <Text variant="body-sm" tone="tertiary">
          Uses Auto permissions. Scheduled checks run while Orbit is open, with one catch-up on a scheduled day.
        </Text>
        {changed && <span>Save your draft changes before approving this revision. {saved?.enabled && 'The approved revision remains scheduled until you save or pause.'}</span>}
        {formStale && <span>Run settings changed while you were editing. <Button hierarchy="ghost" onClick={() => setForm(undefined)}>Reload settings</Button></span>}
        {dirty && state.runId && (model !== savedModel || folder !== saved?.folder) && <span>Changing the folder or model starts a new session on the next run.</span>}
        <div className={styles.actions}>
          {(!saved || stale || dirty) && (
            <Button hierarchy="secondary" disabled={changed || !selected || !folder || settings.busy || formStale || !!readError}
              onClick={() => selected && void settings.run(async () => {
                await api.configure(ref, token, { folder, provider: selected.provider, model: selected.id, time: time || null, cadence })
                setForm(undefined)
              })}>
              Approve revision {revision}
            </Button>
          )}
          {saved?.enabled && (
            <Button hierarchy="secondary" disabled={settings.busy}
              onClick={() => void settings.run(() => api.schedule(ref, saved.token, false))}>Pause schedule</Button>
          )}
          {saved && !saved.enabled && saved.time && (
            <Button hierarchy="secondary" disabled={!ready || settings.busy || !selected}
              onClick={() => void settings.run(() => api.schedule(ref, saved.token, true))}>Enable schedule</Button>
          )}
          {saved && (
            <Button disabled={!ready || !state.canRun || settings.busy || launch.busy}
              onClick={() => void launch.run(() => api.runNow(ref, saved.token))}>Run now</Button>
          )}
        </div>
        <div role="status">
          {saved?.approved ? `Approved revision ${saved.revision}` : 'Awaiting approval'}
          {saved?.enabled && state.nextAt !== null ? ' · Next run ' + managedDateLabel(state.nextAt, state.timeZone)
            : saved?.time ? ' · Schedule paused' : ' · No schedule'}
          {state.lastAt !== null && ' · Last attempt ' + managedDateLabel(state.lastAt, state.timeZone)}
          {state.lastAttempt && ' · ' + (state.lastAttempt === 'sent' ? 'Sent to session' : state.lastAttempt)}
          {state.status && ' · ' + state.status}
          {dirty && saved && ' · Saved folder: ' + saved.folder}
        </div>
        {state.runId && (
          <div className={styles.actions}>
            {openRun && <Button hierarchy="ghost" endIcon={<ArrowUpRight />} onClick={() => openRun(state.runId!)}>Open session</Button>}
            {saved && !stale && (
              <Button hierarchy="ghost" disabled={state.busy || settings.busy || changed || dirty} onClick={() => {
                if (!confirmReset) setConfirmReset(true)
                else void settings.run(async () => {
                  await api.resetSession(ref, saved.token)
                  setConfirmReset(false)
                })
              }}>{confirmReset ? 'Confirm new session and pause' : 'Use a new session…'}</Button>
            )}
          </div>
        )}
      </>}
      {error && <Text variant="body-sm" tone="system-destructive" role="alert">{error}</Text>}
    </section>
  )
}
