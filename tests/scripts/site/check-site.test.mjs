import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { checkSite } from '../../../scripts/site/check-site.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require = createRequire(path.join(ROOT, 'packages/image/package.json'))

/** Run `mutate(siteCopyDir)` on a fresh copy of site/ and return the problems. */
function mutated(mutate) {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-site-'))
  try {
    cpSync(path.join(ROOT, 'site'), dir, { recursive: true })
    mutate(dir)
    return checkSite({ repoRoot: ROOT, siteDir: dir })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const edit = (file, fn) => (dir) => {
  const p = path.join(dir, file)
  const before = readFileSync(p, 'utf8')
  const after = fn(before)
  assert.notEqual(after, before, `mutation did not change ${file}`)
  writeFileSync(p, after)
}
const expectProblem = (problems, re) =>
  assert.ok(
    problems.some((l) => re.test(l)),
    `expected ${re} in:\n${problems.join('\n')}`,
  )

test('the real site passes', () => {
  assert.deepEqual(checkSite({ repoRoot: ROOT }), [])
})

const OG_IMAGE = /<meta property="og:image" content="[^"]*" \/>\n/

test('a missing tag is rejected', () => {
  expectProblem(
    mutated(edit('why.html', (h) => h.replace(/<meta\s+property="og:image:alt"[^>]*>\s*/, ''))),
    /why\.html: expected exactly one <meta og:image:alt>, found 0/,
  )
})

test('a duplicated tag is rejected', () => {
  expectProblem(
    mutated(edit('docs.html', (h) => h.replace(OG_IMAGE, (m) => m + m))),
    /docs\.html: expected exactly one <meta og:image>, found 2/,
  )
})

test('twitter:card = summary is rejected', () => {
  expectProblem(
    mutated(edit('index.html', (h) => h.replace('summary_large_image', 'summary'))),
    /twitter:card is "summary"/,
  )
})

test('twitter:image differing from og:image is rejected', () => {
  expectProblem(
    mutated(
      edit('index.html', (h) =>
        h.replace(
          /(name="twitter:image" content=")[^"]*/,
          '$1https://onadiet.pages.dev/assets/favicon.png',
        ),
      ),
    ),
    /twitter:image differs from og:image/,
  )
})

test('og:image on another origin is rejected', () => {
  expectProblem(
    mutated(
      edit('why.html', (h) =>
        h.replace(
          /(property="og:image" content=")https:\/\/onadiet\.pages\.dev/,
          '$1https://example.com',
        ),
      ),
    ),
    /og:image origin https:\/\/example\.com differs/,
  )
})

test('og:image path to a missing file is rejected', () => {
  expectProblem(
    mutated(edit('why.html', (h) => h.replaceAll('assets/og-banner.png', 'assets/nope.png'))),
    /og:image file assets\/nope\.png cannot be read/,
  )
})

test('a truncated PNG (no IEND) is rejected', () => {
  const problems = mutated((dir) => {
    const p = path.join(dir, 'assets/og-banner.png')
    const b = readFileSync(p)
    writeFileSync(p, b.subarray(0, b.length - 12))
  })
  expectProblem(problems, /truncated PNG \(no IEND chunk\)/)
})

test('declared size differing from the real size is rejected', () => {
  expectProblem(
    mutated(
      edit('index.html', (h) =>
        h.replace('og:image:width" content="1200"', 'og:image:width" content="1201"'),
      ),
    ),
    /declares 1201x630 but assets\/og-banner\.png is 1200x630/,
  )
})

test('an RGBA PNG is rejected', async () => {
  const sharp = require('sharp')
  const rgba = await sharp({
    create: { width: 1200, height: 630, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } },
  })
    .png()
    .toBuffer()
  expectProblem(
    mutated((dir) => writeFileSync(path.join(dir, 'assets/og-banner.png'), rgba)),
    /has an alpha channel/,
  )
})

test('SoftwareApplication JSON-LD is rejected', () => {
  expectProblem(
    mutated(
      edit('index.html', (h) => h.replace('"@type": "WebSite"', '"@type": "SoftwareApplication"')),
    ),
    /disallowed type SoftwareApplication/,
  )
})

test('invalid JSON-LD is rejected', () => {
  expectProblem(
    mutated(
      edit('index.html', (h) => h.replace('"@context": "https://schema.org",', '"@context": ,')),
    ),
    /not valid JSON/,
  )
})

test('<priority> in the sitemap is rejected', () => {
  expectProblem(
    mutated(edit('sitemap.xml', (x) => x.replace('</loc>', '</loc><priority>1.0</priority>'))),
    /sitemap\.xml: contains <priority>/,
  )
})

test('a page missing from the sitemap is rejected', () => {
  expectProblem(
    mutated(
      edit('sitemap.xml', (x) => x.replace(/\s*<url>\s*<loc>[^<]*why\.html<\/loc>\s*<\/url>/, '')),
    ),
    /sitemap\.xml: missing page https:\/\/onadiet\.pages\.dev\/why\.html/,
  )
})

test('a stale llms.txt is rejected', () => {
  expectProblem(mutated(edit('llms.txt', (t) => t + '\nstale line\n')), /llms\.txt: stale/)
})

test('a missing noindex header is rejected', () => {
  expectProblem(
    mutated(edit('_headers', (t) => t.replace('noindex', 'all'))),
    /_headers: \/llms\.txt is not marked/,
  )
})

test('an unreadable file is rejected', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can read anything')
  const problems = mutated((dir) => chmodSync(path.join(dir, 'docs.html'), 0o000))
  expectProblem(problems, /docs\.html: cannot read/)
})

// Legitimate look-alikes must still pass.
test('attribute order, quote style and self-closing variants still pass', () => {
  const problems = mutated(
    edit('why.html', (h) =>
      h
        .replace(
          /<meta\s+property="og:image:alt"\s+content="([^"]*)"\s*\/>/,
          "<meta content='$1' property='og:image:alt'>",
        )
        .replace(
          /<meta name="twitter:card" content="summary_large_image" \/>/,
          '<meta content=summary_large_image name=twitter:card />',
        )
        .replace(/<link rel="canonical" href="([^"]*)" \/>/, '<link href="$1" rel="canonical">')
        .replace(
          /<meta property="og:title" content="([^"]*)" \/>/,
          '<meta\n  content="$1"\n  property="og:title"\n/>',
        ),
    ),
  )
  assert.deepEqual(problems, [])
})

test('twitter tags written with property= still pass', () => {
  const problems = mutated(
    edit('docs.html', (h) => h.replace('name="twitter:image:alt"', 'property="twitter:image:alt"')),
  )
  assert.deepEqual(problems, [])
})

test('a commented-out duplicate tag is ignored', () => {
  const problems = mutated(
    edit('docs.html', (h) => h.replace(OG_IMAGE, (m) => `${m}<!-- ${m.trim()} -->\n`)),
  )
  assert.deepEqual(problems, [])
})
