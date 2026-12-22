import { Button, HStack, Text } from '@orbit/design-system'
import { SettingsError } from '../HousekeepingPicker'
import type { ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { useSecond } from '../state/useNow'
import { useAction } from '../state/useAction'

function Retry({ retryAt, label, busy, onClick }: { retryAt?: number; label: string; busy: boolean; onClick(): void }) {
  const now = useSecond()
  const seconds = Math.ceil(((retryAt ?? 0) - now) / 1000)
  return (
    <Button hierarchy="secondary" size="xs" disabled={busy || seconds > 0} onClick={onClick}>
      {seconds > 0 ? `Retry in ${seconds}s` : label}
    </Button>
  )
}

/** Home names the affected projects. An open project retries only its own failed thread read. */
export function ClaudeProjectsNotice({ status, projectId, onRetry }: { status: ClaudeProjectsStatus | null; projectId?: string; onRetry(projectId?: string): Promise<unknown> }) {
  const { run, busy, error } = useAction()
  if (status?.state !== 'ready' && status?.state !== 'error') return null
  const project = projectId && status.state === 'ready' ? status.projects.find((p) => p.id === projectId) : undefined
  const retryThreads = project?.threadReadFailed
  const notices = [status.state === 'error' ? status.error : status.warning, project?.threadWarning]
  if (retryThreads) {
    notices.push(status.threads.some((t) => t.projectId === projectId)
      ? 'Showing the last known threads. This project is read-only.'
      : 'Threads are unavailable. This project is read-only.')
  } else if (!projectId && status.state === 'ready') {
    const failed = status.projects.filter((p) => p.threadReadFailed)
    if (failed.length) {
      const names = failed.length > 3 ? `${failed.length} projects` : failed.map((p) => p.name).join(', ')
      notices.push(`Could not refresh threads for ${names}. Open the project to retry.`)
    }
    if (status.projects.some((p) => !p.threadReadFailed && p.threadWarning)) notices.push('Some thread lists are incomplete.')
  }
  const problem = notices.filter(Boolean).join(' ')
  if (!problem) return null
  return (
    <HStack gap="gap-lg" align="center">
      <Text variant="body-sm" tone="system-warning" role="status">
        {`Claude Projects: ${problem}`}
      </Text>
      {(status.state === 'error' || retryThreads) && (
        <Retry busy={busy} retryAt={status.state === 'error' ? status.retryAt : project?.threadRetryAt}
          label={retryThreads ? 'Retry threads' : 'Try again'} onClick={() => void run(() => retryThreads ? onRetry(projectId) : onRetry())} />
      )}
      {error && <SettingsError error={error} />}
    </HStack>
  )
}
