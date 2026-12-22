import { Button, HStack, Text } from '@orbit/design-system'
import { SettingsError } from '../HousekeepingPicker'
import type { ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { useAction } from '../state/useAction'

/** Home names the affected projects. An open project retries only its own failed thread read. */
export function ClaudeProjectsNotice({ status, projectId, onRetry }: { status: ClaudeProjectsStatus | null; projectId?: string; onRetry(projectId?: string): Promise<unknown> }) {
  const { run, busy, error } = useAction()
  if (status?.state !== 'ready' && status?.state !== 'error') return null
  const failed = status.state === 'ready' ? status.projects.filter((p) => p.threadReadFailed && (!projectId || p.id === projectId)) : []
  const retryThreads = failed.length > 0 && !!projectId
  let problem = status.state === 'error' ? status.error : status.warning
  if (retryThreads) {
    problem = status.threads.some((t) => t.projectId === projectId)
      ? 'Showing the last known threads. This project is read-only.'
      : 'Threads are unavailable. This project is read-only.'
  } else if (failed.length) {
    problem = `Could not refresh threads for ${failed.map((p) => p.name).join(', ')}. Open the project to retry.`
  }
  if (!problem) return null
  return (
    <HStack gap="gap-lg" align="center">
      <Text variant="body-sm" tone="system-warning" role="status">
        {`Claude Projects: ${problem}`}
      </Text>
      {(status.state === 'error' || retryThreads) && (
        <Button hierarchy="secondary" size="xs" disabled={busy} onClick={() => void run(() => retryThreads ? onRetry(projectId) : onRetry())}>
          {retryThreads ? 'Retry threads' : 'Try again'}
        </Button>
      )}
      {error && <SettingsError error={error} />}
    </HStack>
  )
}
