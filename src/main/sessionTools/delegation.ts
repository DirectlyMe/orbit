import { CODEX_COMMANDS } from '../../shared/commands'
import type { DatabaseSync } from 'node:sqlite'
import { AGENT_DEFAULT_KEY, AGENT_PREFERRED_KEY, HIDDEN_KEY, parseAgentDefault, parseHidden } from '../../shared/agents'
import type { UserMessage } from '../../shared/attachments'
import { DELEGATION_KEY, delegationRoles, delegationRunKey, isDelegationStrategy, parseDelegation } from '../../shared/delegation'
import { catalog, controllable, effectiveModelVisibility, modelKey, modelShown, MODELS_SHOWN_KEY, parseShown } from '../../shared/models'
import { DELEGATION_OPENER } from '../../shared/orbitContext'
import { onUnlessOff } from '../../shared/onOff'
import { OPENROUTER_SHOWN_KEY } from '../../shared/openrouter'
import { isActive } from '../../shared/status'
import { CLI_PROVIDERS, isCliProvider, type AgentChoice, type Provider, type Run } from '../../shared/types'
import { standardRates } from '../cost/prices'
import { stmt } from '../store/db'
import { getRun } from '../store/runs'
import { getSetting } from '../store/settings'

const STRATEGY = {
  conservative: 'Do most work yourself. Delegate only substantial, independent, clearly specified subtasks where savings outweigh starting a worker.',
  balanced: 'For substantial tasks, plan and delegate the implementation or investigation to a lower-cost worker. Keep complex decisions, integration and final verification yourself.',
  economy: 'Give one lower-cost worker the full execution loop, including tools, tests and fixes. Minimize your own investigation. Intervene for blockers and final verification.',
}

type Role = 'execute' | 'review'
interface Worker { lead_id: string; seq: number; role: Role; corrected: number }

function worker(db: DatabaseSync, id: string): Worker | undefined {
  return stmt(db, 'SELECT * FROM delegation_workers WHERE run_id = ?').get(id) as Worker | undefined
}

function turn(db: DatabaseSync, id: string): number | undefined {
  return stmt(db, 'SELECT seq FROM delegation_turns WHERE run_id = ?').get(id)?.seq as number | undefined
}

interface Availability {
  providerShown?: (provider: Provider) => boolean
  routerAvailable?: () => boolean
}

function policy(db: DatabaseSync, run: Run, { providerShown, routerAvailable }: Availability) {
  if (!controllable(run)) return null
  const override = getSetting(db, delegationRunKey(run.id))
  const settings = parseDelegation(getSetting(db, DELEGATION_KEY))
  const strategy = isDelegationStrategy(override) ? override : settings.strategy
  const roles = (id: string, provider: Run['provider']) => delegationRoles(settings, modelKey(id, provider))
  if (strategy === 'off' || !roles(run.model, run.provider).includes('lead')) return null
  const hidden = providerShown ? CLI_PROVIDERS.filter((p) => !providerShown(p)) : parseHidden(getSetting(db, HIDDEN_KEY))
  const geminiDefault = getSetting(db, AGENT_PREFERRED_KEY) === 'gemini' ? parseAgentDefault(getSetting(db, AGENT_DEFAULT_KEY))?.model : undefined
  const shown = effectiveModelVisibility(parseShown(getSetting(db, MODELS_SHOWN_KEY)), hidden.includes('claude'), hidden.includes('gemini'), geminiDefault)
  const router = routerAvailable?.() && onUnlessOff(getSetting(db, OPENROUTER_SHOWN_KEY))
  const offered = catalog().filter((m) => isCliProvider(m.provider) && modelShown(m, shown) &&
    (m.route ? settings.crossProvider && router : !hidden.includes(m.provider)))
  if (!offered.some((m) => m.id === run.model && m.provider === run.provider)) return null
  const models = offered.flatMap((m) => {
    if (!isCliProvider(m.provider) || (!settings.crossProvider && m.provider !== run.provider)) return []
    const allowed = roles(m.id, m.provider).filter((role) => role !== 'lead')
    if (!allowed.length) return []
    const rate = standardRates(m.provider, m.id)
    return [{ provider: m.provider, model: m.id, roles: allowed, ...(rate && { usdPerMillion: [rate.input, rate.output] }) }]
  })
  return { strategy, models, selfReview: roles(run.model, run.provider).includes('review') }
}

/** Attach to the provider's copy only, on actual delivery. A steer continues the same budget. */
export function delegationMessage(db: DatabaseSync, run: Run, message: UserMessage, seq: number, availability: Availability): UserMessage {
  if (message.command && (run.provider !== 'codex' || CODEX_COMMANDS.some((c) => c.name === message.command?.name))) return message
  const child = worker(db, run.id)
  if (child) return withPolicy(message, [
    `You are the ${child.role === 'review' ? 'independent reviewer (inspect and report findings, do not change files)' : 'executor'} for a bounded assignment. Do the work yourself. Never delegate or message the lead. End with concise evidence, paths, checks and remaining gaps. The lead receives your answer.`,
  ])
  const active = turn(db, run.id)
  const plan = policy(db, run, availability)
  if (!plan || stmt(db, 'SELECT 1 FROM runs WHERE id = ? AND parent_ref IS NOT NULL UNION ALL SELECT 1 FROM shift_items WHERE run_id = ?').get(run.id, run.id)) {
    if (active === undefined) return message
    stmt(db, 'DELETE FROM delegation_turns WHERE run_id = ?').run(run.id)
    return withPolicy(message, ['Automatic delegation is off. Do the work directly unless the user explicitly requests side sessions.'])
  }
  stmt(db, 'INSERT OR REPLACE INTO delegation_turns(run_id, seq) VALUES (?, ?)').run(run.id, seq)
  return withPolicy(message, [
    `The user enabled ${plan.strategy} automatic delegation in Orbit. ${STRATEGY[plan.strategy]}`,
    'Define acceptance criteria and important edge cases first. Keep trivial, tightly coupled or already cached work local. Avoid duplicating worker context.',
    'Use only Orbit start_side_session for delegation, never native subagents. Supply exact provider, model, role (execute or review), a self-contained prompt with scope, constraints and checks, and wait=true or wait_for_session. Share only necessary context. Never assign overlapping writes.',
    'Prefer the least costly capable executor. At most two concurrent workers and four total. Return failed checks to the same worker via send_to_session once, then resolve or report blockers yourself.',
    plan.selfReview ? 'Independently verify the result against the original request before answering.' : 'For delegated work use an eligible review worker to independently check the result before answering. If none is available, work directly.',
    'Allowed workers with standard input/output USD per million tokens where known. If none fit, work directly. ' + JSON.stringify(plan.models),
  ])
}

function withPolicy(message: UserMessage, lines: string[]): UserMessage {
  return { ...message, text: [message.text, DELEGATION_OPENER.trimEnd(), ...lines, '</orbit_context>'].join('\n\n') }
}

// A provider that may silently queue or fold a steer cannot tell us which request owns the
// following turn. Use Orbit's ordered outbox so each such follow-up gets exactly one new budget.
export function queueDelegatedReply(db: DatabaseSync, run: Run): boolean {
  if (run.provider !== 'claude' && run.provider !== 'gemini') return false
  const seq = turn(db, run.id)
  return seq !== undefined && seq !== -1
}

/** A worker can spend time preparing its CLI after its launch was approved. */
export function workerStartGuard(db: DatabaseSync, run: Run, availability: Availability, signal?: AbortSignal) {
  const child = worker(db, run.id)
  if (!child) return undefined
  return () => {
    const parent = getRun(db, child.lead_id)
    if (!parent) throw new Error('The lead is gone.')
    authorizeWorker(db, parent, run, child.role, availability, signal, run.id)
  }
}

/** Enforced inside the card's serialized start/send, again when the new run is committed. */
export function authorizeWorker(db: DatabaseSync, lead: Run, choice: Pick<AgentChoice, 'model' | 'provider'>, requested: unknown, availability: Availability, signal?: AbortSignal, targetId?: string) {
  if (worker(db, lead.id)) throw new Error('A delegated worker cannot start or message another session. Return your result to the lead.')
  const seq = turn(db, lead.id)
  const previous = targetId ? worker(db, targetId) : undefined
  if (seq === -1 && !isActive(lead.status)) throw new Error('The lead is no longer working on this request.')
  if (seq === undefined || seq === -1) {
    if (requested !== undefined || previous) throw new Error('Automatic delegation is off for this request.')
    return null
  }
  if (signal?.aborted || !isActive(lead.status) || lead.stopping) throw new Error('The lead is no longer working on this request.')
  const role = previous?.role ?? requested ?? 'execute'
  if (role !== 'execute' && role !== 'review') throw new Error('Use the execute or review role.')
  const plan = policy(db, lead, availability)
  if (!plan?.models.some((m) => m.provider === choice.provider && m.model === choice.model && m.roles.includes(role))) {
    throw new Error(`This model is not enabled for ${role} on this request. Use an allowed model or complete the work yourself.`)
  }
  if (targetId) {
    if (!previous || previous.lead_id !== lead.id || previous.seq !== seq || previous.corrected) {
      throw new Error('Only one follow-up to a worker from this request is allowed.')
    }
  } else {
    const count = stmt(db, 'SELECT count(*) AS n FROM delegation_workers WHERE lead_id = ? AND seq = ?').get(lead.id, seq)
    if (Number(count?.n) >= 4) throw new Error('Four workers already started for this request. Finish with the available results.')
  }
  return { seq, role }
}
