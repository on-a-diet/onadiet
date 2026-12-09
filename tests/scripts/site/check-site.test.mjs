import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { chunk, makePng, pixelData, SIGNATURE } from './png-fixtures.mjs'
import { checkSite } from '../../../scripts/site/check-site.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require = createRequire(path.join(ROOT, 'packages/image/package.json'))
function loadSharp() {
  try {
    return require('sharp')
  } catch (e) {
    if (e?.code !== 'MODULE_NOT_FOUND') throw e
    throw new Error('sharp not found — run pnpm install', { cause: e })
  }
}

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
  const sharp = loadSharp()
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
    mutated(edit('sitemap.xml', (x) => x.replace(/\s*<url>\s*<loc>[^<]*why<\/loc>\s*<\/url>/, ''))),
    /sitemap\.xml: missing page https:\/\/onadiet\.pages\.dev\/why$/,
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
    edit('why.html', (h) => {
      const sub = (text, re, to) => {
        const next = text.replace(re, to)
        assert.notEqual(next, text, `variation did not apply: ${re}`)
        return next
      }
      let out = h
      out = sub(
        out,
        /<meta\s+property="og:image:alt"\s+content="([^"]*)"\s*\/>/,
        "<meta content='$1' property='og:image:alt'>",
      )
      out = sub(
        out,
        /<meta name="twitter:card" content="summary_large_image" \/>/,
        '<meta content=summary_large_image name=twitter:card />',
      )
      out = sub(out, /<link rel="canonical" href="([^"]*)" \/>/, '<link href="$1" rel="canonical">')
      out = sub(
        out,
        /<meta property="og:title" content="([^"]*)" \/>/,
        '<meta\n  content="$1"\n  property="og:title"\n/>',
      )
      return out
    }),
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

// Clean URLs: the host serves /why and redirects /why.html, so the canonical is the clean form.
test('a canonical with .html is rejected', () => {
  expectProblem(
    mutated(
      edit('why.html', (h) =>
        h.replace(
          'rel="canonical" href="https://onadiet.pages.dev/why"',
          'rel="canonical" href="https://onadiet.pages.dev/why.html"',
        ),
      ),
    ),
    /why\.html: canonical is https:\/\/onadiet\.pages\.dev\/why\.html, expected https:\/\/onadiet\.pages\.dev\/why$/,
  )
})

test('og:url differing from the canonical is rejected', () => {
  expectProblem(
    mutated(
      edit('why.html', (h) =>
        h.replace(
          'property="og:url" content="https://onadiet.pages.dev/why"',
          'property="og:url" content="https://onadiet.pages.dev/docs"',
        ),
      ),
    ),
    /why\.html: og:url is https:\/\/onadiet\.pages\.dev\/docs, expected it to equal the canonical/,
  )
})

test('og:* written with name= is not read as Open Graph', () => {
  expectProblem(
    mutated(edit('why.html', (h) => h.replace('property="og:image"', 'name="og:image"'))),
    /why\.html: expected exactly one <meta og:image>, found 0/,
  )
})

// Structured data.
const swapType = (to) => edit('why.html', (h) => h.replace('</head>', `${to}</head>`))

test('microdata SoftwareApplication is rejected', () => {
  expectProblem(
    mutated(swapType('<div itemscope itemtype="https://schema.org/SoftwareApplication"></div>')),
    /why\.html: markup \(microdata\/RDFa\) uses disallowed type SoftwareApplication/,
  )
})

test('RDFa SoftwareApplication is rejected', () => {
  expectProblem(
    mutated(swapType('<div typeof="schema:SoftwareApplication"></div>')),
    /why\.html: markup \(microdata\/RDFa\) uses disallowed type SoftwareApplication/,
  )
})

test('allowed microdata types pass', () => {
  assert.deepEqual(
    mutated(swapType('<div itemscope itemtype="https://schema.org/BreadcrumbList"></div>')),
    [],
  )
})

const LD = /<script type="application\/ld\+json">[\s\S]*?<\/script>/

test('index.html without JSON-LD is rejected', () => {
  const problems = mutated(edit('index.html', (h) => h.replace(LD, '')))
  expectProblem(problems, /index\.html: JSON-LD: the home page has no WebSite/)
  expectProblem(problems, /index\.html: JSON-LD: the home page has no Organization/)
})

test('an Organization without sameAs is rejected', () => {
  expectProblem(
    mutated(edit('index.html', (h) => h.replace(/"sameAs": \[[^\]]*\]/, '"sameAs": []'))),
    /JSON-LD Organization sameAs does not include https:\/\/github\.com\/on-a-diet\/onadiet/,
  )
})

test('a nested Organization stub before the real one is not mistaken for it', () => {
  // A video's publisher is often a bare Organization; the check must judge the one that carries sameAs.
  const stub =
    '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "VideoObject", ' +
    '"name": "demo", "publisher": {"@type": "Organization", "name": "onadiet"}}</script>\n    '
  const problems = mutated(
    edit('index.html', (h) =>
      h.replace(
        '<script type="application/ld+json">',
        stub + '<script type="application/ld+json">',
      ),
    ),
  )
  assert.deepEqual(problems, [])
})

test('a WebSite without alternateName is rejected', () => {
  expectProblem(
    mutated(edit('index.html', (h) => h.replace(/"alternateName": "[^"]*",/, ''))),
    /JSON-LD WebSite has no alternateName/,
  )
})

test('a commented-out JSON-LD block is ignored', () => {
  const problems = mutated(
    edit('why.html', (h) =>
      h.replace(
        '</head>',
        '<!-- <script type="application/ld+json">{"@type": "SoftwareApplication"}</script> --></head>',
      ),
    ),
  )
  assert.deepEqual(problems, [])
})

// Whole-PNG rules, through the gate.
const withBanner = (buf) =>
  mutated((dir) => writeFileSync(path.join(dir, 'assets/og-banner.png'), buf))
const SIZE = { width: 1200, height: 630 }

test('a PNG with no IDAT is rejected', () => {
  expectProblem(withBanner(makePng({ ...SIZE, idat: null })), /no IDAT before IEND/)
})

test('a PNG with a corrupt IDAT is rejected', () => {
  expectProblem(withBanner(makePng({ ...SIZE, idat: Buffer.from('garbage') })), /does not inflate/)
})

test('a PNG with a bad CRC is rejected', () => {
  const b = makePng(SIZE)
  b[b.indexOf('IDAT') + 5] ^= 0xff
  expectProblem(withBanner(b), /bad CRC in IDAT/)
})

test('a PNG with trailing bytes after IEND is rejected', () => {
  expectProblem(withBanner(makePng({ ...SIZE, tail: Buffer.from([0]) })), /trailing bytes/)
})

test('a PNG whose IHDR is not first is rejected', () => {
  const whole = makePng(SIZE)
  const swapped = Buffer.concat([SIGNATURE, chunk('tEXt', Buffer.from('a\0b')), whole.subarray(8)])
  expectProblem(withBanner(swapped), /does not start with IHDR/)
})

test('an RGB PNG with tRNS is rejected as having alpha', () => {
  expectProblem(
    withBanner(makePng({ ...SIZE, extra: [chunk('tRNS', Buffer.alloc(6))] })),
    /has an alpha channel/,
  )
})

test('a palette PNG with tRNS is rejected as having alpha', () => {
  const plte = chunk('PLTE', Buffer.from([1, 2, 3]))
  expectProblem(
    withBanner(makePng({ ...SIZE, colorType: 3, extra: [plte, chunk('tRNS', Buffer.from([0]))] })),
    /has an alpha channel/,
  )
})

test('a palette PNG without tRNS passes the alpha rule', () => {
  const plte = chunk('PLTE', Buffer.from([1, 2, 3]))
  const problems = withBanner(makePng({ ...SIZE, colorType: 3, extra: [plte] }))
  assert.ok(!problems.some((l) => /alpha/.test(l)), problems.join('\n'))
})

test('pixel data of the wrong size is rejected', () => {
  expectProblem(
    withBanner(makePng({ ...SIZE, idat: pixelData({ width: 10, height: 10 }) })),
    /expected \d+/,
  )
})

test('a missing 404.html is reported: without it the host answers 200 for any unknown path', () => {
  expectProblem(
    mutated((dir) => rmSync(path.join(dir, '404.html'))),
    /^404\.html: cannot read/,
  )
})

test('a 404.html without robots noindex is rejected', () => {
  expectProblem(
    mutated(edit('404.html', (h) => h.replace('<meta name="robots" content="noindex" />', ''))),
    /^404\.html: no <meta name="robots" content="noindex">/,
  )
})

test('the noindex rule matches whole tokens, in any case and order', () => {
  const swap = (content) =>
    mutated(
      edit('404.html', (h) =>
        h.replace(
          '<meta name="robots" content="noindex" />',
          `<meta content="${content}" name="robots" />`,
        ),
      ),
    )
  assert.deepEqual(swap('nofollow, NOINDEX'), [])
  expectProblem(swap('noindex-ish'), /^404\.html: no <meta name="robots" content="noindex">/)
})

test('404.html is not held to the published-page rules (no canonical, preview tags or sitemap entry)', () => {
  const problems = checkSite({ repoRoot: ROOT })
  assert.ok(!problems.some((l) => l.includes('404')), problems.join('\n'))
})
