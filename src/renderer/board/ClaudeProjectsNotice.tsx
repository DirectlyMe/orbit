import { Button, HStack, Text } from '@orbit/design-system'
import { SettingsError } from '../HousekeepingPicker'
import type { ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { useAction } from '../state/useAction'

/**
 * Over the board's columns, why Claude Projects could not be read (their cards keep what was last read), with Try again,
 * or what a read left out (the next read says it again, so there is nothing to try); nothing while they read fine or
 * are off. The sentence is main's, which says what to do.
 */
export function ClaudeProjectsNotice({ status, onRetry }: { status: ClaudeProjectsStatus | null; onRetry(): Promise<unknown> }) {
  const { run, busy, error } = useAction()
  const problem = status?.state === 'error' ? status.error : status?.state === 'ready' ? status.warning : undefined
  if (!problem) return null
  return (
    <HStack gap="gap-lg" align="center">
      <Text variant="body-sm" tone="system-warning" role="status">
        {`Claude Projects: ${problem}`}
      </Text>
      {status?.state === 'error' && (
        <Button hierarchy="secondary" size="xs" disabled={busy} onClick={() => void run(onRetry)}>
          Try again
        </Button>
      )}
      {error && <SettingsError error={error} />}
    </HStack>
  )
}
