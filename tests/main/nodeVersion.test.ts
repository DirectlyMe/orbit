// @vitest-environment node
import { satisfies, subset } from 'semver'
import { describe, expect, it } from 'vitest'
import { devDependencies, engines } from '../../package.json'

// Source builds and Node typings stay on Electron's Node major. The build tools can require a newer minor
// within that major. The README and the site show the minimum (tests/docs/siteFacts.test.ts).
describe('the supported Node version', () => {
  it("is the major of the Node inside Orbit's Electron, for engines and the Node typings", () => {
    expect(process.versions.electron, 'run the suite with `node --run test`, on Electron').toBeDefined()
    const major = process.versions.node.split('.')[0]
    expect(subset(engines.node, `${major}.x`)).toBe(true)
    expect(satisfies(process.versions.node, engines.node)).toBe(true)
    expect(devDependencies['@types/node'].match(/\d+/)?.[0], "@types/node's major").toBe(major)
  })
})
