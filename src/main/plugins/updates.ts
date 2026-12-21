import type { DatabaseSync } from 'node:sqlite'
import { gt, rcompare, valid } from 'semver'
import { isRecord } from '../../shared/guards'
import { officialPlugins, type PluginCatalog, type PluginRelease } from '../../shared/plugins/catalog'
import { isPluginKey, pluginKey, type PluginReleaseInfo } from '../../shared/plugins/install'
import type { PluginSource } from '../../shared/plugins/manifest'
import { getSetting, setSetting } from '../store/settings'
import { readPluginArchive } from './archive'
import type { Candidate, GitHubPlugins } from './github'

const interval = 6 * 60 * 60_000
type Target = { source: PluginSource; privateRelease?: boolean; manifest?: PluginReleaseInfo['manifest'] }
type Hooks = {
  ready(): Promise<void>
  installed(): PluginReleaseInfo[]
  current(key: string): PluginReleaseInfo | undefined
  visible(): boolean
  notice(key: string, name: string, version: string | null): void
  changed(): void
}

function cached(db: DatabaseSync, privateChecks: Set<string>): PluginCatalog['releases'] {
  try {
    const value: unknown = JSON.parse(getSetting(db, 'plugins.releases') ?? '{}')
    const releases: PluginCatalog['releases'] = {}
    if (!isRecord(value)) return {}
    if (Array.isArray(value.privateChecks)) for (const key of value.privateChecks) {
      if (isPluginKey(key)) privateChecks.add(key)
    }
    if (isRecord(value.releases)) for (const [key, release] of Object.entries(value.releases)) {
      if (isPluginKey(key) && isRecord(release) && typeof release.version === 'string' && valid(release.version) &&
          typeof release.url === 'string' && release.url.startsWith('https://github.com/')) {
        releases[key] = { version: release.version, url: release.url }
      }
    }
    return releases
  } catch { /* Ignore a corrupt cache. Installation always verifies the selected release again. */ }
  return {}
}

export class PluginUpdates {
  private readonly releases: PluginCatalog['releases']
  private readonly failed = new Set<string>()
  private readonly controller = new AbortController()
  private readonly checking = new Map<string, Promise<void>>()
  private readonly verifiedIds = new Map<string, string | null>()
  private readonly privateChecks = new Set<string>()
  private due = 0
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly db: DatabaseSync, private readonly github: GitHubPlugins, private readonly hooks: Hooks) {
    this.releases = cached(db, this.privateChecks)
  }

  catalog(): PluginCatalog {
    return { releases: { ...this.releases }, failed: [...this.failed], ...(this.privateChecks.size && { privateChecks: [...this.privateChecks] }) }
  }

  resume() {
    if (this.controller.signal.aborted || Date.now() < this.due || !this.hooks.visible()) return
    this.due = Date.now() + interval
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.resume(), interval)
    void this.check(false).catch(error => console.warn('[orbit] Plugin update check failed', error))
  }

  dispose() {
    clearTimeout(this.timer)
    this.controller.abort()
  }

  installationChanged(key: string) {
    const plugin = this.hooks.current(key)
    if (!plugin || !this.releases[key] || !gt(this.releases[key].version, plugin.manifest.version)) {
      this.hooks.notice(key, '', null)
    }
    if (!plugin) {
      this.failed.delete(key)
      this.privateChecks.delete(key)
      delete this.releases[key]
      this.save()
    }
  }

  private save() {
    setSetting(this.db, 'plugins.releases', JSON.stringify({ releases: this.releases, privateChecks: [...this.privateChecks] }))
    this.hooks.changed()
  }

  async check(includeAvailable = true, privateKey?: string): Promise<PluginCatalog> {
    await this.hooks.ready()
    if (this.controller.signal.aborted) return this.catalog()
    const targets = new Map<string, Target>()
    if (includeAvailable && !privateKey) for (const entry of officialPlugins) targets.set(pluginKey(entry.source), entry)
    for (const plugin of this.hooks.installed()) {
      const key = pluginKey(plugin.source)
      if (privateKey && privateKey !== key) continue
      targets.set(key, this.privateChecks.has(key) || privateKey === key ? { ...plugin, privateRelease: true } : plugin)
    }
    const groups = new Map<string, Target[]>()
    for (const target of targets.values()) {
      const { repositoryId, ownerId } = target.source
      const id = repositoryId + ':' + ownerId + ':' + !!target.privateRelease
      const group = groups.get(id) ?? []
      group.push(target)
      groups.set(id, group)
    }
    for (const [id, group] of groups) {
      if (this.controller.signal.aborted || (!includeAvailable && !this.hooks.visible())) break
      const key = id + ':' + group.map(row => row.source.pluginId).sort().join(',')
      const pending = this.checking.get(key) ?? this.refresh(group).finally(() => this.checking.delete(key))
      this.checking.set(key, pending)
      await pending
    }
    return this.catalog()
  }

  private async refresh(group: Target[]) {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(30_000)])
    let latest: Map<string, PluginRelease> | undefined
    const incomplete = new Map<string, string>()
    try {
      latest = await this.discover(group, signal, incomplete)
    } catch {
      // Keep the last good result offline. A failed check cannot retract an update.
    }
    if (this.controller.signal.aborted) return
    let changed = false
    for (const target of group) {
      const key = pluginKey(target.source)
      const active = this.hooks.current(key)
      if (target.manifest && !active) continue
      if (!target.privateRelease && (active?.privateRelease || this.privateChecks.has(key))) continue
      const release = latest?.get(target.source.pluginId)
      const previous = this.releases[key]
      const failedVersion = incomplete.get(target.source.pluginId)
      // A transient download error is not a withdrawal. Preserve a higher verified result until a complete check.
      const downgrade = previous && release && gt(previous.version, release.version)
      const keepPrevious = downgrade && failedVersion && !gt(previous.version, failedVersion)
      if (!latest || (failedVersion && !release) || keepPrevious) {
        if (!this.failed.has(key)) changed = true
        this.failed.add(key)
        continue
      }
      if (this.failed.delete(key)) changed = true
      if (target.privateRelease && active && !active.privateRelease && !this.privateChecks.has(key)) {
        this.privateChecks.add(key)
        changed = true
      }
      if (release?.url === previous?.url && release?.version === previous?.version) continue
      if (release) this.releases[key] = release
      else delete this.releases[key]
      changed = true
      if (active) {
        const newer = release && gt(release.version, active.manifest.version)
        if (newer && downgrade) this.hooks.notice(key, '', null)
        this.hooks.notice(key, active.manifest.name, newer ? release.version : null)
      }
    }
    if (changed) this.save()
  }

  private async discover(group: Target[], signal: AbortSignal, incomplete: Map<string, string>) {
    const { source: { repositoryId, ownerId }, privateRelease } = group[0]
    const plain: Candidate[] = []
    const scoped = await this.github.candidates(repositoryId, ownerId, group.map(row => row.source.pluginId), signal,
      privateRelease, release => plain.push(release))
    const latest = new Map<string, PluginRelease>()

    // Try lower stable versions if a publisher uploaded an incompatible or broken ZIP.
    // Limit fresh downloads per scoped plugin, and separately for the repository's unscoped tags.
    const consider = async (entries: Candidate[], targets: Target[]) => {
      let downloads = 0
      for (const candidate of entries) {
        const possible = targets.filter(({ source, manifest }) => manifest &&
          gt(candidate.version, manifest.version) && gt(candidate.version, latest.get(source.pluginId)?.version ?? '0.0.0'))
        if (!possible.length) break
        if (!this.verifiedIds.has(candidate.digest + ':' + candidate.version) && ++downloads > 3) break
        try {
          const id = await this.verify(candidate, group[0], signal)
          if (id && possible.some(row => row.source.pluginId === id)) {
            latest.set(id, { version: candidate.version, url: candidate.url })
          }
        } catch {
          // A transport or integrity failure for one release must not discard verified siblings.
          for (const { source } of possible) {
            const failed = incomplete.get(source.pluginId)
            if (!failed || gt(candidate.version, failed)) incomplete.set(source.pluginId, candidate.version)
          }
          if (signal.aborted) break
        }
      }
    }
    for (const target of group) {
      const entries = scoped.get(target.source.pluginId)
      if (!entries?.length) continue
      if (target.manifest) await consider(entries, [target])
      else latest.set(target.source.pluginId, { version: entries[0].version, url: entries[0].url })
    }
    await consider(plain.sort((a, b) => rcompare(a.version, b.version)), group)
    return latest
  }

  // Verify proposed updates without running code. A bad archive is local to that release.
  private async verify(candidate: Candidate, target: Target, signal: AbortSignal) {
    const key = candidate.digest + ':' + candidate.version
    if (this.verifiedIds.has(key)) return this.verifiedIds.get(key)
    const release = await this.github.inspect(candidate.url, signal, target.privateRelease ? 'private' : 'public')
    if (release.repositoryId !== target.source.repositoryId || release.ownerId !== target.source.ownerId ||
        release.digest !== candidate.digest) throw new Error('The release changed during discovery')
    const archive = await this.github.download(release, signal)
    // The digest and version identify the bytes. Compare the ID against each tag separately, even on cache hits.
    const id = await readPluginArchive(archive, 'v' + candidate.version).then(result => result.manifest.id, () => null)
    if (this.verifiedIds.size >= 100) this.verifiedIds.clear()
    this.verifiedIds.set(key, id)
    return id
  }
}
