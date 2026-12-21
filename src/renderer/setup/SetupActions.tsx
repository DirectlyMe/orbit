import { Button } from '@orbit/design-system'
import styles from './SetupPage.module.css'

export function SetupActions({ busy, continueDisabled, onContinue, onBack }: {
  busy: boolean
  continueDisabled?: boolean
  onContinue(): void
  onBack(): void
}) {
  return (
    <div className={styles.actions}>
      <Button hierarchy="secondary" size="sm" disabled={busy} onClick={onBack}>
        Back
      </Button>
      <Button hierarchy="primary" size="sm" disabled={busy || continueDisabled} onClick={onContinue}>
        Continue
      </Button>
    </div>
  )
}
