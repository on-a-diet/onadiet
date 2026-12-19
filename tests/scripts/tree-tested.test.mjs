/**
 * Tests for `scripts/tree-tested.mjs`, the proof that a merge commit may be tagged without waiting for main's
 * CI. A fake GitHub API and a fake `git rev-parse` keep them deterministic; nothing touches the network.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { treeTested } from '../../scripts/tree-tested.mjs'

const SHA = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const TREE = 'c'.repeat(40)

/** A fake fetch serving `routes` (path prefix to JSON, or a number for an HTTP error). */
function fakeFetch(routes) {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ url, init })
    const path = url.replace('https://api.github.com/repos/on-a-diet/onadiet/', '')
    const key = Object.keys(routes).find((k) => path.startsWith(k))
    if (key === undefined) return { ok: false, status: 404, json: async () => ({}) }
    const val = routes[key]
    if (typeof val === 'number') return { ok: false, status: val, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => val }
  }
  return { fetch, seen }
}

const pr = {
  number: 7,
  merged_at: '2026-12-01T00:00:00Z',
  merge_commit_sha: SHA,
  head: { sha: HEAD },
  base: { ref: 'main' },
}
const ACTIONS = { slug: 'github-actions' }
const run = (name, conclusion, id = 1, app = ACTIONS) => ({
  check_runs: [{ id, name, conclusion, status: 'completed', app }],
})

function routes(over = {}) {
  return {
    [`commits/${SHA}/pulls`]: [pr],
    [`git/commits/${HEAD}`]: { tree: { sha: TREE } },
    [`commits/${HEAD}/check-runs?per_page=100&check_name=check%20(22)`]: run(
      'check (22)',
      'success',
    ),
    [`commits/${HEAD}/check-runs?per_page=100&check_name=check%20(24)`]: run(
      'check (24)',
      'success',
    ),
    [`commits/${HEAD}/check-runs?per_page=100&check_name=integration`]: run(
      'integration',
      'success',
    ),
    ...over,
  }
}

const base = (api, over = {}) => ({ token: 't0ken', fetch: api.fetch, tree: () => TREE, ...over })

test('passes when the trees match and all three checks succeeded', async () => {
  const api = fakeFetch(routes())
  const r = await treeTested(SHA, base(api))
  assert.equal(r.ok, true)
  assert.match(r.reason, /squash of #7/)
  assert.ok(api.seen.every((c) => c.init.headers.authorization === 'Bearer t0ken'))
})

test('refuses a tree mismatch', async () => {
  const r = await treeTested(SHA, base(fakeFetch(routes()), { tree: () => 'd'.repeat(40) }))
  assert.equal(r.ok, false)
  assert.match(r.reason, /tree mismatch/)
})

test('refuses a failed check and names it', async () => {
  const key = `commits/${HEAD}/check-runs?per_page=100&check_name=integration`
  const r = await treeTested(SHA, base(fakeFetch(routes({ [key]: run('integration', 'failure') }))))
  assert.equal(r.ok, false)
  assert.match(r.reason, /integration: failure/)
})

test('refuses a missing check run', async () => {
  const key = `commits/${HEAD}/check-runs?per_page=100&check_name=check%20(24)`
  const r = await treeTested(SHA, base(fakeFetch(routes({ [key]: { check_runs: [] } }))))
  assert.equal(r.ok, false)
  assert.match(r.reason, /check \(24\): no run/)
})

test('uses the latest run of a check, so a green re-run after a red one passes and the reverse fails', async () => {
  const key = `commits/${HEAD}/check-runs?per_page=100&check_name=integration`
  const runs = (a, b) => ({
    check_runs: [
      { id: 1, name: 'integration', conclusion: a, app: ACTIONS },
      { id: 2, name: 'integration', conclusion: b, app: ACTIONS },
    ],
  })
  assert.equal(
    (await treeTested(SHA, base(fakeFetch(routes({ [key]: runs('failure', 'success') }))))).ok,
    true,
  )
  assert.equal(
    (await treeTested(SHA, base(fakeFetch(routes({ [key]: runs('success', 'failure') }))))).ok,
    false,
  )
})

test('refuses a commit with no merged pull request, or one whose merge commit is another', async () => {
  for (const pulls of [
    [],
    [{ ...pr, merge_commit_sha: 'e'.repeat(40) }],
    [{ ...pr, merged_at: null }],
  ]) {
    const r = await treeTested(SHA, base(fakeFetch(routes({ [`commits/${SHA}/pulls`]: pulls }))))
    assert.equal(r.ok, false)
    assert.match(r.reason, /no merged pull request/)
  }
})

test('fails closed on an API error, a git error, a missing token and a bad SHA', async () => {
  const apiErr = await treeTested(SHA, base(fakeFetch(routes({ [`commits/${SHA}/pulls`]: 500 }))))
  assert.equal(apiErr.ok, false)
  assert.match(apiErr.reason, /HTTP 500/)
  const checkErr = await treeTested(
    SHA,
    base(
      fakeFetch(
        routes({ [`commits/${HEAD}/check-runs?per_page=100&check_name=check%20(22)`]: 503 }),
      ),
    ),
  )
  assert.equal(checkErr.ok, false)
  const gitErr = await treeTested(
    SHA,
    base(fakeFetch(routes()), {
      tree: () => {
        throw new Error('unknown revision')
      },
    }),
  )
  assert.equal(gitErr.ok, false)
  assert.match(gitErr.reason, /unknown revision/)
  assert.equal((await treeTested(SHA, { ...base(fakeFetch(routes())), token: '' })).ok, false)
  assert.equal((await treeTested('main', base(fakeFetch(routes())))).ok, false)
})

test('refuses a pull request that merged into a branch other than main', async () => {
  const api = fakeFetch(
    routes({ [`commits/${SHA}/pulls`]: [{ ...pr, base: { ref: 'release/x' } }] }),
  )
  const res = await treeTested(SHA, base(api))
  assert.equal(res.ok, false)
  assert.match(res.reason, /merged into release\/x, not main/)
})

test('counts only runs reported by GitHub Actions, so a same-named run from another app is ignored', async () => {
  const other = { slug: 'some-other-app' }
  const api = fakeFetch(
    routes({
      [`commits/${HEAD}/check-runs?per_page=100&check_name=integration`]: {
        check_runs: [
          { id: 1, name: 'integration', conclusion: 'failure', status: 'completed', app: ACTIONS },
          { id: 2, name: 'integration', conclusion: 'success', status: 'completed', app: other },
        ],
      },
    }),
  )
  const res = await treeTested(SHA, base(api))
  assert.equal(res.ok, false)
  assert.match(res.reason, /integration: failure/)
  const onlyOther = fakeFetch(
    routes({
      [`commits/${HEAD}/check-runs?per_page=100&check_name=integration`]: run(
        'integration',
        'success',
        3,
        other,
      ),
    }),
  )
  const res2 = await treeTested(SHA, base(onlyOther))
  assert.equal(res2.ok, false)
  assert.match(res2.reason, /integration: no run/)
})
