import { CLAUDE_PROJECTS_POLL_MS, type ClaudeProjectsStatus } from '../../shared/claudeProjects'
import { createProjectListingReader, type ProjectListingSource } from '../../shared/projectListing'

/** Simulate one failed billing read without changing the fixture's authoritative conversations. */
export function limitedProjectReads(current: () => ClaudeProjectsStatus | undefined): ProjectListingSource {
  let limited = true
  return {
    async projects() {
      const status = current()
      return { rows: status?.state === 'ready' ? status.projects : [] }
    },
    async threads(id) {
      if (id === 'chan_fixture_app' && limited) {
        limited = false
        throw Object.assign(new Error('Rate limited'), { statusCode: 429, retryAfterMs: 30_000 })
      }
      const status = current()
      return { rows: status?.state === 'ready' ? status.threads.filter((t) => t.projectId === id) : [] }
    },
  }
}

/** The renderer already balances watch/unwatch with visibility and navigation. Static seeds need no timer. */
export function watchProjectListing(
  source: ProjectListingSource,
  enabled: () => boolean,
  current: () => ClaudeProjectsStatus | undefined,
  publish: (next: ClaudeProjectsStatus, accessEnded?: boolean) => void,
) {
  // A queued read can start after the identity that requested the listing has gone away.
  const reader = createProjectListingReader({
    projects: async () => enabled() ? source.projects() : { rows: [] },
    threads: async (id) => enabled() ? source.threads(id) : { rows: [] },
  }, current, publish)
  let timer: ReturnType<typeof setTimeout> | undefined
  let watching = false
  let next = 0
  const poll = async () => {
    clearTimeout(timer)
    if (!watching || !enabled()) return
    if (Date.now() >= next) {
      await reader.refresh()
      next = Date.now() + CLAUDE_PROJECTS_POLL_MS
    }
    if (watching && enabled()) {
      clearTimeout(timer)
      timer = setTimeout(poll, Math.max(0, next - Date.now()))
    }
  }
  return {
    refresh: reader.refresh,
    invalidate: () => reader.reset(true),
    reset() {
      reader.reset()
      clearTimeout(timer)
      next = 0
      if (watching && enabled()) timer = setTimeout(poll, CLAUDE_PROJECTS_POLL_MS)
    },
    watch() {
      watching = true
      void poll()
    },
    unwatch() {
      watching = false
      clearTimeout(timer)
    },
  }
}
