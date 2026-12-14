import { Button, Dropdown, DropdownMenuFooter, HoverTooltip, Text, useDropdown } from '@orbit/design-system'
import { Network } from 'lucide-react'
import { createContext, useCallback, useContext, useMemo } from 'react'
import { DELEGATION_KEY, STRATEGIES, delegationRoles, delegationRunKey, isDelegationStrategy, parseDelegation, type DelegationSettings, type DelegationStrategy } from '../../shared/delegation'
import { modelKey, modelLabel } from '../../shared/models'
import { capitalize } from '../../shared/text'
import type { AgentChoice, ChangeEvent, OrbitBridge } from '../../shared/types'
import { CROSS_NOTICE, STRATEGY_HINT, useDelegationModels } from '../DelegationSettings'
import { MenuList } from '../MenuList'
import { useBridgeRead } from '../state/useBridgeRead'
import { useSettingsChoice } from '../state/useSettingsChoice'
import dialog from '../dialog.module.css'
import composer from './Composer.module.css'
import styles from './SessionComposer.module.css'

type Bridge = Pick<OrbitBridge, 'settings' | 'onChange'>
type Override = DelegationStrategy | undefined
type Choice = Pick<AgentChoice, 'model' | 'provider'>
const changed = (e: ChangeEvent) => e.kind === 'settings' && e.key === DELEGATION_KEY

/** The same controls work in the start box and a running session. Settings opens over either, preserving the draft. */
interface Controls {
  bridge: Bridge
  settings: DelegationSettings | null
  configure(): void
}

export const DelegationControls = createContext<Controls | null>(null)

export function useDelegationControls(bridge: Bridge, open: (section: 'delegation') => void): Controls {
  const read = useCallback(async () => parseDelegation(await bridge.settings.get(DELEGATION_KEY)), [bridge])
  const settings = useBridgeRead(bridge.onChange, read, changed)
  return useMemo(() => ({ bridge, settings, configure: () => open('delegation') }), [bridge, settings, open])
}

export function DelegationPicker(props: { choice: Choice; disabled?: boolean } & (
  { runId: string } | { strategy: Override; onPick(next: Override): void }
)) {
  const controls = useContext(DelegationControls)
  if (!controls) return null
  return 'runId' in props
    ? <SessionPicker key={props.runId} {...props} {...controls} />
    : <Picker {...props} {...controls} />
}

interface Base extends Controls {
  choice: Choice
  disabled?: boolean
}

function SessionPicker({ runId, ...props }: Base & { runId: string }) {
  const key = delegationRunKey(runId)
  const read = useCallback(async (s: Bridge['settings']) => {
    const stored = await s.get(key)
    return isDelegationStrategy(stored) ? stored : undefined
  }, [key])
  const { value, write, error, loaded } = useSettingsChoice(props.bridge.settings, undefined, read)
  return (
    <>
      {loaded && <Picker {...props} strategy={value} onPick={(next) => write(next, [[key, next ?? '']])} />}
      {error && <Text variant="body-sm" tone="system-destructive" role="alert">{error}</Text>}
    </>
  )
}

function Picker({ choice, disabled, settings, configure, strategy, onPick }: Base & { strategy: Override; onPick(next: Override): void }) {
  const { rootRef, triggerRef, open, setOpen, close } = useDropdown()
  const models = useDelegationModels(settings?.crossProvider ?? false)
  if (!settings) return null
  const key = modelKey(choice.model, choice.provider)
  const eligible = delegationRoles(settings, key).includes('lead') && models.some((m) => modelKey(m.id, m.provider) === key)
  const selected = strategy ?? settings.strategy
  const blocked = !eligible && selected !== 'off'
  const reason = `${modelLabel(choice.model, choice.provider)} isn’t enabled as a lead.`
  const shown = blocked ? 'Unavailable' : capitalize(selected)
  const hint = blocked ? reason : `Delegation: ${shown}`
  const trigger = {
    ref: triggerRef,
    'aria-label': `Delegation: ${shown}`,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    disabled,
    onClick: () => setOpen(!open),
  }
  return (
    <div ref={rootRef} className={dialog.menuRoot}>
      <HoverTooltip content={hint} focusable={false}>
        {selected === 'off'
          ? <Button {...trigger} hierarchy="ghost" size="sm" iconOnly className={styles.round} startIcon={<Network />} />
          : <Dropdown {...trigger} hierarchy="ghost" size="sm" icon={<Network />} label={shown} />}
      </HoverTooltip>
      {open && (
        <MenuList
          label="Delegation"
          className={styles.delegationMenu}
          disabledClassName={composer.missingOption}
          onClose={close}
          items={[
            { label: `Default (${capitalize(settings.strategy)})`, selected: !strategy, onSelect: () => onPick(undefined) },
            ...STRATEGIES.map((value) => ({
              label: capitalize(value),
              content: (
                <span className={styles.delegationChoice}>
                  <Text as="span" variant="body-emphasis-sm" tone="inherit">{capitalize(value)}</Text>
                  <Text as="span" variant="body-xs" tone="secondary">{STRATEGY_HINT[value]}.</Text>
                </span>
              ),
              tooltip: STRATEGY_HINT[value],
              selected: strategy === value,
              disabled: !eligible && value !== 'off',
              onSelect: () => onPick(value),
            })),
            { label: 'Configure models…', onSelect: configure },
          ]}
          footer={
            <DropdownMenuFooter>
              <Text variant="body-sm" tone="secondary">
                {!eligible ? reason : settings.crossProvider ? CROSS_NOTICE : 'Tasks stay with the selected provider.'}
              </Text>
            </DropdownMenuFooter>
          }
        />
      )}
    </div>
  )
}
