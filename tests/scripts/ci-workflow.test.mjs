// The pull-request workflow must keep running the release tests (with the private needles) and the
// release-setup check, so a change that breaks the release setup fails on the pull request, not on the tag.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const ci = parse(readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8'))
const steps = ci.jobs?.check?.steps ?? []
const stepRunning = (cmd) => steps.find((s) => typeof s.run === 'string' && s.run.trim() === cmd)

test('the check job runs test:release with the private needles', () => {
  const step = stepRunning('pnpm run test:release')
  assert.ok(step, 'the check job has no `pnpm run test:release` step')
  assert.equal(step.env?.LEAK_SCAN_EXTRA, '${{ secrets.LEAK_SCAN_EXTRA }}')
})

test('the check job runs the release-setup check against the environment', () => {
  assert.ok(
    stepRunning('node ./scripts/check-release.mjs --environment'),
    'the check job has no `node ./scripts/check-release.mjs --environment` step',
  )
})
