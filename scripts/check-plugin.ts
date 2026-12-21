// Validate the actual ZIP with the installer's parser. Never load the guest or contact GitHub.
import { readFile, stat } from 'node:fs/promises'
import { readPluginArchive } from '../src/main/plugins/archive'
import { MAX_ARCHIVE_BYTES } from '../src/main/plugins/github'
import { ORBIT_PLUGIN_API_VERSION } from '../src/shared/plugins/manifest'

const [archive, tag, ...extra] = process.argv.slice(2)
if (!archive || !tag || extra.length) throw new Error('Usage: node --run plugin:check -- <archive> <release-tag>')
const file = await stat(archive)
if (!file.isFile() || file.size > MAX_ARCHIVE_BYTES) throw new Error('Expected a plugin ZIP of at most 4 MiB')
const { manifest } = await readPluginArchive(await readFile(archive), tag)
console.log(JSON.stringify({
  id: manifest.id, version: manifest.version, hostApi: ORBIT_PLUGIN_API_VERSION,
  grants: manifest.grants ?? [], operations: manifest.connector?.operations.map(op => op.name) ?? [],
}))
