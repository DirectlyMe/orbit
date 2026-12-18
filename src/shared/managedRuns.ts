import type { AgentPlan, Revision } from './portableAgents'
import type { CliProvider } from './types'

export const MANAGED_CADENCES = ['daily', 'weekdays'] as const
export type ManagedCadence = (typeof MANAGED_CADENCES)[number]
export const isManagedCadence = (value: unknown): value is ManagedCadence =>
  MANAGED_CADENCES.some((cadence) => cadence === value)

export interface ManagedConfig {
  folder: string
  provider: CliProvider
  model: string
  /** Optional wall-clock time in this Mac's timezone. */
  time: string | null
  cadence?: ManagedCadence
}

export interface ManagedProject {
  folder: string
  folderId: string
}

export interface ManagedBinding extends ManagedConfig {
  token: string
  revision: number
  approved: boolean
  enabled: boolean
}

export interface ManagedState {
  binding: ManagedBinding | null
  models: { provider: CliProvider; id: string; label: string }[]
  nextAt: number | null
  timeZone: string
  runId: string | null
  busy: boolean
  canRun: boolean
  status: string | null
  lastAt: number | null
  lastAttempt: 'preparing' | 'sent' | 'failed' | 'interrupted' | null
  error: string | null
}

export const MANAGED_ACTIONS = ['configure', 'approve', 'enable', 'pause', 'run_now'] as const
export type ManagedAction = (typeof MANAGED_ACTIONS)[number]
export type ManagedDraft = Revision & { definition: AgentPlan }
export type ManagedRequest = {
  id: string
  action: ManagedAction
  draft: ManagedDraft
  config: ManagedConfig
  timeZone: string
}
export type ManagedConversation = { drafts: ManagedDraft[]; request: ManagedRequest | null }

export interface ManagedBridge {
  conversation(runId: string): Promise<ManagedConversation>
  answer(runId: string, requestId: string, accept: boolean): Promise<void>
  state(draft: Revision): Promise<ManagedState>
  chooseFolder(): Promise<string | null>
  reviewFolder(folder: string): Promise<ManagedProject>
  configure(draft: Revision, token: string | null, config: ManagedConfig, expectedProject?: ManagedProject): Promise<void>
  schedule(draft: Revision, token: string, enabled: boolean): Promise<void>
  runNow(draft: Revision, token: string): Promise<void>
  resetSession(draft: Revision, token: string): Promise<void>
}
