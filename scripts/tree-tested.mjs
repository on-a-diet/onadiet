/**
 * Prove that a merge commit may be tagged without waiting for `main`'s own CI run.
 *
 * A squash merge produces a commit whose tree is the pull request head's tree. When the two trees are equal and
 * the three required checks already passed on that head, `main` has nothing new to test, so the tag can go on
 * the merge commit at once (the release's `verify` job re-runs the whole gate before anything is published).
 * This script checks exactly that, and fails closed on anything it cannot prove:
 *   1. the commit came from a merged pull request whose `merge_commit_sha` is this commit;
 *   2. the commit's tree (`git rev-parse <sha>^{tree}`) equals the pull request head commit's tree;
 *   3. each required check has a latest run on that head that concluded `success`.
 *
 * Usage: GITHUB_TOKEN=<token> node scripts/tree-tested.mjs <merge-commit-sha>
 * The repository comes from `GITHUB_REPOSITORY`, default `on-a-diet/onadiet`. Exit 0 prints one line giving the
 * reason; any other exit names what is missing. The token is only sent to api.github.com, never printed.
 */
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const REQUIRED_CHECKS = ['check (22)', 'check (24)', 'integration']
/** Only runs reported by GitHub Actions count: the branch ruleset binds the required checks to that app. */
const CHECKS_APP = 'github-actions'
/** A release is tagged on main, so the pull request must have merged into it. */
const RELEASE_BRANCH = 'main'
const DEFAULT_REPO = 'on-a-diet/onadiet'

/** The tree id of a local commit, read with git. */
export function gitTree(sha) {
  return execFileSync('git', ['rev-parse', '--verify', `${sha}^{tree}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

/** One GitHub API GET returning parsed JSON; a non-2xx status throws. */
async function getJson(fetch, token, repo, path) {
  const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
  })
  if (!res.ok) throw new Error(`GitHub API ${path} answered HTTP ${res.status}`)
  return res.json()
}

/**
 * Decide whether `sha` is a merge of an already-tested tree. Returns `{ ok: true, reason }` or
 * `{ ok: false, reason }`; an API or git failure is a `{ ok: false }` too, never a pass. `fetch` and `tree`
 * (sha to tree id) are injectable so tests run without a network or a repository.
 */
export async function treeTested(
  sha,
  { token, repo = DEFAULT_REPO, fetch = globalThis.fetch, tree = gitTree } = {},
) {
  try {
    if (!/^[0-9a-f]{40}$/.test(sha ?? ''))
      return { ok: false, reason: 'argument is not a full 40-character SHA' }
    if (!token) return { ok: false, reason: 'GITHUB_TOKEN is not set' }
    const get = (path) => getJson(fetch, token, repo, path)

    const pulls = await get(`commits/${sha}/pulls?per_page=100`)
    const pr = (Array.isArray(pulls) ? pulls : []).find(
      (p) => p?.merged_at && p.merge_commit_sha === sha,
    )
    if (!pr) return { ok: false, reason: `no merged pull request has ${sha} as its merge commit` }
    if (pr.base?.ref !== RELEASE_BRANCH) {
      return {
        ok: false,
        reason: `pull request #${pr.number} merged into ${pr.base?.ref ?? 'an unknown branch'}, not ${RELEASE_BRANCH}`,
      }
    }
    const head = pr.head?.sha
    if (!head) return { ok: false, reason: `pull request #${pr.number} reports no head commit` }

    const mergeTree = tree(sha)
    const headCommit = await get(`git/commits/${head}`)
    const headTree = headCommit?.tree?.sha
    if (!headTree) return { ok: false, reason: `head commit ${head} reports no tree` }
    if (mergeTree !== headTree) {
      return {
        ok: false,
        reason: `tree mismatch: ${sha} has tree ${mergeTree}, pull request #${pr.number} head ${head} has ${headTree}`,
      }
    }

    const missing = []
    for (const name of REQUIRED_CHECKS) {
      const body = await get(
        `commits/${head}/check-runs?per_page=100&check_name=${encodeURIComponent(name)}`,
      )
      const runs = (body?.check_runs ?? []).filter(
        (r) => r?.name === name && r?.app?.slug === CHECKS_APP,
      )
      const latest = runs.reduce((a, b) => (a && a.id > b.id ? a : b), undefined)
      if (!latest) missing.push(`${name}: no run on ${head}`)
      else if (latest.conclusion !== 'success') {
        missing.push(`${name}: ${latest.conclusion ?? latest.status ?? 'unknown'}`)
      }
    }
    if (missing.length) {
      return {
        ok: false,
        reason: `required checks not green on #${pr.number} head ${head}: ${missing.join('; ')}`,
      }
    }
    return {
      ok: true,
      reason: `${sha} is the squash of #${pr.number} head ${head} (same tree ${mergeTree}); ${REQUIRED_CHECKS.join(', ')} succeeded there`,
    }
  } catch (err) {
    return { ok: false, reason: `cannot prove it (failing closed): ${err.message}` }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const result = await treeTested(process.argv[2], {
    token: process.env.GITHUB_TOKEN,
    repo: process.env.GITHUB_REPOSITORY || DEFAULT_REPO,
  })
  if (result.ok) console.log(`tree-tested: ok - ${result.reason}`)
  else console.error(`tree-tested: NOT proven - ${result.reason}`)
  process.exit(result.ok ? 0 : 1)
}
