import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { canonicalJson, isRecord } from '../../shared/guards'
import { keychainUnavailable, pluginKey, type PluginTrustStatus } from '../../shared/plugins/install'
import { matchPluginGrants } from '../../shared/plugins/manifest'
import { orbitHome } from '../paths'
import { pluginApprovalRevision, type PluginInstallation, type VerifiedBundle } from '../store/plugins'
import { legacyPolicies, localPolicy } from './localPolicy'
import { profilePayload } from './profilePayload'
import { verifyProfileTrust } from './profileTrust'

type ProfileIdentity = { uid: number; path: string; fileId: string; birthTime: string }
type TrustStorage = {
  available(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  decrypt(bytes: Buffer): Promise<string>
}
type TrustDependencies = {
  profileIdentity(): ProfileIdentity
  policyPayload: string
  verifySigned(bundle: VerifiedBundle): void
  storage: TrustStorage
}
type SealedApproval = {
  version: 1
  source: string
  grants: readonly string[]
  policy: string
  profile: string
}
type Restored = { record?: SealedApproval; keychainUnavailable?: boolean }
export const connectorPermissionsChanged = 'Connector permissions changed.'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const supportedGrants = (bundle: VerifiedBundle) => bundle.manifest.connector && matchPluginGrants(bundle.manifest.grants)
const denied = () => new Error('denied')

function readInstallation(db: DatabaseSync, id: string): PluginInstallation | undefined {
  const row = db.prepare('SELECT state FROM plugin_installations WHERE plugin_id=?').get(id)
  return row && JSON.parse(String(row.state)) as PluginInstallation
}

function decode(text: string): SealedApproval {
  const record: unknown = JSON.parse(text)
  if (!isRecord(record) || record.version !== 1 || typeof record.source !== 'string' ||
      !Array.isArray(record.grants) || !record.grants.every(grant => typeof grant === 'string') ||
      typeof record.policy !== 'string' || typeof record.profile !== 'string') throw denied()
  return {
    version: record.version, source: record.source, grants: record.grants,
    policy: record.policy, profile: record.profile,
  }
}

export function createRepositoryTrust({ profileIdentity, policyPayload, verifySigned, storage }: TrustDependencies) {
  const approvals = new WeakMap<DatabaseSync, Map<string, Restored>>()
  // Object key order is immaterial to the local decision, just as it is to
  // withRelease. Independently signed and legacy payloads keep their exact bytes.
  const policy = (bundle: VerifiedBundle) => sha256(policyPayload === localPolicy
    ? canonicalJson([policyPayload, pluginKey(bundle.source), bundle.manifest.grants, bundle.manifest.connector])
    : payload(policyPayload, bundle))
  const fingerprint = () => {
    const { uid, path, fileId, birthTime } = profileIdentity()
    return sha256(JSON.stringify([uid, path, fileId, birthTime]))
  }
  const available = () => storage.available().catch(() => false)

  /** Seal only. A failed or canceled installation must never populate the runtime cache. */
  async function sealApproval(bundle: VerifiedBundle): Promise<string> {
    const grants = supportedGrants(bundle)
    if (!grants) throw new Error('Unsupported plugin grants')
    const record: SealedApproval = { version: 1, source: pluginKey(bundle.source), grants, policy: policy(bundle), profile: fingerprint() }
    if (!await available()) throw new Error(keychainUnavailable)
    try {
      const encrypted = await storage.encrypt(JSON.stringify(record))
      if (encrypted.length) return encrypted.toString('base64')
    } catch { /* An interrupted Keychain operation cannot create approval. */ }
    throw new Error(keychainUnavailable)
  }

  /** Read the committed decision again after Keychain I/O so a concurrent revoke wins. */
  async function restoreApproval(db: DatabaseSync, row: PluginInstallation): Promise<string | undefined> {
    if (row.approval?.kind !== 'local') return
    const { seal } = row.approval
    if (typeof seal !== 'string' || !seal) return
    const bytes = Buffer.from(seal, 'base64')
    if (bytes.toString('base64') !== seal) return
    const source = pluginKey(row.active.source)
    const matches = () => {
      try {
        const current = readInstallation(db, source)
        return current?.approval?.kind === 'local' && current.approval.seal === seal &&
          pluginKey(current.active.source) === source
      } catch { return false }
    }
    if (!matches()) return
    const cache = approvals.get(db) ?? new Map<string, Restored>()
    if (cache.get(seal)?.record) return
    approvals.set(db, cache)
    const restored: Restored = {}
    cache.set(seal, restored)
    let keychainLocked = !await available()
    if (!keychainLocked) {
      try {
        const record = decode(await storage.decrypt(bytes))
        if (cache.get(seal) !== restored || !matches()) return
        restored.record = record
        if (policyPayload !== localPolicy) return
        const currentPolicy = policy(row.active)
        if (record.policy === currentPolicy) return

        // Earlier updaters could retain a decision across a key reorder. Use
        // the original key order only for an identical source and access scope.
        const matchesLegacy = (bundle: VerifiedBundle) =>
          legacyPolicies.some(previous => record.policy === sha256(payload(previous, bundle)))
        if (!matchesLegacy(row.active) && !(row.previous &&
            policy(row.previous) === currentPolicy && matchesLegacy(row.previous))) return

        // Upgrade only the policy encoding of a verified decision. Preserve the
        // original profile binding. A failed rewrap can retry on the next start.
        record.policy = currentPolicy
        if (localChanges(db, row, seal).length) return
        const encrypted = await storage.encrypt(JSON.stringify(record))
        if (encrypted.length && cache.get(seal) === restored && matches()) return encrypted.toString('base64')
        return
      } catch (error) {
        // Electron reports async encryption as available once its encryptor is initialized.
        keychainLocked = error instanceof Error &&
          error.message.startsWith('safeStorage.decryptStringAsync is temporarily unavailable.')
      }
    }
    if (cache.get(seal) === restored && matches()) restored.keychainUnavailable = keychainLocked
  }

  function forgetApproval(db: DatabaseSync, row: PluginInstallation): void {
    if (row.approval?.kind === 'local') approvals.get(db)?.delete(row.approval.seal)
  }

  function localChanges(db: DatabaseSync, row: PluginInstallation, seal: string): string[] {
    const proof = approvals.get(db)?.get(seal)
    if (!proof?.record) return [proof?.keychainUnavailable ? keychainUnavailable : 'Local approval could not be verified.']
    const { source, grants, profile } = proof.record
    const changes: string[] = []
    if (source !== pluginKey(row.active.source)) changes.push('Plugin source changed.')
    if (!supportedGrants(row.active) || !isDeepStrictEqual(grants, row.active.manifest.grants)) changes.push(connectorPermissionsChanged)
    else if (proof.record.policy !== policy(row.active)) changes.push('Orbit connector policy changed.')
    if (profile !== fingerprint()) changes.push('Orbit profile changed.')
    return changes
  }

  /** Settings can display the decision even while an installation is disabled. */
  function approvalStatus(db: DatabaseSync, row: PluginInstallation): PluginTrustStatus {
    const { active, approval } = row
    if (approval?.kind === 'revoked') return { status: 'revoked', changes: [] }
    if (approval?.kind === 'required' && approval.reason === 'grants-changed') {
      return { status: 'required', changes: [connectorPermissionsChanged] }
    }
    try {
      if (approval?.kind === 'local') {
        const changes = localChanges(db, row, approval.seal)
        return { status: changes.length ? 'required' : 'local', changes }
      }
      if (approval?.kind === 'signed') {
        if (!supportedGrants(active)) return { status: 'required', changes: [] }
        verifySigned(active)
        return { status: 'signed', changes: [] }
      }
    } catch { /* Approval could not be checked. */ }
    return { status: 'required', changes: [] }
  }

  function requireApproval(db: DatabaseSync, source: string): string {
    try {
      const row = readInstallation(db, source)
      if (row?.enabled === true && row.active.digest && pluginKey(row.active.source) === source && supportedGrants(row.active)) {
        const { status } = approvalStatus(db, row)
        if (status === 'local' || status === 'signed') {
          return pluginApprovalRevision(db, row.active)
        }
      }
    } catch { /* A malformed installation fails closed. */ }
    throw denied()
  }

  return { approvalStatus, forgetApproval, requireApproval, restoreApproval, sealApproval }
}

function profileIdentity(): ProfileIdentity {
  const uid = process.getuid?.()
  const path = realpathSync.native(orbitHome())
  const info = statSync(path, { bigint: true })
  if (uid === undefined || !info.isDirectory()) throw denied()
  return { uid, path, fileId: `${info.dev}:${info.ino}`, birthTime: info.birthtimeNs.toString() }
}

async function keychain() {
  const { app, safeStorage } = await import('electron')
  await app.whenReady()
  return safeStorage
}

function payload(policy: string, bundle: VerifiedBundle) {
  return JSON.stringify([policy, pluginKey(bundle.source), bundle.manifest.grants, bundle.manifest.connector])
}

export const verifySignedApproval = (bundle: VerifiedBundle) =>
  verifyProfileTrust(join(orbitHome(), 'connector-trust'), payload(profilePayload, bundle))

export const { approvalStatus, forgetApproval, requireApproval, restoreApproval, sealApproval } = createRepositoryTrust({
  profileIdentity,
  policyPayload: localPolicy,
  verifySigned: verifySignedApproval,
  storage: {
    available: async () => process.platform === 'darwin' && (await keychain()).isAsyncEncryptionAvailable(),
    encrypt: async text => (await keychain()).encryptStringAsync(text),
    decrypt: async bytes => {
      const storage = await keychain()
      const decrypted = await storage.decryptStringAsync(bytes)
      return decrypted.shouldReEncrypt ? (await storage.decryptStringAsync(bytes)).result : decrypted.result
    },
  },
})
