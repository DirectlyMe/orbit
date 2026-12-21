import { Button, Text, VerticalTabs } from '@orbit/design-system'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { OrbitBridge } from '../shared/types'
import { useSetupCovers } from './state/covered'
import { ApprovalHookSettings } from './ApprovalHookSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { DefaultModelPicker } from './DefaultModelPicker'
import { DelegationPanel } from './DelegationSettings'
import { ExperimentalSettings } from './ExperimentalSettings'
import { ExportSettings } from './ExportSettings'
import { ForYouSettings } from './ForYouSettings'
import { HousekeepingPicker } from './HousekeepingPicker'
import { OpenStartedPicker } from './OpenStartedPicker'
import { ProvidersSettings } from './ProvidersSettings'
import { ReleaseNotesSettings } from './ReleaseNotesSettings'
import { ScheduleSettings } from './ScheduleSettings'
import { ShiftSettings } from './ShiftSettings'
import { SupportedFeatures } from './SupportedFeatures'
import { UpdateSettings } from './UpdateSettings'
import { VoiceSettings } from './VoiceSettings'
import { NavigationSettings, type NavigationPreferences } from './NavigationSettings'
import styles from './Settings.module.css'

/**
 * `fill`: the section takes the content area's full height and a wider measure, laying out its own scrolling panes.
 * `onlyShown`: its body mounts only while it shows (read-only, with no pick in flight to keep).
 */
const SECTIONS = [
  { value: 'general', label: 'General' },
  { value: 'providers', label: 'Providers' },
  { value: 'delegation', label: 'Delegation' },
  { value: 'schedule', label: 'Schedule' },
  { value: 'shifts', label: 'Shifts' },
  { value: 'approvals', label: 'Approvals' },
  { value: 'for-you', label: 'Tasks' },
  { value: 'appearance', label: 'Appearance', fill: true },
  { value: 'voice', label: 'Voice' },
  { value: 'export', label: 'Export' },
  { value: 'experimental', label: 'Experimental' },
  { value: 'supported', label: 'Supported features' },
  { value: 'releases', label: 'Release notes', onlyShown: true },
] as const

export const settingsLabel = (section: SettingsSection) => SECTIONS.find(item => item.value === section)!.label
export type SettingsSection = (typeof SECTIONS)[number]['value']

const fills = (s: (typeof SECTIONS)[number]): boolean => 'fill' in s && s.fill
const onlyShown = (s: (typeof SECTIONS)[number]): boolean => 'onlyShown' in s && s.onlyShown

/**
 * Settings as a page in the content area: a sidebar on its own surface (Back, the title, the section nav) and the
 * chosen section's rows beside it, each side scrolling on its own. General holds the default agent, the tab layout and labels,
 * how wide a session's thread opens, whether new sessions open, the housekeeping backend, and the version with Check for updates; Providers each agent's
 * presence, whether it is shown, and its usage; Schedule the shift schedule and rolling agent hours,
 * with this week's; Shifts when Night shift runs, the model shifts use and whether the Mac stays awake; Approvals the
 * Claude and Codex approval hooks; then Tasks,
 * Appearance, Voice, Export (where session history lives and how to reach it without Orbit), and Experimental (the
 * ChatGPT dot); last, Supported
 * features, a reference of what Orbit does and does not do with each provider; and Release notes, every release this copy
 * carries (the bell's All release notes opens it). The shell owns which section shows (`section`). Back, or Escape that no open control
 * takes, returns to where Settings was opened from.
 */
export function SettingsPage({
  navigation,
  settings,
  approvalHook,
  chrome,
  remoteControl,
  voice,
  storage,
  updates,
  releaseNotes,
  claudeProjects,
  onInstallUpdate,
  section,
  onSection,
  onBack,
}: {
  navigation: NavigationPreferences
  settings: OrbitBridge['settings']
  approvalHook: OrbitBridge['approvalHook']
  chrome: OrbitBridge['chrome']
  /** Each provider's phone connection and its changes, for the Phone lines in Providers. */
  remoteControl: Pick<OrbitBridge, 'remoteControl' | 'onChange'>
  voice: OrbitBridge['voice']
  storage: OrbitBridge['storage']
  /** The update's state and its changes, for the Updates row. */
  updates: Pick<OrbitBridge, 'updates' | 'onChange'>
  releaseNotes: OrbitBridge['releaseNotes']
  /** Claude Projects' status and change events, for Settings > Experimental. */
  claudeProjects?: Pick<OrbitBridge, 'claudeProjects' | 'onChange'>
  /** Restarts into the downloaded update; a failure shows on the shell's error line. */
  onInstallUpdate(): Promise<void>
  /** The section showing. */
  section: SettingsSection
  onSection(section: SettingsSection): void
  onBack(): void
}) {
  const id = useId()
  const mainRef = useRef<HTMLDivElement>(null)

  // Every section shares one scroller: each shows from its top.
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [section])

  // Escape anywhere goes back, unless something over the page has it: an open select stops it before the window, a
  // dialog keeps it for itself, and setup over Settings leaves it be.
  const setupCovers = useSetupCovers()
  useEffect(() => {
    if (setupCovers) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"]')) return
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack, setupCovers])

  const sectionBody = (value: SettingsSection) => {
    switch (value) {
      case 'general':
        return (
          <div className={styles.group}>
            <DefaultModelPicker />
            <NavigationSettings preferences={navigation} />
            <OpenStartedPicker settings={settings} />
            <HousekeepingPicker settings={settings} />
            <UpdateSettings bridge={updates} onInstall={onInstallUpdate} />
          </div>
        )
      case 'providers':
        return <ProvidersSettings settings={settings} chrome={chrome} remoteControl={remoteControl} />
      case 'delegation':
        return <DelegationPanel settings={settings} />
      case 'schedule':
        return <ScheduleSettings settings={settings} />
      case 'shifts':
        return <ShiftSettings settings={settings} />
      case 'approvals':
        return (
          <div className={styles.group}>
            <ApprovalHookSettings settings={settings} approvalHook={approvalHook} />
            <ApprovalHookSettings settings={settings} approvalHook={approvalHook} provider="codex" />
          </div>
        )
      case 'for-you':
        return <ForYouSettings settings={settings} />
      case 'appearance':
        return <AppearanceSettings settings={settings} />
      case 'voice':
        return <VoiceSettings settings={settings} voice={voice} />
      case 'export':
        return <ExportSettings storage={storage} />
      case 'experimental':
        return <ExperimentalSettings settings={settings} {...(claudeProjects ? { claudeProjects } : {})} />
      case 'supported':
        return <SupportedFeatures />
      case 'releases':
        return <ReleaseNotesSettings releaseNotes={releaseNotes} />
    }
  }

  return (
    <div className={styles.page}>
      <div className={styles.frame}>
        <div className={styles.sidebar}>
          <Button hierarchy="ghost" size="xs" startIcon={<ArrowLeft />} onClick={onBack} className={styles.back}>
            Back
          </Button>
          <Text variant="body-title-lg" as="h1" className={styles.title}>
            Settings
          </Text>
          <VerticalTabs
            aria-label="Settings sections"
            items={SECTIONS.map((s) => ({ ...s, panelId: `${id}-${s.value}` }))}
            value={section}
            onValueChange={(next) => onSection(next as SettingsSection)}
          />
        </div>
        <div ref={mainRef} className={styles.main} data-fill={fills(SECTIONS.find((s) => s.value === section)!) || undefined}>
          {/* Every section stays mounted, the others hidden, so a pick still being applied (an approval hook's file
              write) keeps its row, and its error, when Chad looks at another section. Release history mounts only while it shows. */}
          {SECTIONS.map((s) => (
            <div
              key={s.value}
              role="tabpanel"
              id={`${id}-${s.value}`}
              aria-labelledby={`${id}-${s.value}-title`}
              hidden={s.value !== section}
              className={fills(s) ? `${styles.panel} ${styles.fillPanel}` : styles.panel}
            >
              <Text variant="heading-h3" as="h2" id={`${id}-${s.value}-title`}>
                {s.label}
              </Text>
              {(s.value === section || !onlyShown(s)) && sectionBody(s.value)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
