import { samePluginSource } from './install'
import type { PluginSource } from './manifest'

// Only these exact GitHub identities get an Official label. They receive no additional permissions.
export const officialPlugins = [{
  source: { repositoryId: '1503566776', ownerId: '83720831', pluginId: 'linear-for-orbit' },
  name: 'Linear for Orbit',
  summary: 'Link sessions to issues and start work from the Linear tab.',
  description: 'Pin Linear projects and see which sessions are working or waiting for you under each issue. Link a session from Home or review issue context before starting a new session.',
}]

export const officialPlugin = (source: PluginSource) => officialPlugins.find(entry => samePluginSource(entry.source, source))

export type PluginDetails = { summary: string; description: string; preview?: string }
export type PluginRelease = { version: string; url: string }
export type PluginCatalog = { releases: Record<string, PluginRelease>; failed: string[]; privateChecks?: string[] }
