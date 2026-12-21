import { isRecord } from '../guards'

type Argument = { const: string | number | boolean | string[] } | { format: 'uuid' | 'observed' | 'number' | 'reference' }
export type ManagedRead = {
  tool: string
  args: Record<string, unknown>
  rows: string
  map?: Record<string, string>
  pageSize?: number
  excludeArchived?: boolean
  newestFirst?: string
}
export type Variant = {
  claude?: ManagedRead
  args: Record<string, Argument>
  fields: string[]
  self?: string[]
  remember?: string
}
export type Operation = { name: string; rows?: string; variants: Variant[] }
export type ConnectorProfile = {
  claude?: { endpoint: string; tool: string; args: Record<string, unknown>; user: string; workspace: string }
  name: string
  origin: string
  path: string
  workspace: string
  user: string
  lookup: string
  operations: Operation[]
}

function invalid(): never { throw new Error('Invalid connector profile') }
function field(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value) && !Object.hasOwn(Object.prototype, value)
}
function list(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 64
}
function argument(value: unknown) {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false
  if ('format' in value) return typeof value.format === 'string' && ['uuid','observed','number','reference'].includes(value.format)
  const v = value.const
  return typeof v === 'boolean' || field(v) || (list(v) && v.every(field)) ||
    (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 250)
}

function path(value: unknown) {
  return typeof value === 'string' && value.split('.').length <= 4 && value.split('.').every(field)
}

// Templates contain no expressions. Only constrained, validated input selectors can fill a slot.
function template(value: unknown, args: Record<string, unknown>, depth = 0): boolean {
  if (depth > 8) return false
  if (Array.isArray(value)) return list(value) && value.every(item => template(item, args, depth + 1))
  if (isRecord(value)) return Object.entries(value).every(([key, child]) =>
    field(key) && template(child, args, depth + 1))
  if (typeof value === 'string' && value.startsWith('$')) {
    const key = value.slice(1)
    return key === 'self' || (Object.hasOwn(args, key) && isRecord(args[key]) && 'format' in args[key])
  }
  return typeof value === 'boolean' || field(value)
}

function managed(read: unknown, args: Record<string, unknown>, paged: boolean) {
  return isRecord(read) && field(read.tool) && /^(Get|List|Search|Retrieve)[A-Z]/.test(read.tool) &&
    isRecord(read.args) && template(read.args, args) && path(read.rows) &&
    (read.map === undefined || (isRecord(read.map) && Object.entries(read.map).every(([k, v]) => field(k) && path(v)))) &&
    (read.pageSize === undefined || (paged && Number.isInteger(read.pageSize) && Number(read.pageSize) > 0 && Number(read.pageSize) <= 250)) &&
    (read.newestFirst === undefined || (paged && !read.pageSize && field(read.newestFirst))) &&
    (read.excludeArchived === undefined || (paged && read.excludeArchived === true))
}

/** Only data is accepted. Identity probes have fixed arguments and never return raw responses. */
export function parseConnector(value: unknown): ConnectorProfile {
  if (!isRecord(value) || !field(value.name) || !field(value.path) ||
      typeof value.origin !== 'string' || !/^https:\/\/[a-z0-9.-]+\.[a-z]+$/.test(value.origin) ||
      !list(value.operations)) invalid()
  const managedIdentity = value.claude
  if (managedIdentity !== undefined && (!isRecord(managedIdentity) ||
      typeof managedIdentity.endpoint !== 'string' || !/^https:\/\/[a-z0-9.-]+\.[a-z]+\/mcp(?:\/readonly)?$/.test(managedIdentity.endpoint) ||
      !field(managedIdentity.tool) || !managedIdentity.tool.startsWith('Get') || !isRecord(managedIdentity.args) ||
      !template(managedIdentity.args, {}) || JSON.stringify(managedIdentity.args).includes('$') ||
      !path(managedIdentity.user) || !path(managedIdentity.workspace))) invalid()
  const names = new Set<unknown>()
  for (const op of value.operations) {
    if (!isRecord(op) || !field(op.name) || !/^(get|list)_[a-z0-9_]+$/.test(op.name) ||
        names.has(op.name) || (op.rows !== undefined && !field(op.rows)) || !list(op.variants)) invalid()
    names.add(op.name)
    for (const v of op.variants) {
      if (!isRecord(v) || !isRecord(v.args) || Object.entries(v.args).some(([k,a]) => !field(k) || k === 'cursor' || !argument(a)) ||
          !list(v.fields) || !v.fields.every(f => typeof f === 'string' && f.split('.').length <= 4 && f.split('.').every(field)) ||
          (managedIdentity && op.name !== value.user && op.name !== value.workspace
            ? !managed(v.claude, v.args, !!op.rows) : v.claude !== undefined) ||
          (v.self !== undefined && !(list(v.self) && v.self.every(field))) ||
          (v.remember !== undefined && (!field(v.remember) || !v.fields.includes(v.remember)))) invalid()
    }
  }
  const profile = value as unknown as ConnectorProfile
  const { workspace, user, lookup } = profile
  if (new Set([workspace,user,lookup]).size !== 3 || ![workspace,user,lookup].every(n => names.has(n) && n.startsWith('get_'))) invalid()
  // Neither probe can take a guest-supplied selector.
  for (const name of [workspace, user]) {
    const op = profile.operations.find(candidate => candidate.name === name)!
    const expected = name === workspace ? {} : { query: { const: 'me' } }
    if (op.rows || op.variants.length !== 1 || JSON.stringify(op.variants[0].args) !== JSON.stringify(expected)) invalid()
  }
  lookupRequest(profile, '')
  return profile
}

export function lookupRequest(profile: ConnectorProfile, id: string) {
  const op = profile.operations.find(o => o.name === profile.lookup)
  const args = op?.variants[0]?.args
  if (!args || op?.rows || !args.id || !('format' in args.id) ||
      Object.entries(args).some(([k,v]) => k !== 'id' && !('const' in v))) invalid()
  return { operation: profile.lookup, args: Object.fromEntries(Object.entries(args).map(([k,v]) => [k, 'const' in v ? v.const : id])) }
}
