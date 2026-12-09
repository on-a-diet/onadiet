// The site gate: structural checks on site/ that need no browser. Exits 0 on pass, 1 with one line
// per problem on fail. Anything it cannot read or parse is a problem (fails closed).
//
// Usage: node scripts/site/check-site.mjs
//
// Scope: only the top-level site/*.html files are scanned (no subfolders). 404.html is not a published
// page: it must exist (without it the host serves the home page, status 200, for any unknown path) and
// carry a robots noindex meta tag; the per-page rules skip it. A page `x.html` must be
// canonical at `${ORIGIN}/x` (the host redirects `/x.html` to `/x`); index.html at `${ORIGIN}/`.
//
// Known limits: HTML is scanned with the tag scanner in html.mjs (no DOM; see its header). It checks
// that the banner file is a whole opaque PNG of the declared size, not that it looks right. The
// sitemap is read with a regex for <loc>, <priority> and <lastmod>. _headers is matched by rule
// block (a path line followed by indented header lines), not by Cloudflare's full pattern syntax.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL, URL } from 'node:url'
import { buildLlms, DEFAULT_ROOT } from './build-llms.mjs'
import {
  canonicals,
  jsonLdBlocks,
  markupTypes,
  metaValues,
  NOT_FOUND_PAGE,
  publishedPages,
  titles,
} from './html.mjs'
import { inspectPng } from './png.mjs'

export const ORIGIN = 'https://onadiet.pages.dev'
const MAX_PNG_BYTES = 5 * 1024 * 1024
const REPO_URL = 'https://github.com/on-a-diet/onadiet'
const NPM_URL = 'https://www.npmjs.com/package/onadiet'
const ALLOWED_TYPES = new Set(['WebSite', 'Organization', 'BreadcrumbList', 'VideoObject'])
const OG_KEYS = [
  'og:title',
  'og:description',
  'og:url',
  'og:image',
  'og:image:width',
  'og:image:height',
  'og:image:alt',
  'twitter:card',
  'twitter:image',
  'twitter:image:alt',
]

/** @returns {string[]} one line per problem; empty when the site passes. */
export function checkSite({ repoRoot = DEFAULT_ROOT, siteDir = path.join(repoRoot, 'site') } = {}) {
  const problems = []
  const read = (file, label = path.relative(siteDir, file)) => {
    try {
      return readFileSync(file, 'utf8')
    } catch (e) {
      problems.push(`${label}: cannot read (${e.code ?? e.message})`)
      return null
    }
  }

  let pages
  try {
    pages = publishedPages(readdirSync(siteDir)).sort()
  } catch (e) {
    return [`site: cannot list ${siteDir} (${e.code ?? e.message})`]
  }
  if (pages.length === 0) problems.push('site: no .html pages found')

  const canonicalSet = []
  for (const page of pages) {
    const html = read(path.join(siteDir, page))
    if (html === null) continue
    try {
      const canonical = checkPage(page, html, siteDir, problems)
      if (canonical) canonicalSet.push(canonical)
    } catch (e) {
      problems.push(`${page}: could not be checked (${e.message})`)
    }
  }

  // the not-found page: without it the host answers 200 with the home page for any unknown path
  const notFound = read(path.join(siteDir, NOT_FOUND_PAGE))
  if (notFound !== null) {
    const robots = metaValues(notFound, 'robots')
    const tokens = robots.flatMap((v) => v.toLowerCase().split(/[\s,]+/))
    if (!tokens.includes('noindex')) {
      problems.push(`${NOT_FOUND_PAGE}: no <meta name="robots" content="noindex">`)
    }
  }

  // sitemap
  const sitemap = read(path.join(siteDir, 'sitemap.xml'))
  if (sitemap !== null) {
    const locs = [...sitemap.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map((m) => m[1])
    for (const tag of ['priority', 'lastmod']) {
      if (new RegExp(`<${tag}[\\s>]`).test(sitemap)) problems.push(`sitemap.xml: contains <${tag}>`)
    }
    for (const c of canonicalSet) {
      if (!locs.includes(c)) problems.push(`sitemap.xml: missing page ${c}`)
    }
    for (const l of locs) {
      if (!canonicalSet.includes(l))
        problems.push(`sitemap.xml: lists ${l}, which is not a page canonical`)
    }
    if (new Set(locs).size !== locs.length) problems.push('sitemap.xml: lists a URL more than once')
  }

  // robots
  const robots = read(path.join(siteDir, 'robots.txt'))
  if (
    robots !== null &&
    !new RegExp(`^Sitemap:\\s*${ORIGIN}/sitemap\\.xml\\s*$`, 'm').test(robots)
  ) {
    problems.push(`robots.txt: no "Sitemap: ${ORIGIN}/sitemap.xml" line`)
  }

  // llms.txt is generated: it must equal the generator's output
  const llms = read(path.join(siteDir, 'llms.txt'))
  if (llms !== null) {
    try {
      if (llms !== buildLlms({ repoRoot, siteDir })) {
        problems.push('llms.txt: stale (run `node scripts/site/build-llms.mjs`)')
      }
    } catch (e) {
      problems.push(`llms.txt: could not be rebuilt (${e.message})`)
    }
  }

  // _headers
  const headers = read(path.join(siteDir, '_headers'))
  if (headers !== null && !llmsNoindex(headers)) {
    problems.push('_headers: /llms.txt is not marked "X-Robots-Tag: noindex"')
  }
  return problems
}

function llmsNoindex(text) {
  let inBlock = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inBlock = line.trim() === '/llms.txt'
    else if (inBlock && /^\s+X-Robots-Tag:\s*noindex\s*$/i.test(line)) return true
  }
  return false
}

function checkPage(page, html, siteDir, problems) {
  const p = (msg) => problems.push(`${page}: ${msg}`)
  const exactlyOne = (what, values) => {
    if (values.length !== 1) {
      p(`expected exactly one ${what}, found ${values.length}`)
      return null
    }
    if (values[0].trim() === '') {
      p(`${what} is empty`)
      return null
    }
    return values[0].trim()
  }

  exactlyOne('<title>', titles(html))
  exactlyOne('meta description', metaValues(html, 'description'))
  const canonical = exactlyOne('canonical link', canonicals(html))
  if (canonical) {
    const want = page === 'index.html' ? `${ORIGIN}/` : `${ORIGIN}/${page.replace(/\.html$/, '')}`
    if (canonical !== want) p(`canonical is ${canonical}, expected ${want}`)
  }

  const v = {}
  for (const key of OG_KEYS) v[key] = exactlyOne(`<meta ${key}>`, metaValues(html, key))
  if (v['twitter:card'] !== null && v['twitter:card'] !== 'summary_large_image') {
    p(`twitter:card is "${v['twitter:card']}", expected summary_large_image`)
  }
  if (v['og:url'] && canonical && v['og:url'] !== canonical) {
    p(`og:url is ${v['og:url']}, expected it to equal the canonical ${canonical}`)
  }
  if (v['twitter:image'] && v['og:image'] && v['twitter:image'] !== v['og:image']) {
    p('twitter:image differs from og:image')
  }
  if (v['og:image']) checkImage(page, v, siteDir, problems)

  // Structured data
  const nodes = []
  for (const [i, raw] of jsonLdBlocks(html).entries()) {
    let data
    try {
      data = JSON.parse(raw)
    } catch (e) {
      p(`JSON-LD block ${i + 1} is not valid JSON (${e.message})`)
      continue
    }
    nodes.push(...ldNodes(data))
    for (const type of ldTypes(data)) {
      if (!ALLOWED_TYPES.has(type)) p(`JSON-LD uses disallowed type ${type}`)
    }
  }
  for (const type of markupTypes(html)) {
    if (!ALLOWED_TYPES.has(type)) p(`markup (microdata/RDFa) uses disallowed type ${type}`)
  }
  if (page === 'index.html') checkHomeEntities(nodes, p)
  return canonical
}

/** Every object in a JSON-LD value, top level, in arrays and in @graph (nested objects included). */
function ldNodes(node) {
  if (Array.isArray(node)) return node.flatMap(ldNodes)
  if (node === null || typeof node !== 'object') return []
  return [node, ...Object.values(node).flatMap(ldNodes)]
}

const hasType = (node, type) => [node['@type']].flat().map(String).includes(type)
const nonEmpty = (x) => typeof x === 'string' && x.trim() !== ''

function checkHomeEntities(nodes, p) {
  const site = nodes.find((n) => hasType(n, 'WebSite'))
  if (!site) p('JSON-LD: the home page has no WebSite')
  else {
    if (!nonEmpty(site.name)) p('JSON-LD WebSite has no name')
    if (!nonEmpty(site.alternateName)) p('JSON-LD WebSite has no alternateName')
  }
  // Prefer the Organization that carries sameAs: a nested stub (a publisher, say) may come first.
  const orgs = nodes.filter((n) => hasType(n, 'Organization'))
  const org = orgs.find((n) => n.sameAs !== undefined) ?? orgs[0]
  if (!org) return p('JSON-LD: the home page has no Organization')
  if (!nonEmpty(org.name)) p('JSON-LD Organization has no name')
  if (!nonEmpty(org.logo)) p('JSON-LD Organization has no logo')
  const same = [org.sameAs].flat().filter(Boolean)
  for (const url of [REPO_URL, NPM_URL]) {
    if (!same.includes(url)) p(`JSON-LD Organization sameAs does not include ${url}`)
  }
}

function ldTypes(node) {
  if (Array.isArray(node)) return node.flatMap(ldTypes)
  if (node === null || typeof node !== 'object') return []
  const own = node['@type'] === undefined ? [] : [node['@type']].flat().map(String)
  return [...own, ...Object.values(node).flatMap(ldTypes)]
}

function checkImage(page, v, siteDir, problems) {
  const p = (msg) => problems.push(`${page}: ${msg}`)
  let img
  let pageUrl = null
  try {
    img = new URL(v['og:image'])
  } catch {
    return p(`og:image is not an absolute URL (${v['og:image']})`)
  }
  try {
    pageUrl = v['og:url'] ? new URL(v['og:url']) : null
  } catch {
    p(`og:url is not an absolute URL (${v['og:url']})`)
  }
  if (pageUrl && img.origin !== pageUrl.origin) {
    p(`og:image origin ${img.origin} differs from og:url origin ${pageUrl.origin}`)
  }
  let rel
  try {
    rel = decodeURIComponent(img.pathname).replace(/^\/+/, '')
  } catch {
    return p('og:image path is not decodable')
  }
  const file = path.resolve(siteDir, rel)
  if (rel === '' || path.relative(siteDir, file).startsWith('..')) {
    return p(`og:image path ${img.pathname} is outside site/`)
  }
  let buf
  try {
    if (statSync(file).size > MAX_PNG_BYTES) return p(`og:image file ${rel} is larger than 5 MB`)
    buf = readFileSync(file)
  } catch (e) {
    return p(`og:image file ${rel} cannot be read (${e.code ?? e.message})`)
  }
  const png = inspectPng(buf)
  if (!png.ok) return p(`og:image file ${rel}: ${png.error}`)
  if (png.hasAlpha) p(`og:image file ${rel} has an alpha channel`)
  const w = Number(v['og:image:width'])
  const h = Number(v['og:image:height'])
  if (w !== png.width || h !== png.height) {
    p(
      `og:image declares ${v['og:image:width']}x${v['og:image:height']} but ${rel} is ${png.width}x${png.height}`,
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let problems
  try {
    problems = checkSite()
  } catch (e) {
    problems = [`check-site crashed: ${e.message}`]
  }
  if (problems.length) {
    for (const line of problems) console.error(line)
    process.exit(1)
  }
  console.log('site checks passed')
}
