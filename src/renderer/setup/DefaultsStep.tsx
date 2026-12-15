import { Text } from '@orbit/design-system'
import { useState } from 'react'
import type { CliProvider, OrbitBridge } from '../../shared/types'
import { ForYouSettings } from '../ForYouSettings'
import { HousekeepingPicker } from '../HousekeepingPicker'
import { NavigationSettings, type NavigationPreferences } from '../NavigationSettings'
import { OpenStartedPicker } from '../OpenStartedPicker'
import settingsStyles from '../Settings.module.css'
import styles from './SetupPage.module.css'
import { SetupActions } from './SetupActions'

export function DefaultsStep({
  settings,
  navigation,
  preferred,
  onContinue,
  onBack,
}: {
  settings: OrbitBridge['settings']
  navigation: NavigationPreferences
  preferred: CliProvider
  onContinue(): void
  onBack(): void
}) {
  const [sessionSaving, setSessionSaving] = useState(false)
  const [housekeepingSaving, setHousekeepingSaving] = useState(false)
  const [tasksSaving, setTasksSaving] = useState(false)
  const busy = navigation.savingNavigation || sessionSaving || housekeepingSaving || tasksSaving

  return (
    <>
      <Text variant="body-sm" tone="secondary" className={styles.lede}>
        Choose how you want to navigate Orbit, open sessions, and let agents handle housekeeping and Tasks.
      </Text>
      <div className={`${settingsStyles.compactRows} ${styles.defaults}`}>
        <div role="group" aria-label="Navigation and sessions" className={settingsStyles.group}>
          <NavigationSettings preferences={navigation} activeNavOnly />
          <OpenStartedPicker settings={settings} onSaving={setSessionSaving} />
        </div>
        <div role="group" aria-label="Housekeeping" className={settingsStyles.group}>
          <HousekeepingPicker settings={settings} preferred={preferred} onSaving={setHousekeepingSaving} />
          <Text variant="body-sm" tone="tertiary">Use housekeeping to generate session titles and spot questions that need your attention.</Text>
        </div>
        <div className={settingsStyles.group}>
          <Text variant="body-emphasis-sm" as="h2" className={styles.sectionTitle}>Tasks</Text>
          <ForYouSettings settings={settings} preferred={preferred} onSaving={setTasksSaving} />
        </div>
      </div>
      <SetupActions busy={busy} onContinue={onContinue} onBack={onBack} />
    </>
  )
}
