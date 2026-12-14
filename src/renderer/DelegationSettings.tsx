import { DropdownSelect, InputControlItem, Table, Text } from '@orbit/design-system'
import { foundMissing } from '../shared/agents'
import {
  DELEGATION_KEY, STRATEGIES, delegationRoles, parseDelegation, type DelegationRole, type DelegationSettings, type DelegationStrategy,
} from '../shared/delegation'
import { catalog, modelKey, modelShown } from '../shared/models'
import { ON_OFF_OPTIONS } from '../shared/onOff'
import { PROVIDER_NAME } from '../shared/providerNames'
import { capitalize } from '../shared/text'
import type { OrbitBridge } from '../shared/types'
import { SettingsError } from './HousekeepingPicker'
import { useAgents } from './state/useAgents'
import { useModels } from './state/useModels'
import { useOpenRouter } from './state/useOpenRouter'
import { useSettingsChoice } from './state/useSettingsChoice'
import styles from './Settings.module.css'

export const STRATEGY_HINT: Record<DelegationStrategy, string> = {
  off: 'Work directly unless you ask for a side session.',
  conservative: 'Delegate only well-defined, independent tasks.',
  balanced: 'Plan the work, delegate suitable tasks and check the results.',
  economy: 'Delegate most execution. Keep planning, difficult decisions and review with the lead.',
}
const OPTIONS = STRATEGIES.map((value) => ({ value, label: capitalize(value) }))

export const CROSS_NOTICE = 'Delegated tasks can share prompts and project data with other providers.'
const ROLES: Record<DelegationRole, string> = { lead: 'Lead', execute: 'Execute', review: 'Review' }
const COLUMNS = Object.keys(ROLES) as DelegationRole[]

/** Settings and the composer should agree about which models can lead. */
export function useDelegationModels(crossProvider: boolean) {
  const { hidden, raw } = useAgents()
  const { shown } = useModels()
  const router = useOpenRouter()
  return catalog().filter((m) =>
    m.provider !== 'dot' && modelShown(m, shown) && !foundMissing(raw, m.provider)
    && (m.route ? crossProvider && router.offered : !hidden.includes(m.provider)),
  )
}

const read = async (settings: OrbitBridge['settings']) => parseDelegation(await settings.get(DELEGATION_KEY))

export function DelegationPanel({ settings }: { settings: OrbitBridge['settings'] }) {
  const { value, loaded, write, error } = useSettingsChoice(settings, parseDelegation(null), read)
  const models = useDelegationModels(value.crossProvider)
  const save = (change: Partial<DelegationSettings>) => {
    const next = { ...value, ...change }
    write(next, [[DELEGATION_KEY, JSON.stringify(next)]])
  }
  if (!loaded) return error ? <SettingsError error={error} /> : null
  return (
    <>
      <div className={styles.group}>
        <div className={styles.row}>
          <Text variant="body-sm">Automatic model delegation</Text>
          <DropdownSelect
            name="Default delegation" options={OPTIONS} size="xs" hierarchy="secondary"
            value={value.strategy} onValueChange={(v) => save({ strategy: v as DelegationStrategy })}
          />
        </div>
        <Text variant="body-sm" tone="secondary">{STRATEGY_HINT[value.strategy]}</Text>
        <div className={styles.row}>
          <Text variant="body-sm">Allow cross-provider delegation</Text>
          <DropdownSelect
            name="Cross-provider delegation" options={ON_OFF_OPTIONS} size="xs" hierarchy="secondary"
            value={value.crossProvider ? 'on' : 'off'} onValueChange={(v) => save({ crossProvider: v === 'on' })}
          />
        </div>
        <Text variant="body-sm" tone="secondary">
          {value.crossProvider ? CROSS_NOTICE : 'Tasks stay with the selected provider. OpenRouter is unavailable because its routes can change.'}
        </Text>
        {error && <SettingsError error={error} />}
      </div>
      <Text variant="body-sm" tone="secondary">
        The selected lead assigns tasks. Reviewers are asked to inspect work without editing. Workers inherit the lead’s permissions. During delegation, Claude and Antigravity queue follow-ups as separate turns.
      </Text>
      <Table aria-label="Delegation roles" paddingY="padding-xs" className={styles.roles}>
        <Table.Head>
          <Table.Row>
            {['Model', ...Object.values(ROLES)].map((name) => (
              <Table.HeaderCell key={name}><Text variant="body-sm" tone="secondary">{name}</Text></Table.HeaderCell>
            ))}
          </Table.Row>
        </Table.Head>
        <Table.Body>
          {models.map((m) => {
            const key = modelKey(m.id, m.provider)
            const current = delegationRoles(value, key)
            const label = m.provider === 'gemini' && key !== m.id ? `${m.label} (${PROVIDER_NAME[m.provider]})` : m.label
            return (
              <Table.Row key={key}>
                <Table.HeaderCell scope="row"><Text variant="body-sm">{label}</Text></Table.HeaderCell>
                {COLUMNS.map((role) => {
                  const checked = current.includes(role)
                  return (
                    <Table.Cell key={role}>
                      <InputControlItem
                        variant="checkbox" label={null} aria-label={`${label} · ${ROLES[role]}`}
                        className={styles.role} state={checked ? 'selected' : 'enabled'}
                        onToggle={() => {
                          const next = checked ? current.filter((r) => r !== role) : [...current, role]
                          save({ roles: { ...value.roles, [key]: next } })
                        }}
                      />
                    </Table.Cell>
                  )
                })}
              </Table.Row>
            )
          })}
        </Table.Body>
      </Table>
    </>
  )
}
