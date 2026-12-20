import type { DatabaseSync } from 'node:sqlite'
import type { ManagedProject, ManagedRequest } from '../shared/managedRuns'

export type Pending = {
  view: ManagedRequest
  caller: ManagedProject
  project: ManagedProject
  destination: ManagedProject
  token: string | null
  replaceToken?: string
  finishedAttempt?: string
  resolve(result: string): void
  cancel(): void
  cleanup(): void
  expiresAt: number
}

// These approvals live only as long as their MCP calls. Never persist them as provider
// requests or give the board an id that could be used for one-click approval.
const requests = new WeakMap<DatabaseSync, Map<string, Pending>>()

export function managedRequests(db: DatabaseSync) {
  let pending = requests.get(db)
  if (!pending) {
    pending = new Map()
    requests.set(db, pending)
  }
  return pending
}

// Stop can abandon a turn while its MCP connection remains open.
export function cancelManagedReview(db: DatabaseSync, runId: string): void {
  requests.get(db)?.get(runId)?.cancel()
}

export function hasManagedReview(db: DatabaseSync, runId: string): boolean {
  const request = requests.get(db)?.get(runId)
  return !!request && request.expiresAt > Date.now()
}
