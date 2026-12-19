// The pull-request workflow must keep running the release tests (with the private needles) and the
// release-setup check against the GitHub environment, so a change that breaks the release setup fails on the
// pull request, not on the tag. The steps may sit in any job of `ci.yml`. Every job also carries a
// `timeout-minutes`, so a hung step fails within minutes instead of holding a runner for the six-hour default.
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

/** The names of the jobs that set no numeric `timeout-minutes`. */
function jobsWithoutTimeout(workflow) {
  return Object.entries(workflow?.jobs ?? {})
    .filter(([, def]) => typeof def?.['timeout-minutes'] !== 'number')
    .map(([job]) => job)
}

const ci = parse(readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8'))
const steps = stepsOf(ci)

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

test('every CI job is bounded by a timeout', () => {
  assert.ok(Object.keys(ci.jobs ?? {}).length > 0, 'ci.yml has no jobs')
  assert.deepEqual(jobsWithoutTimeout(ci), [])
})

test('the timeout detector sees a job without one, or with a non-number', () => {
  const jobs = { a: { 'timeout-minutes': 5 }, b: {}, c: { 'timeout-minutes': '5' } }
  assert.deepEqual(jobsWithoutTimeout({ jobs }), ['b', 'c'])
})

/** The aggregator's result-check step, or `undefined`. */
function aggregatorStep(workflow) {
  return (workflow?.jobs?.integration?.steps ?? []).find((s) => typeof s.run === 'string')
}

test('`integration` (the required check) aggregates both integration jobs and fails unless they passed', () => {
  const job = ci.jobs?.integration
  assert.ok(job, 'ci.yml has no job named `integration`')
  assert.deepEqual([...(job.needs ?? [])].sort(), ['integration-fast', 'integration-pdf'])
  // Without always() a failed need would skip this job, and a skipped required check does not block a merge.
  assert.equal(job.if, 'always()')
  const step = aggregatorStep(ci)
  assert.ok(step, '`integration` has no run step')
  assert.equal(step.env?.FAST, '${{ needs.integration-fast.result }}')
  assert.equal(step.env?.PDF, '${{ needs.integration-pdf.result }}')
  assert.match(step.run, /\[ "\$FAST" = success \] \|\| .*exit 1/)
  assert.match(step.run, /success \| skipped\) ;;\s+\*\) .*exit 1/)
  assert.doesNotMatch(step.run, /exit 1\s*\|\|/, 'the aggregator must not swallow its own failure')
})

test('no integration job may continue on error, and the PDF corpus keeps its gate', () => {
  for (const name of ['integration', 'integration-fast', 'integration-pdf']) {
    const job = ci.jobs?.[name]
    assert.ok(job, `ci.yml has no job named \`${name}\``)
    assert.notEqual(job['continue-on-error'], true, `${name} continues on error`)
    for (const s of job.steps ?? []) {
      assert.notEqual(s['continue-on-error'], true, `a step of ${name} continues on error`)
    }
  }
  const gated = (ci.jobs?.['integration-pdf']?.steps ?? []).filter((s) => s.run)
  assert.ok(gated.length > 0, 'integration-pdf runs nothing')
  for (const s of gated) {
    assert.equal(
      String(s.if ?? '').trim(),
      "steps.changes.outputs.pdf == 'true' || github.ref == 'refs/heads/main'",
      `integration-pdf step "${s.name ?? s.run}" lost the PDF gate`,
    )
  }
})
