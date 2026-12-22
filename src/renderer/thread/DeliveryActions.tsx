import { Button, HStack, Text } from '@orbit/design-system'
import { START_NEW_RUN } from '../../shared/runs'
import type { DeliveryAction } from '../../shared/types'
import { useAction } from '../state/useAction'

/**
 * Send again and Dismiss on a message Orbit cannot confirm was delivered, as a session's thread offers them:
 * `onResolve` handles the user's choice (absent: only the note). Without `canResend`, only Dismiss, and why (`whyNot`: a run's
 * own words by default; null when the message's note already says). A failed choice says why under the buttons.
 */
export function DeliveryActions({
  canResend,
  inTerminal,
  whyNot = START_NEW_RUN,
  onResolve,
}: {
  canResend: boolean
  inTerminal?: boolean
  whyNot?: string | null
  onResolve?: (action: DeliveryAction) => Promise<unknown>
}) {
  const { run, busy, error } = useAction()
  return (
    <>
      {!canResend && whyNot && (
        <Text variant="body-sm" tone="secondary">
          {whyNot}
        </Text>
      )}
      {onResolve && (
        <HStack gap="gap-sm">
          {canResend && !inTerminal && (
            <Button hierarchy="ghost" size="xs" disabled={busy} onClick={() => void run(() => onResolve('resend'))}>
              Send again
            </Button>
          )}
          <Button hierarchy="ghost" size="xs" disabled={busy} onClick={() => void run(() => onResolve('dismiss'))}>
            Dismiss
          </Button>
        </HStack>
      )}
      {error && (
        <Text variant="body-sm" tone="system-destructive" role="alert">
          {error}
        </Text>
      )}
    </>
  )
}
