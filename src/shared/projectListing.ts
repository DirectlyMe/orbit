import {
  CLAUDE_PROJECT_THREAD_STATUSES,
  threadsByProject,
  type ClaudeProject,
  type ClaudeProjectsStatus,
  type ClaudeProjectThread,
} from './claudeProjects'
import { isRecord, trimmedText } from './guards'
import { createProjectReadQueue } from './projectReadQueue'

/** Normalized pages from the preview's in-memory source. No account or transport is assumed. */
interface Page { rows: unknown[]; truncated?: boolean }
export interface ProjectListingSource {
  projects(): Promise<Page>
  threads(projectId: string): Promise<Page>
}

const threadStatuses = new Set<string>([...CLAUDE_PROJECT_THREAD_STATUSES, 'unknown'])
const nullableText = (value: unknown) => value === null || typeof value === 'string'
const optionalRef = (value: unknown) => value === undefined || !!trimmedText(value)

function projectRow(row: unknown): row is ClaudeProject {
  return isRecord(row) && !!trimmedText(row.id) && !!trimmedText(row.name) && nullableText(row.topic)
    && nullableText(row.archivedAt) && nullableText(row.lastActivityAt) && nullableText(row.coordinatorSessionId)
    && typeof row.hasUnread === 'boolean' && optionalRef(row.localRef)
}

function threadRow(row: unknown, projectId: string): row is ClaudeProjectThread {
  return isRecord(row) && row.projectId === projectId && !!trimmedText(row.id) && !!trimmedText(row.title)
    && typeof row.status === 'string' && threadStatuses.has(row.status)
    && Number.isSafeInteger(row.replyCount) && nullableText(row.lastActivityAt) && nullableText(row.latestLine)
    && typeof row.hasUnread === 'boolean' && typeof row.working === 'boolean' && nullableText(row.sessionId)
    && optionalRef(row.localRef) && Array.isArray(row.pullRequests)
    && row.pullRequests.every((pr) => isRecord(pr) && !!trimmedText(pr.url) && Number.isSafeInteger(pr.number))
}

// Never mistake a broken nonempty page for a successful deletion of every row.
function parsePage<T extends { id: string }>(page: Page, valid: (row: unknown) => row is T) {
  if (!Array.isArray(page?.rows)) throw new Error('Missing project data.')
  const seen = new Set<string>()
  const rows: T[] = []
  for (const row of page.rows) {
    if (!valid(row) || seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  if (!rows.length && (page.rows.length || page.truncated)) throw new Error('No usable project data.')
  return { rows: structuredClone(rows), incomplete: !!page.truncated || rows.length !== page.rows.length }
}

function failure(error: unknown) {
  const code = isRecord(error) && error.statusCode
  const delay = isRecord(error) && error.retryAfterMs
  return {
    denied: code === 401 || code === 403,
    retryAt: typeof delay === 'number' && delay > 0 ? Date.now() + delay : undefined,
    limited: code === 429,
  }
}

type Listing = Extract<ClaudeProjectsStatus, { state: 'ready' | 'error' }>
type Group = { project: ClaudeProject; threads: ClaudeProjectThread[] }

/** Coalesce a board refresh and its thread reads. Only the current access period may publish. */
export function createProjectListingReader(
  source: ProjectListingSource,
  current: () => ClaudeProjectsStatus | undefined,
  publish: (next: Listing, accessEnded?: boolean) => void,
) {
  const queue = createProjectReadQueue()
  let generation = 0
  let full: Promise<void> | undefined

  // Drop revoked rows as soon as the source tells us, even if another project is still loading.
  function evict(keep: (id: string) => boolean) {
    const latest = current()
    if (latest?.state !== 'ready' && latest?.state !== 'error') return
    const projects = latest.projects.filter((p) => keep(p.id))
    if (projects.length !== latest.projects.length) {
      publish({ ...latest, projects, threads: latest.threads.filter((t) => keep(t.projectId)) })
    }
  }

  const group = async (project: ClaudeProject, cached: ClaudeProjectThread[]): Promise<Group | null> => {
    const clean = { ...project }
    delete clean.threadReadFailed
    delete clean.threadRetryAt
    delete clean.threadWarning
    try {
      const { rows, incomplete } = await queue.run('threads/' + project.id, async () =>
        parsePage(await source.threads(project.id), (row): row is ClaudeProjectThread => threadRow(row, project.id)))
      if (incomplete) clean.threadWarning = 'Some threads were omitted from this list.'
      return { project: clean, threads: rows }
    } catch (error) {
      const { denied, retryAt, limited } = failure(error)
      if (denied) return null
      clean.threadReadFailed = true
      clean.threadRetryAt = retryAt
      if (limited) clean.threadWarning = 'Thread reads are rate limited.'
      return { project: clean, threads: cached }
    }
  }

  async function refreshAll(start: number) {
    const previous = current()
    const cached = previous?.state === 'ready' || previous?.state === 'error' ? previous : { projects: [], threads: [] }
    let page
    try {
      page = await queue.run('projects', async () => parsePage(await source.projects(), projectRow))
    } catch (error) {
      if (start !== generation) return
      const { denied, limited, retryAt } = failure(error)
      publish({
        state: 'error', projects: denied ? [] : cached.projects, threads: denied ? [] : cached.threads, retryAt,
        error: denied ? 'Project access was lost.' : limited ? 'Project reads are rate limited.' : 'Could not refresh the project list.',
      }, denied)
      return
    }
    if (start !== generation) return
    const byProject = threadsByProject(cached.threads)
    if (!page.incomplete) {
      const ids = new Set(page.rows.map((p) => p.id))
      evict((id) => ids.has(id))
    }
    const results = await Promise.all(page.rows.map(async (p) => {
      const result = await group(p, byProject.get(p.id) ?? [])
      if (!result && start === generation) evict((id) => id !== p.id)
      return result
    }))
    if (start !== generation) return
    const groups = results.filter((g) => g !== null)
    const warnings = []
    if (page.incomplete) warnings.push('Some projects were omitted from this list.')
    if (groups.length !== results.length) warnings.push('Some projects are no longer accessible.')
    publish({
      state: 'ready', projects: groups.map((g) => g.project), threads: groups.flatMap((g) => g.threads),
      warning: warnings.join(' ') || undefined,
    })
  }

  async function retryProject(id: string) {
    const start = generation
    const before = current()
    if (before?.state !== 'ready') return
    const project = before.projects.find((p) => p.id === id)
    if (!project?.threadReadFailed) return
    const next = await group(project, before.threads.filter((t) => t.projectId === id))
    const latest = current()
    if (start !== generation || latest?.state !== 'ready' || !latest.projects.includes(project)) return
    publish({
      ...latest,
      projects: latest.projects.flatMap((p) => p !== project ? [p] : next ? [next.project] : []),
      threads: [...latest.threads.filter((t) => t.projectId !== id), ...(next?.threads ?? [])],
      warning: next ? latest.warning : 'Some projects are no longer accessible.',
    })
  }

  return {
    refresh(id?: string) {
      if (full) return full
      if (id) return retryProject(id)
      const start = generation
      full = refreshAll(start).finally(() => { if (start === generation) full = undefined })
      return full
    },
    // A mutation supersedes pending data but must not bypass a provider's cooldown.
    reset(keepCooldowns = false) {
      generation++
      full = undefined
      queue.reset(keepCooldowns)
    },
  }
}
