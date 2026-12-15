import { Button, InputControlItem, RadioGroup, Text } from '@orbit/design-system'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { installedAgents, ONBOARDING_PENDING_KEY } from '../../shared/agents'
import type { AgentPresence, SetupAsking } from '../../shared/agents'
import { errorMessage } from '../../shared/errors'
import { CLI_PROVIDERS } from '../../shared/types'
import type { CliProvider, OrbitBridge } from '../../shared/types'
import { AgentStatus } from '../AgentActions'
import { AppearanceSettings } from '../AppearanceSettings'
import { SettingsError } from '../HousekeepingPicker'
import type { NavigationPreferences } from '../NavigationSettings'
import { DefaultsStep } from './DefaultsStep'
import { SetupActions } from './SetupActions'
import { PROVIDER_NAME } from '../../shared/providerNames'
import { useAgents } from '../state/useAgents'
import { useDot } from '../state/useDot'
import { saveFailed } from '../state/useSettingsChoice'
import styles from './SetupPage.module.css'

/** What each agent is, as installed. */
const AGENT_WHAT: Record<CliProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex, in the ChatGPT app',
  gemini: 'Antigravity',
}

const STEP_TITLE = {
  agent: 'Welcome to Orbit',
  defaults: 'Review your defaults',
  theme: 'Choose a color theme',
}
function StepTitle({ step }: { step: keyof typeof STEP_TITLE }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [step])
  return (
    <Text ref={title} variant="heading-h3" as="h1" tabIndex={-1}>
      {STEP_TITLE[step]}
    </Text>
  )
}

/** First run chooses an installed agent, reviews defaults, then picks a color theme. Recovery only asks for an agent. */
export function SetupPage({ state, settings, navigation }: {
  state: SetupAsking
  settings: OrbitBridge['settings']
  navigation: NavigationPreferences
}) {
  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        {state.kind === 'choose' ? (
          <Choose installed={state.installed} stale={state.stale} settings={settings} navigation={navigation} />
        ) : (
          <>
            <StepTitle step="agent" />
            <NoneFound />
          </>
        )}
      </div>
    </div>
  )
}

function Choose({ installed, stale, settings, navigation }: {
  installed: CliProvider[]
  stale: CliProvider | null
  settings: OrbitBridge['settings']
  navigation: NavigationPreferences
}) {
  const { detected, finishSetup, onboarded, preferred } = useAgents()
  const [picked, setPicked] = useState<CliProvider>(installed.includes(preferred) ? preferred : installed[0]!)
  // A Check again can change the list under the pick: one no longer installed falls back to the first.
  const choice = installed.includes(picked) ? picked : installed[0]!
  const [progress, setProgress] = useState<{ agent: CliProvider; step: 'defaults' | 'theme' } | null>(null)
  const step = progress?.agent === choice ? progress.step : 'agent'
  useEffect(() => {
    if (progress && progress.agent !== choice) setProgress(null)
  }, [progress, choice])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const others = CLI_PROVIDERS.filter((p) => !installed.includes(p))
  // Picking ChatGPT asks whether Chad already has a ChatGPT dot; Continue waits for the answer and stores it.
  const { setEnabled: setDot } = useDot()
  const [hasDot, setHasDot] = useState<boolean | null>(null)
  const asksDot = choice === 'codex'

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      // The dot's answer first: finishing setup closes the page.
      if (asksDot && hasDot !== null) await setDot(hasDot)
      await finishSetup(choice)
    } catch (err) {
      setError(saveFailed(err))
      setSaving(false)
    }
  }

  const continueFromAgent = async () => {
    if (onboarded) return save()
    setSaving(true)
    setError(null)
    try {
      // Tasks waits for the selected provider and mode to be confirmed before processing queued turns.
      await settings.set(ONBOARDING_PENDING_KEY, '1')
      setProgress({ agent: choice, step: 'defaults' })
    } catch (err) {
      setError(saveFailed(err))
    } finally {
      setSaving(false)
    }
  }

  if (step === 'defaults') {
    return (
      <>
        <StepTitle step={step} />
        <DefaultsStep
          settings={settings}
          navigation={navigation}
          preferred={choice}
          onContinue={() => setProgress({ agent: choice, step: 'theme' })}
          onBack={() => setProgress(null)}
        />
      </>
    )
  }
  if (step === 'theme') {
    return (
      <>
        <StepTitle step={step} />
        <ThemeStep
          settings={settings}
          saving={saving}
          error={error}
          onContinue={() => void save()}
          onBack={() => setProgress({ agent: choice, step: 'defaults' })}
        />
      </>
    )
  }

  return (
    <>
      <StepTitle step="agent" />
      <Text variant="body-sm" tone="secondary" className={styles.lede}>
        Which agent should Orbit use by default? New sessions start on this agent unless you choose another.
      </Text>
      {stale && (
        <Text variant="body-sm" tone="secondary">
          {PROVIDER_NAME[stale]}, your default agent, is no longer installed.
        </Text>
      )}
      <div className={styles.list}>
        <RadioGroup aria-label="Default agent" className={styles.radios}>
          {installed.map((p, i) => (
            <Pick key={p} provider={p} picked={p === choice} onPick={() => setPicked(p)} index={i} />
          ))}
        </RadioGroup>
        {others.map((p, i) => (
          <AgentRow key={p} provider={p} presence={detected?.[p] ?? 'unknown'} indent index={installed.length + i} />
        ))}
      </div>
      {asksDot && <DotQuestion answer={hasDot} onAnswer={setHasDot} />}
      <CheckAgain before={installed} nothingNew="No other agents found.">
        <Button
          hierarchy="primary"
          size="sm"
          disabled={saving || (asksDot && hasDot === null)}
          onClick={() => void continueFromAgent()}
        >
          Continue
        </Button>
      </CheckAgain>
      {error && <SettingsError error={error} />}
    </>
  )
}

/**
 * A first run's color theme: Settings > Appearance's color list and preview, starting on the theme main started a first
 * run on (Orbit's own of the Mac's light or dark). A pick is saved and drawn at once, as in Settings; Continue finishes
 * setup, Back returns to defaults with picks kept. Both wait while a pick is still being written, and the list
 * is locked while Continue finishes setup: leaving would unmount the list before a failed write could say it was not
 * saved.
 */
function ThemeStep({
  settings,
  saving,
  error,
  onContinue,
  onBack,
}: {
  settings: OrbitBridge['settings']
  saving: boolean
  error: string | null
  onContinue(): void
  onBack(): void
}) {
  const [themeSaving, setThemeSaving] = useState(false)
  const busy = saving || themeSaving
  return (
    <>
      <Text variant="body-sm" tone="secondary" className={styles.lede}>
        Pick a color theme. Orbit starts on the one that matches your Mac's appearance. You can change it, and the text
        and icon themes, in Settings &gt; Appearance.
      </Text>
      <div className={styles.themes}>
        <AppearanceSettings settings={settings} only="color" onSaving={setThemeSaving} disabled={saving} />
      </div>
      <SetupActions busy={busy} onContinue={onContinue} onBack={onBack} />
      {error && <SettingsError error={error} />}
    </>
  )
}

/** The question picking ChatGPT asks: Yes turns the dot on (dot.enabled 'on'), No turns it off. */
export const DOT_QUESTION = 'Do you already have a ChatGPT dot?'

/** Yes and No under DOT_QUESTION, as radios like the agents'; neither is picked until Chad answers. */
function DotQuestion({ answer, onAnswer }: { answer: boolean | null; onAnswer(has: boolean): void }) {
  const options = [
    { has: true, label: 'Yes' },
    { has: false, label: 'No' },
  ]
  return (
    <div className={styles.question}>
      <Text variant="body-sm" tone="secondary">
        {DOT_QUESTION}
      </Text>
      <div className={styles.list}>
        <RadioGroup aria-label={DOT_QUESTION} className={styles.radios}>
          {options.map(({ has, label }) => (
            <InputControlItem
              key={label}
              variant="radio"
              className={styles.choice}
              aria-label={label}
              label={
                <Text as="span" variant="body-emphasis-sm" tone="primary">
                  {label}
                </Text>
              }
              state={answer === has ? 'selected' : 'enabled'}
              onToggle={() => onAnswer(has)}
            />
          ))}
        </RadioGroup>
      </div>
    </div>
  )
}

function NoneFound() {
  return (
    <>
      <Text variant="body-sm" tone="secondary" className={styles.lede}>
        Orbit runs sessions on Claude, ChatGPT or Gemini, and needs at least one of them on this Mac. Install one here,
        or install it yourself and check again.
      </Text>
      <div className={styles.list}>
        {CLI_PROVIDERS.map((p, i) => (
          <AgentRow key={p} provider={p} presence="missing" index={i} />
        ))}
      </div>
      <CheckAgain before={[]} nothingNew="Still none found." />
    </>
  )
}

/**
 * The page's action row: `children` (Continue), then Check again, which runs detection again so an agent installed
 * outside Orbit turns up without a restart. A check that finds no agent installed beyond `before` says
 * `nothingNew` (one gone and another found is something new); one that finds something changes the page (a new radio,
 * or the board); a failed one says why. With every agent already in `before` there is nothing left to find: only
 * `children`.
 */
function CheckAgain({ children, before, nothingNew }: { children?: ReactNode; before: CliProvider[]; nothingNew: string }) {
  const unfound = CLI_PROVIDERS.some((p) => !before.includes(p))
  const { refresh } = useAgents()
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const check = async () => {
    setChecking(true)
    setResult(null)
    setError(null)
    try {
      const found = installedAgents(await refresh())
      setResult(found.some((p) => !before.includes(p)) ? null : nothingNew)
    } catch (err) {
      setError(`Could not check: ${errorMessage(err)}`)
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <div className={styles.actions}>
        {children}
        {unfound && (
          <Button hierarchy="secondary" size="sm" disabled={checking} onClick={() => void check()}>
            {checking ? 'Checking' : 'Check again'}
          </Button>
        )}
        {result && (
          <Text variant="body-sm" tone="tertiary" role="status">
            {result}
          </Text>
        )}
      </div>
      {error && <SettingsError error={error} />}
    </>
  )
}

/** An agent's name over what it is. */
function Name({ provider, dimmed = false }: { provider: CliProvider; dimmed?: boolean }) {
  return (
    <span className={styles.name}>
      <Text as="span" variant="body-emphasis-sm" tone={dimmed ? 'tertiary' : 'primary'}>
        {PROVIDER_NAME[provider]}
      </Text>
      <Text as="span" variant="body-sm" tone="tertiary">
        {AGENT_WHAT[provider]}
      </Text>
    </span>
  )
}

/**
 * An installed agent: its radio, then Found at the right, or for Claude while signed out, Sign in; a failed sign-in
 * says why under it.
 */
function Pick({ provider, picked, onPick, index }: { provider: CliProvider; picked: boolean; onPick(): void; index: number }) {
  return (
    <div className={styles.pick} style={rise(index)}>
      <AgentStatus provider={provider} presence="installed" fallback="Found" noteClassName={styles.failure}>
        {(status) => (
          <div className={styles.pickRow}>
            <InputControlItem
              variant="radio"
              className={styles.choice}
              aria-label={PROVIDER_NAME[provider]}
              aria-description={AGENT_WHAT[provider]}
              label={<Name provider={provider} />}
              state={picked ? 'selected' : 'enabled'}
              onToggle={onPick}
            />
            <span className={styles.status}>{status}</span>
          </div>
        )}
      </AgentStatus>
    </div>
  )
}

/**
 * An agent that cannot be picked: dimmed, Not found with Install (which installs it from Orbit, then detects again), or
 * a note when its lookup failed; a failed install says why, with its output, under it. Indented under radios so the
 * names line up.
 */
function AgentRow({ provider, presence, indent = false, index }: { provider: CliProvider; presence: AgentPresence; indent?: boolean; index: number }) {
  return (
    <div className={styles.agent} data-indent={indent || undefined} style={rise(index)}>
      <AgentStatus provider={provider} presence={presence} fallback={presence === 'missing' ? 'Not found' : 'Could not check'} noteClassName={styles.failure}>
        {(status) => (
          <div className={styles.row}>
            <Name provider={provider} dimmed />
            <span className={styles.status}>{status}</span>
          </div>
        )}
      </AgentStatus>
    </div>
  )
}

/** Each row rises in a beat after the one above it. */
const rise = (index: number): CSSProperties => ({ '--rise-index': index }) as CSSProperties
