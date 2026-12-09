// The release audit against this repository's own `pnpm audit --prod --json`, as pnpm 12.25.1 printed it
// (captured, not written by hand). The report holds six advisories (sharp 0.34.5, svgo 4.0.2 and source-map-js
// 1.2.1, the last through svgo), and every one reaches a published package, so the release audit blocks on the five
// at or above `high` until the dependencies are bumped in a separate change. When that change lands, capture a new
// report and replace this fixture and these numbers.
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
