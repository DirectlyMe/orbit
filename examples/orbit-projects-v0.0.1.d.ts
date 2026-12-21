// Experimental Orbit plugin API 0.0.1 for views with the three Projects grants.
// Replies cross a process boundary. Validate them before using these shapes.
export type Identity = { workspaceId: string; userId: string; workspaceSlug: string | null }
export type Snapshot = {
  identity: Identity
  revision: number
  families: Array<{
    root: string
    openTarget: string
    members: Array<{ ref: string; title: string; provider: string }>
  }>
}
export type Destination =
  | { primary: string; directProjectId: null }
  | { primary: null; directProjectId: string }
export type LinkEntry = (Destination | { primary: null; directProjectId: null }) & {
  related: string[]
  source: 'manual' | 'title' | 'branch' | 'worktree' | 'launch' | 'message'
  order: number
  revision: number
}
export type SavedRecords = {
  revision: number
  book: { entries: Record<string, LinkEntry> }
  preferences?: unknown
  anchor?: unknown
}
export type Connection = SavedRecords & {
  identity: Identity
  sessions: Snapshot
  sessionRef?: string | undefined
  returnKey?: string | undefined
  capabilities: string[]
}
export type SessionLabel = {
  ref: string
  text: string
  reference?: { key: string; url: string; status?: string | undefined; collapseLeadingKey?: boolean }
}
export type ConnectorRequest = { operation: string; args: Record<string, unknown> }
export type Proposal = Destination & { title: string; context: string }
export type ProjectCall =
  | [method: 'connect' | 'snapshot' | 'beginContext' | 'close']
  | [method: 'read' | 'contextRead', input: ConnectorRequest]
  | [method: 'save', input: SavedRecords]
  | [method: 'labels', input: { labels: readonly SessionLabel[] }]
  | [method: 'open', input: { ref: string; returnKey?: string | undefined }]
  | [method: 'external', input: { url: string }]
  | [method: 'compose', input: Proposal]
export type ProjectMethod = ProjectCall[0]
export interface ProjectsApi {
  call(...args: ProjectCall): Promise<unknown>
}
export type ViewEntry = { theme: Readonly<Record<string, string>> } & (
  | { kind: 'tab' }
  | { kind: 'action'; token: string }
)
declare global {
  interface Window {
    readonly orbitPlugin: {
      views: { onOpen(receive: (entry: ViewEntry) => void): () => void }
      projects: ProjectsApi
      extensions: { setLabels(labels: readonly SessionLabel[]): Promise<void> }
    }
  }
}
