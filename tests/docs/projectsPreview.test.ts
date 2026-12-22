import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CLAUDE_PROJECTS_POLL_MS, CLAUDE_PROJECTS_QUICK_FOR_MS, CLAUDE_PROJECTS_QUICK_MS, CLAUDE_PROJECTS_RETRY_MS } from '../../src/shared/claudeProjects'

const guide = readFileSync(join(__dirname, '../../docs/projects-preview.md'), 'utf8')

it('documents the fixture boundary and offline recovery controls', () => {
  for (const term of ['?claudeProjects=ready', '?claudeProjects=error', '?claudeProjects=partial', '?claudeProjects=limited', '429', 'Retry threads', 'Show earlier messages', 'no account', 'in memory', 'no project operations',
    'Send again', 'Dismiss', 'Resolve', 'Reopen', 'Undo', 'Retry artifacts', 'Open the session', 'Disabling Projects']) {
    expect(guide).toContain(term)
  }
})

it('keeps the documented visible polling intervals aligned with the preview', () => {
  expect(guide).toContain(`every ${CLAUDE_PROJECTS_POLL_MS / 1000} seconds`)
  expect(guide).toContain(`${CLAUDE_PROJECTS_QUICK_MS / 1000} seconds for up to ${CLAUDE_PROJECTS_QUICK_FOR_MS / 1000} seconds`)
  expect(guide).toContain(`after ${CLAUDE_PROJECTS_RETRY_MS / 1000} seconds`)
})
