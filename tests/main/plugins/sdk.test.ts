// @vitest-environment node
import { expect, expectTypeOf, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { ProjectMethod, SessionLabel, Snapshot, ViewEntry } from '../../../examples/orbit-projects-v0.0.1'
import { ORBIT_PLUGIN_API_VERSION, type PluginViewEntry, type ProjectMethod as HostMethod } from '../../../src/shared/plugins/manifest'
import type { SessionLabel as HostLabel } from '../../../src/shared/plugins/projects'
import type { projectCards } from '../../../src/main/plugins/cards'

it('keeps the portable Projects declarations aligned with the host', () => {
  const sdk = readFileSync(`examples/orbit-projects-v${ORBIT_PLUGIN_API_VERSION}.d.ts`, 'utf8')
  expect(sdk).toContain(`Orbit plugin API ${ORBIT_PLUGIN_API_VERSION}`)
  expectTypeOf<ProjectMethod>().toEqualTypeOf<HostMethod>()
  expectTypeOf<ViewEntry>().toMatchTypeOf<PluginViewEntry>()
  expectTypeOf<PluginViewEntry>().toMatchTypeOf<ViewEntry>()
  expectTypeOf<SessionLabel>().toMatchTypeOf<HostLabel>()
  expectTypeOf<ReturnType<typeof projectCards>['snapshot']>().toMatchTypeOf<Snapshot>()
})
