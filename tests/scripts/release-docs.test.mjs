/**
 * A detector for release claims that are FALSE about this pipeline.
 *
 * This exists because a hand sweep of one spelling of a claim ends while another spelling is still in the
 * tree. The pattern lives here instead, applied to every release-facing file, and it keeps running.
 *
 * Each entry names what is actually true, because the point is not to ban a phrase — it is to stop the
 * docs from teaching a maintainer the wrong model of how a release starts and what it leaves behind.
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Every file that describes the release to a human or to CI. Each must exist: a listed file that is missing
 * fails the test below instead of being skipped. Add a project's own release docs here (a contributing guide,
 * a roadmap) and they are held to the same rules.
 */
const FILES = [
  'RELEASING.md',
  '.github/workflows/release.yml',
  '.github/workflows/ci.yml',
  '.changeset/README.md',
  'CONTRIBUTING.md',
  'docs/ROADMAP.md',
]

const FORBIDDEN = [
  // ── What the tag flow made false. ─────────────────────────────────────────────────────────────────────
  // The release is a pushed version tag, a curated root CHANGELOG.md and `npm publish <tarball>`. A doc that
  // still describes a bot pull request and `changeset publish` teaches a maintainer steps that do not exist.
  {
    pattern: /Version Packages/,
    why:
      'There is no "Version Packages" pull request. A maintainer runs `pnpm version:packages` on a ' +
      '`chore/release-<version>` branch, merges that pull request, and pushes a `v<version>` tag.',
  },
  {
    pattern:
      /changesets\/action|changeset-release\/main|changeset\s+publish`?\s+(publishes|stops|skips|drops)/i,
    why:
      'Changesets only bumps versions here (`"changelog": false`); the workflow publishes the packed tarballs ' +
      'with `npm publish`, and no action opens a pull request.',
  },
  {
    pattern: /(runs|run|triggered|starts|started)\s+on\s+every\s+push\s+to\s+`?main`?/i,
    why: 'The release workflow starts on a pushed `v*.*.*` tag (or by hand), not on a push to `main`.',
  },
  {
    pattern: /per-package\s+CHANGELOG|each\s+package'?s\s+CHANGELOG|tag\s+`?<name>@<version>`?/i,
    why: 'There is one root CHANGELOG.md and one `v<version>` tag for the family, not one per package.',
  },
  {
    pattern:
      /restrict(s|ed)?\s+(deployments\s+)?to\s+protected\s+branches|deployments\s+(are\s+)?limited\s+to\s+protected|protected\s+branches\s+only/i,
    why:
      'The `release` environment admits the `v*.*.*` tag pattern through a custom deployment policy; ' +
      '"protected branches only" would refuse the tag run.',
  },
  {
    pattern: /provenance\s+shim|scripts\/provenance/i,
    why: 'There is no `pnpm publish` shim: `npm publish <tarball> --provenance` carries the flag itself.',
  },
  // ── Claims that are false for this pipeline regardless of the flow. ───────────────────────────────────
  {
    pattern: /\bnpm@latest\b/,
    why:
      'The release toolchain is pinned to an exact npm, not to `latest`. A doc showing `@latest` invites ' +
      'someone to restore it.',
  },
  {
    pattern: /re-?runs?\s+the\s+complete\s+(CI\s+)?gate/i,
    why:
      "The publish run re-runs only the fast checks. It does not repeat CI's slower jobs or its Node " +
      'matrix, and claiming otherwise tells a reviewer they need not check that `main` is green.',
  },
  {
    pattern:
      /no\s+(unauthenticated\s+)?way\s+to\s+(read|check|verify)\s+whether\s+a\s+(package\s+has\s+a\s+)?[Tt]rusted\s+[Pp]ublisher/,
    why:
      '`npm trust list <package>` reads the bindings for an authenticated maintainer. The claim is only ' +
      'true of an UNAUTHENTICATED caller, which is what stops a CI gate covering it — say that instead.',
  },
  {
    pattern: /NPM_CONFIG_PROVENANCE=?\w*\s+(attaches|adds|enables|turns on)/i,
    why: 'Provenance comes from the `--provenance` flag on the publish command, not from a variable.',
  },
]

/**
 * Flatten a file to one whitespace-normalised string, stripping the markers that only exist because of
 * line wrapping: Markdown blockquote `>` and YAML comment `#`.
 *
 * Line-by-line matching was the detector's own version of the bug it hunts. Both of these claims wrap:
 *
 *     > ... There is NO
 *     > unauthenticated way to read whether a package has a Trusted Publisher bound ...
 *
 * so a per-line regex sees neither half and reports the file clean. Prettier decides where those breaks
 * fall, which means the detector's verdict would depend on the column width — exactly the kind of
 * accidental coverage that makes a gate untrustworthy.
 */
const normalise = (text) =>
  text
    .split('\n')
    .map((l) => l.replace(/^\s*[>#]\s?/, ' '))
    .join(' ')
    .replace(/\s+/g, ' ')

describe('release docs — no claims that are false about this pipeline', () => {
  test('every listed doc exists', () => {
    const missing = FILES.filter((f) => !existsSync(join(ROOT, f)))
    assert.deepEqual(missing, [], `listed in FILES but not found: ${missing.join(', ')}`)
  })

  for (const file of FILES) {
    test(file, () => {
      const raw = readFileSync(join(ROOT, file), 'utf8')
      const flat = normalise(raw)
      const hits = []
      for (const { pattern, why } of FORBIDDEN) {
        const m = pattern.exec(flat)
        if (m) hits.push(`${file}\n    "…${m[0]}…"\n    → ${why}`)
      }
      assert.deepEqual(hits, [], `\n${hits.join('\n\n')}\n`)
    })
  }

  test('the detector sees a claim that WRAPS across lines', () => {
    // Prettier puts the break wherever the column width lands, so a per-line regex sees neither half of a
    // wrapped claim and reports the file clean.
    const wrapped = '  > the release is the Version\n  > Packages pull request'
    assert.ok(
      !FORBIDDEN[0].pattern.test(wrapped),
      'sanity: the raw text really is split across lines',
    )
    assert.ok(
      FORBIDDEN[0].pattern.test(normalise(wrapped)),
      'normalised text must expose the claim',
    )
  })

  test('each old-flow claim is caught, and the true tag-flow sentences pass every rule', () => {
    // A guard that has never fired is not known to work, and one that fires on the TRUE sentence is worse,
    // because it teaches people to route around it.
    const rule = (needle) => FORBIDDEN.find((f) => f.pattern.test(needle))
    for (const claim of [
      'merging the Version Packages pull request publishes',
      'the release workflow runs on every push to main',
      'tag <name>@<version> for each package',
      "each package's CHANGELOG holds its notes",
      'deployments are restricted to protected branches',
      'the changeset-release/main branch',
    ]) {
      assert.ok(rule(claim), `missed: ${claim}`)
    }
    const truth =
      'A maintainer runs `pnpm version:packages` on a release branch, merges it, and pushes a `v0.1.0` tag. ' +
      'The `release` environment admits the `v*.*.*` tag pattern. One root CHANGELOG.md holds the notes, and ' +
      'one `v<version>` tag and one GitHub Release cover the family. `changeset publish` is not used.'
    for (const { pattern } of FORBIDDEN)
      assert.ok(!pattern.test(truth), `false positive: ${pattern}`)
  })
})
