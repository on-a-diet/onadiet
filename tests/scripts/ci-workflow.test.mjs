// The pull-request workflow must keep running the release tests (with the private needles) and the
// release-setup check against the GitHub environment, so a change that breaks the release setup fails on the
// pull request, not on the tag. The steps may sit in any job of `ci.yml`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** The steps of every job in a parsed workflow, each with the name of its job. */
function stepsOf(workflow) {
  return Object.entries(workflow?.jobs ?? {}).flatMap(([job, def]) =>
    (def?.steps ?? []).map((step) => ({ job, ...step })),
  )
}

/** The step whose `run` is exactly `cmd`, or `undefined`. */
function stepRunning(steps, cmd) {
  return steps.find((s) => typeof s.run === 'string' && s.run.trim() === cmd)
}

const steps = stepsOf(parse(readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')))

test('a CI job runs test:release with the private needles', () => {
  const step = stepRunning(steps, 'pnpm run test:release')
  assert.ok(step, 'no job of ci.yml has a `pnpm run test:release` step')
  assert.equal(step.env?.LEAK_SCAN_EXTRA, '${{ secrets.LEAK_SCAN_EXTRA }}')
})

test('a CI job runs the release-setup check against the environment', () => {
  assert.ok(
    stepRunning(steps, 'node ./scripts/check-release.mjs --environment'),
    'no job of ci.yml has a `node ./scripts/check-release.mjs --environment` step',
  )
})

test('the detector sees a missing step, a missing env, and a step in any job', () => {
  const wf = (jobs) => stepsOf({ jobs })
  const run = 'pnpm run test:release'
  assert.equal(stepRunning(wf({ a: { steps: [{ run: 'pnpm test' }] } }), run), undefined)
  const bare = stepRunning(wf({ a: { steps: [{ run }] } }), run)
  assert.notEqual(bare.env?.LEAK_SCAN_EXTRA, '${{ secrets.LEAK_SCAN_EXTRA }}')
  const other = stepRunning(
    wf({ a: { steps: [] }, b: { steps: [{ run: ` ${run} `, env: { LEAK_SCAN_EXTRA: 'x' } }] } }),
    run,
  )
  assert.equal(other.job, 'b')
})
