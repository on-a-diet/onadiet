/**
 * Every dependency between this repository's own publishable packages is the exact pin `workspace:*`.
 *
 * The packages release together at one version, and `pnpm pack` writes `workspace:*` as the exact `X.Y.Z`, so a
 * published package never resolves a newer version of another family package than the one it was built and tested with. A range such as
 * `workspace:^` lets it: an install can then hold two copies of the shared core at different versions, with no
 * install warning, a brand check on the core's types refuses the value from the other copy, and `instanceof`
 * fails across copies.
 *
 * A family package is another publishable (non-private) package under `packages/`.
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

/** Every manifest under `<root>/packages/*`. */
export function readManifests(root) {
  const dir = join(root, 'packages')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'package.json')))
    .map((e) => JSON.parse(readFileSync(join(dir, e.name, 'package.json'), 'utf8')))
}

/** One line per dependency of a publishable manifest on a publishable family package that is not exactly `workspace:*`. */
export function badPins(manifests) {
  const family = new Set(manifests.filter((m) => m.private !== true).map((m) => m.name))
  const bad = []
  for (const m of manifests.filter((x) => x.private !== true)) {
    for (const field of FIELDS) {
      for (const [name, range] of Object.entries(m[field] ?? {})) {
        if (family.has(name) && range !== 'workspace:*')
          bad.push(`${m.name} ${field}.${name}: ${range}`)
      }
    }
  }
  return bad
}

describe('workspace pins', () => {
  test('every family dependency in packages/* is exactly workspace:*', () => {
    const manifests = readManifests(ROOT)
    assert.ok(manifests.length > 0, 'no packages found under packages/')
    const bad = badPins(manifests)
    assert.deepEqual(bad, [], `use the exact pin workspace:* between packages:\n${bad.join('\n')}`)
  })

  test('a caret range or a registry range between family packages is reported, the exact pin passes', () => {
    const core = { name: '@scope/core', version: '1.0.0' }
    const exact = { name: '@scope/a', dependencies: { '@scope/core': 'workspace:*' } }
    assert.deepEqual(badPins([core, exact]), [])
    assert.deepEqual(
      badPins([core, { name: '@scope/a', dependencies: { '@scope/core': 'workspace:^' } }]),
      ['@scope/a dependencies.@scope/core: workspace:^'],
    )
    assert.equal(
      badPins([core, { name: '@scope/a', peerDependencies: { '@scope/core': '^1.0.0' } }]).length,
      1,
    )
    assert.equal(
      badPins([core, { name: '@scope/a', devDependencies: { '@scope/core': 'workspace:~' } }])
        .length,
      1,
    )
  })

  test('look-alikes pass: third-party ranges, and anything involving a private package', () => {
    const core = { name: '@scope/core' }
    assert.deepEqual(badPins([core, { name: '@scope/a', dependencies: { zod: '^4.0.0' } }]), [])
    const internal = {
      name: 'internal-tool',
      private: true,
      dependencies: { '@scope/core': 'workspace:^' },
    }
    assert.deepEqual(badPins([core, internal]), [])
    const dependsOnPrivate = { name: '@scope/a', dependencies: { 'internal-tool': 'workspace:^' } }
    assert.deepEqual(badPins([core, internal, dependsOnPrivate]), [])
  })

  test('a planted caret range in a real packages/ folder fails the folder check, and the fix passes it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'workspace-pins-'))
    try {
      const put = (folder, manifest) => {
        mkdirSync(join(dir, 'packages', folder), { recursive: true })
        writeFileSync(join(dir, 'packages', folder, 'package.json'), JSON.stringify(manifest))
      }
      put('core', { name: '@scope/core', version: '1.0.0' })
      put('a', {
        name: '@scope/a',
        version: '1.0.0',
        dependencies: { '@scope/core': 'workspace:^' },
      })
      assert.equal(badPins(readManifests(dir)).length, 1)
      put('a', {
        name: '@scope/a',
        version: '1.0.0',
        dependencies: { '@scope/core': 'workspace:*' },
      })
      assert.deepEqual(badPins(readManifests(dir)), [])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
