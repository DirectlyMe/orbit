import type { Revision } from './portableAgents'
import type { CliProvider } from './types'

export interface ManagedConfig {
  folder: string
  provider: CliProvider
  model: string
  /** Optional daily wall-clock time, on this Mac. */
  time: string | null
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
  error: string | null
}

export interface ManagedBridge {
  state(draft: Revision): Promise<ManagedState>
  chooseFolder(): Promise<string | null>
  configure(draft: Revision, token: string | null, config: ManagedConfig): Promise<void>
  schedule(draft: Revision, token: string, enabled: boolean): Promise<void>
  runNow(draft: Revision, token: string): Promise<void>
  resetSession(draft: Revision, token: string): Promise<void>
}
