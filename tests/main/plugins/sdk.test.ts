// @vitest-environment node
import { expect, expectTypeOf, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Connection, ProjectCall, ProjectMethod, ProjectsApi, SessionLabel, Snapshot, ViewEntry } from '../../../examples/orbit-projects-v0.0.2'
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
  expectTypeOf<Connection['viewCache']>().toEqualTypeOf<Record<string, string> | undefined>()
  expectTypeOf<Extract<ProjectCall, ['cache', unknown]>[1]>().toEqualTypeOf<{ key: string; value: string | null }>()
  expectTypeOf<ProjectsApi['call']>().toBeCallableWith('cache', { key: 'catalog', value: null })
  // Bridge implementations must still be able to return untrusted replies.
  expectTypeOf<{ call(method: string, input?: unknown): Promise<unknown> }>().toMatchTypeOf<ProjectsApi>()
})
