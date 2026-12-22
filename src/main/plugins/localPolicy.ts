import { createHash } from 'node:crypto'
import { profilePayload } from './profilePayload'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

// Only reviewed implementations can share a local approval. An unreviewed build
// falls back to exact source binding. Independent signatures always use the full source.
const reviewed = '4e7fb6f2ec1d4db53fd54e4336a0e4a807f6ce164d701b4f9d03a6d6ea6dee51'
export const localPolicy = digest(profilePayload) === reviewed ? 'orbit-connector-access-v1' : profilePayload

// Old seals hashed the entire source together with each plugin's manifest.
// Reconstruct the exact pre-cache bytes before the saved revision helper was
// extracted. Never accept a transformed input without checking its full digest.
const beforeCache = profilePayload
  .replace(/export function savedConnectionRevision[^}]+}\\n\\n/, '')
  .replace('savedConnectionRevision(db, source) !== revision', 'saved(db, source)?.revision !== revision')

export const legacyPolicies = localPolicy === profilePayload ? [] : [
  profilePayload,
  ...(digest(beforeCache) === '4cdd276fe5add4e075423a117a16e70d53dac27e77561598fe6f1d7739a16085' ? [beforeCache] : []),
]
