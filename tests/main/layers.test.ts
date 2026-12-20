// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROVIDER_NAME } from '../../src/shared/providerNames'
import { PROVIDERS } from '../../src/shared/types'

const ROOT = join(__dirname, '..', '..')
const MAIN = join(ROOT, 'src', 'main')

/** Every TypeScript file under `dir`. */
const sources = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f))

/**
 * The files of src/main allowed to name git as a string, and why. The runner (src/main/git/cli.ts) is the one place
 * Orbit starts git, so every start runs with its config; the others name it as something else.
 */
const NAMES_GIT: Record<string, string> = {
  'src/main/git/cli.ts': 'the runner',
  'src/main/protectedPaths.ts': 'a folder of ~/.config, not a program',
  'src/main/providers/codex/protocol/v2/PluginSource.ts': "a plugin source's type in Codex's generated protocol",
}
/** A string naming git as a program: `git`, or a path ending in /git. */
const GIT_STRING = /(['"`])(?:[^'"`\n]*\/)?git\1/
/** A process start whose program is a variable named for git (gitBin, GIT_PATH). */
const GIT_VARIABLE_START = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\s*\(\s*[\w.]*git\w*\s*,/i
/** Whether `code` names git as a program to start. Comments and import lines only describe or name modules (`../shared/git`). */
const namesGit = (code: string): boolean => {
  const live = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|import\b).*$/gm, '')
  return GIT_STRING.test(live) || GIT_VARIABLE_START.test(live)
}

describe('layers', () => {
  it('only the git runner in main names git as a program, so every git start Orbit makes runs with its config', () => {
    const naming = sources(MAIN).filter((file) => namesGit(readFileSync(file, 'utf8')))
    expect(naming.map((f) => relative(ROOT, f)).sort()).toEqual(Object.keys(NAMES_GIT).sort())
    // The check sees a start by name, by path or through a variable, and passes over an import of a git module.
    for (const code of ["spawn('git', args)", 'execFile("/usr/bin/git", args)', 'const bin = `git`', 'spawn(gitBin, args)']) expect(namesGit(code)).toBe(true)
    expect(namesGit("import type { GitState } from '../../shared/git'")).toBe(false)
  })

  it('only src/main/git/push.ts reaches a remote, so every network call Orbit makes on its own has its checks', () => {
    const NETWORK = /(['"`])(?:push|fetch|pull|ls-remote|clone|remote-update)\1/
    const reaching = sources(MAIN).filter((file) => NETWORK.test(readFileSync(file, 'utf8')))
    expect(reaching.map((f) => relative(ROOT, f))).toEqual(['src/main/git/push.ts'])
  })

  it('main never imports from the renderer: what both need lives in src/shared', () => {
    const offenders = sources(MAIN).filter((file) => /from ['"][^'"]*\/renderer\//.test(readFileSync(file, 'utf8')))
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([])
  })

  it('PROVIDER_NAME, shared by Settings and the dot updates, names every provider', () => {
    expect(Object.keys(PROVIDER_NAME).sort()).toEqual([...PROVIDERS].sort())
    expect(PROVIDER_NAME.codex).toBe('ChatGPT')
  })
})
