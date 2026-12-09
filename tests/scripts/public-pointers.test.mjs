/**
 * No tracked file may carry a pointer the public cannot follow, or a private name. The tarball scan
 * (scripts/verify-tarballs.mjs) guards what ships to npm; this guards everything else a reader of this public
 * repository sees — docs, workflows, comments, tests — with the same needles, private ones included, so the
 * two checks cannot drift apart.
 *
 * Private needles come from `.leak-needles` or `LEAK_SCAN_EXTRA` (a repository secret in CI). Without them
 * only the public needles run, and the test says so; the release job is the one that refuses to run without.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NEEDLES, loadExtraNeedles } from '../../scripts/verify-tarballs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// Files that must contain matches, because they define or prove the PUBLIC needles. They are exempt from those
// only: the private needles still scan them, so a private name pasted into one is caught.
const DEFINE_THE_NEEDLES = new Set([
  'scripts/verify-tarballs.mjs',
  'tests/scripts/release-gates.test.mjs',
  'tests/scripts/fixtures/known-pointers.json', // quotes the known lines verbatim, so it matches them too
])
// Generated, and every name in it is a public package; its integrity hashes are random base64.
const GENERATED = new Set(['pnpm-lock.yaml'])
// Known lines still to fix, matched exactly, with the reason in the file. Every entry must still exist, so a
// fixed line cannot leave a stale exception behind.
const KNOWN_FILE = 'tests/scripts/fixtures/known-pointers.json'
const KNOWN = existsSync(join(ROOT, KNOWN_FILE))
  ? JSON.parse(readFileSync(join(ROOT, KNOWN_FILE), 'utf8')).lines
  : []

/**
 * Reads each path as text, skipping generated files, binaries and paths that are tracked but already deleted:
 * a version bump deletes the changesets it consumes, and the gate runs before the commit that records it.
 */
function readTracked(paths, root) {
  return paths
    .filter((f) => f && !GENERATED.has(f) && existsSync(join(root, f)))
    .map((f) => ({ f, text: readFileSync(join(root, f), 'utf8') }))
    .filter(({ text }) => !text.includes('\u0000'))
}

function trackedTextFiles() {
  return readTracked(
    execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0'),
    ROOT,
  )
}

/** The needles that apply to a file: all of them, except that the needle-defining files skip the public ones. */
function needlesFor(file, extra) {
  return DEFINE_THE_NEEDLES.has(file) ? extra : [...NEEDLES, ...extra]
}

test('no tracked file points somewhere the public cannot follow, or names something private', (t) => {
  const extra = loadExtraNeedles()
  if (extra.length === 0) t.diagnostic('no private needles supplied — private names unchecked')
  const known = new Set(KNOWN.map((k) => `${k.file}:${k.text}`))
  const seen = new Set()
  const hits = []
  for (const { f, text } of trackedTextFiles()) {
    text.split('\n').forEach((line, i) => {
      const names = needlesFor(f, extra)
        .filter(({ re }) => re.test(line))
        .map(({ name }) => name)
      if (names.length === 0) return
      const key = `${f}:${line.trim()}`
      if (known.has(key)) return void seen.add(key)
      hits.push(`${f}:${i + 1} — ${names.join(', ')}`)
    })
  }
  assert.deepEqual(
    hits,
    [],
    `rewrite the sentence; do not just delete the token:\n${hits.join('\n')}`,
  )
  const stale = [...known].filter((k) => !seen.has(k))
  assert.deepEqual(stale, [], `remove these from ${KNOWN_FILE} — the line is gone or fixed`)
})

test('the needle-defining files skip the public needles but not the private ones', () => {
  const publicLine = 'see ' + 'ADR' + ' 12' // an unresolvable citation, built in parts so this file carries none
  const priv = [{ name: 'private needle', re: /zzz-private-name/i }]
  for (const file of DEFINE_THE_NEEDLES) {
    const hit = (line) => needlesFor(file, priv).filter(({ re }) => re.test(line))
    assert.equal(
      hit('a line with ZZZ-Private-Name in it').length,
      1,
      `${file}: private name missed`,
    )
    assert.equal(hit(publicLine).length, 0, `${file}: public needle should be exempt`)
  }
  // A look-alike: any other file is scanned with the public needles too.
  assert.ok(needlesFor('README.md', priv).some(({ re }) => re.test(publicLine)))
})

test('a tracked file deleted before its commit is skipped, not an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-pointers-'))
  try {
    writeFileSync(join(dir, 'kept.md'), 'kept')
    assert.deepEqual(
      readTracked(['kept.md', '.changeset/consumed.md'], dir).map(({ f }) => f),
      ['kept.md'],
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
