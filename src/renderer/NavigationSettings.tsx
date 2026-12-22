import { Text, ToggleGroup } from '@orbit/design-system'
import { FoldHorizontal, MoveHorizontal, PanelLeft, PanelTop, Shapes, Type } from 'lucide-react'
import { SettingsError } from './HousekeepingPicker'
import type { useOrbit } from './state/useOrbit'
import type { Layout, NavLabels, ThreadWidth } from './views'
import { HistorySettings } from './tabs/HistorySettings'
import styles from './Settings.module.css'

export type NavigationPreferences = Pick<ReturnType<typeof useOrbit>,
  | 'historyInputs' | 'historyError' | 'setHistoryInputs'
  | 'layout' | 'layoutError' | 'setLayout'
  | 'topLabels' | 'topLabelsError' | 'setTopLabels'
  | 'railLabels' | 'setRailLabels'
  | 'threadWidth' | 'threadWidthError' | 'setThreadWidth' | 'savingNavigation'
>

const LAYOUTS = [
  { value: 'top', label: 'Top', icon: <PanelTop /> },
  { value: 'left', label: 'Left', icon: <PanelLeft /> },
] as const

const NAV_LABELS = [
  { value: 'text', label: 'Text', icon: <Type /> },
  { value: 'icons', label: 'Icons', icon: <Shapes /> },
] as const

const THREAD_WIDTHS = [
  { value: 'standard', label: 'Standard', icon: <FoldHorizontal /> },
  { value: 'wide', label: 'Wide', icon: <MoveHorizontal /> },
] as const

export function NavigationSettings({
  preferences: { historyInputs, historyError, setHistoryInputs, layout, layoutError, setLayout, topLabels, topLabelsError, setTopLabels,
    railLabels, setRailLabels, threadWidth, threadWidthError, setThreadWidth },
  activeNavOnly = false,
}: {
  preferences: NavigationPreferences
  activeNavOnly?: boolean
}) {
  return (
    <>
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">
          Layout
        </Text>
        <ToggleGroup
          aria-label="Tab layout"
          items={LAYOUTS}
          value={layout}
          onValueChange={(v) => setLayout(v as Layout)}
        />
      </div>
      {layoutError && <SettingsError error={layoutError} />}
      {(!activeNavOnly || layout === 'top') && (
        <>
          <div className={styles.row}>
            <Text variant="body-sm" tone="secondary">
              Top nav
            </Text>
            <ToggleGroup
              aria-label="Top nav labels"
              items={NAV_LABELS}
              value={topLabels}
              onValueChange={(v) => setTopLabels(v as NavLabels)}
            />
          </div>
          {topLabelsError && <SettingsError error={topLabelsError} />}
        </>
      )}
      {(!activeNavOnly || layout === 'left') && (
        <>
          <div className={styles.row}>
            <Text variant="body-sm" tone="secondary">
              Left nav
            </Text>
            <ToggleGroup
              aria-label="Left nav labels"
              items={NAV_LABELS}
              value={railLabels}
              onValueChange={(v) => setRailLabels(v as NavLabels)}
            />
          </div>
        </>
      )}
      <div className={styles.row}>
        <Text variant="body-sm" tone="secondary">
          Session width
        </Text>
        <ToggleGroup
          aria-label="Session width"
          items={THREAD_WIDTHS}
          value={threadWidth}
          onValueChange={(v) => setThreadWidth(v as ThreadWidth)}
        />
      </div>
      {threadWidthError && <SettingsError error={threadWidthError} />}
      {!activeNavOnly && <HistorySettings value={historyInputs} save={setHistoryInputs} />}
      {!activeNavOnly && historyError && <SettingsError error={historyError} />}
    </>
  )
}
