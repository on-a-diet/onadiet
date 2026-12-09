// The release audit against this repository's own `pnpm audit --prod --json`, as pnpm 12.25.1 printed it
// (captured, not written by hand). It is a static capture, so the numbers below stay true while the fixture is
// unchanged; re-capture it when pnpm's version changes. It records the state of 2026-12-08: six advisories (sharp
// 0.34.5, svgo 4.0.2 and source-map-js 1.2.1, the last through svgo), all reaching published packages, five of them
// at `high`, which the dependency update fixes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { partition, publishableDirs, workspaceProjects } from '../../scripts/audit-release.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const report = JSON.parse(
  readFileSync(join(HERE, 'fixtures', 'pnpm-12.25.1-audit-prod.json'), 'utf8'),
)
const advisories = Object.values(report.advisories)
const projects = workspaceProjects(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8'))
const published = publishableDirs(ROOT)

test('every advisory in the captured report reaches a published package', () => {
  assert.equal(advisories.length, 6)
  const all = partition(advisories, published, projects, 'low')
  assert.equal(all.informational.length, 0)
  assert.equal(all.blocking.length, advisories.length)
})

test('at the release level, the five high advisories block and the moderate one does not', () => {
  const atHigh = partition(advisories, published, projects, 'high')
  assert.deepEqual(atHigh.blocking.map((a) => `${a.module_name} ${a.severity}`).sort(), [
    'sharp high',
    'sharp high',
    'sharp high',
    'source-map-js high',
    'svgo high',
  ])
})
