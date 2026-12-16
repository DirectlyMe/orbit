import { Button, HStack, Text } from '@orbit/design-system'
import type { ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { useAction } from '../state/useAction'

/**
 * Over the board's columns, why Claude Projects could not be read (their cards keep what was last read), or what a read
 * left out, with Try again; nothing while they read fine or are off. The sentence is main's, which says what to do.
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
      <Button hierarchy="secondary" size="xs" disabled={busy} onClick={() => void run(onRetry)}>
        Try again
      </Button>
      {error && (
        <Text variant="body-sm" tone="system-destructive" role="alert">
          {error}
        </Text>
      )}
    </HStack>
  )
}
