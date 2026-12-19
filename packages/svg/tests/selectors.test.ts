import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OnadietError } from '@onadiet/core'
import { optimizeSvg } from '../src/optimize'

/** The folder of the `css-what` that svgo itself resolves (not necessarily the one this package could import). */
function cssWhatDirOfSvgo(): string {
  let dir = dirname(realpathSync(createRequire(import.meta.url).resolve('svgo')))
  for (;;) {
    for (const candidate of [join(dir, 'css-what'), join(dir, 'node_modules', 'css-what')]) {
      if (existsSync(join(candidate, 'package.json'))) return candidate
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error('svgo resolves no css-what')
    dir = parent
  }
}

const withStyle = (selector: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><style>${selector}{fill:red}</style>` +
  `<rect class="a" width="10" height="10"/></svg>`

const nested = (depth: number, name = 'not'): string =>
  `:${name}(`.repeat(depth) + '.a' + ')'.repeat(depth)

describe('the css-what that svgo parses selectors with', () => {
  it('is 8.1.0 or later, where parsing a deeply nested selector no longer overflows the stack', async () => {
    const dir = cssWhatDirOfSvgo()
    const version = (
      JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string }
    ).version
    const [major = 0, minor = 0] = version.split('.').map(Number)
    expect(major > 8 || (major === 8 && minor >= 1), `css-what ${version}`).toBe(true)

    const mod = (await import(pathToFileURL(join(dir, 'dist', 'index.js')).href)) as {
      parse: (selector: string) => unknown
    }
    expect(() => mod.parse(nested(50_000))).not.toThrow()
  })
})

describe('optimizeSvg on a <style> block with a deeply nested selector', () => {
  // This guards svgo's behaviour on deep selectors, not the css-what fix (the test above does that): svgo's own CSS
  // parser overflows first, from about 1,000 levels, and skips much deeper selectors. Every depth must give a slimmed
  // SVG or a typed refusal, never a raw RangeError out of the stack.
  it.each([700, 1_000, 5_000])('answers with a result or an OnadietError at depth %i', (depth) => {
    for (const name of ['not', 'is']) {
      let outcome: unknown
      try {
        outcome = optimizeSvg(withStyle(nested(depth, name)), 'balanced')
      } catch (error) {
        outcome = error
      }
      if (outcome instanceof Error) {
        expect(outcome).toBeInstanceOf(OnadietError)
        expect((outcome as OnadietError).code).toBe('UNSUPPORTED_INPUT')
      } else {
        expect(outcome).toMatch(/<svg[\s>]/)
      }
    }
  })
})
