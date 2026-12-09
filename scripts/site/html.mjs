// Small, honest HTML helpers shared by build-llms.mjs and check-site.mjs.
//
// Known limits: this is a tag scanner, not an HTML parser. It handles attribute order, single or
// double or missing quotes, self-closing or not, and `>` inside quoted values. It does not handle
// tags assembled by scripts, CDATA, or markup the site does not use. Comments and <script> elements
// are cut out in one left-to-right pass before tags are scanned, so a commented-out tag is ignored.

/** The not-found page the host serves for unknown paths: not a published page (no canonical, no sitemap). */
export const NOT_FOUND_PAGE = '404.html'

/** The published pages among a list of site/ file names: every top-level .html except the 404 page. */
export function publishedPages(files) {
  return files.filter((f) => f.endsWith('.html') && f !== NOT_FOUND_PAGE)
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeEntities(s) {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec))
    if (hex) return String.fromCodePoint(parseInt(hex, 16))
    return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : m
  })
}

/** JSON-LD script bodies, in document order (raw text, not parsed). Commented-out blocks are ignored. */
export function jsonLdBlocks(html) {
  const out = []
  html = withoutNonMarkup(html, { scripts: false })
  const re =
    /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi
  for (const m of html.matchAll(re)) out.push(m[1])
  return out
}

function stripNonMarkup(html) {
  return withoutNonMarkup(html, { scripts: true })
}

/**
 * The document with every HTML comment, and every <script> element when `scripts` is set, cut out.
 *
 * One left-to-right pass over the original text: it copies what lies outside those ranges and never
 * rescans its own output, so text on either side of a cut can never be read as markup it was not.
 * A comment ends at the first `-->` or `--!>` (`<!-->` and `<!--->` are empty comments); a script
 * ends at the first `</script` followed by whitespace, `/` or `>`, through the next `>`. An
 * unterminated comment or script runs to the end of the document, as it does in a browser.
 *
 *   in:  a<!-- x -->b<script>"<p>"</SCRIPT >c
 *   out: abc
 */
function withoutNonMarkup(html, { scripts }) {
  const lower = html.toLowerCase()
  let out = ''
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) return out + html.slice(i)
    out += html.slice(i, lt)
    let end = -1
    if (html.startsWith('<!--', lt)) end = commentEnd(html, lt)
    else if (scripts && isTagStart(lower, lt, 'script')) end = scriptEnd(html, lower, lt)
    if (end === -1) {
      out += '<'
      i = lt + 1
    } else {
      i = end
    }
  }
  return out
}

/** Index just past the comment that opens at `at` (`<!--`). */
function commentEnd(html, at) {
  const body = at + 4
  if (html.startsWith('>', body)) return body + 1
  if (html.startsWith('->', body)) return body + 2
  const ends = [html.indexOf('-->', body), html.indexOf('--!>', body)].filter((e) => e !== -1)
  if (ends.length === 0) return html.length
  const first = Math.min(...ends)
  return first + (html.startsWith('-->', first) ? 3 : 4)
}

/** Whether `<name` (or `</name`) starts a tag at `at`: the name is followed by whitespace, `/`, `>` or the end. */
function isTagStart(lower, at, name) {
  if (!lower.startsWith(name, at + 1)) return false
  const next = lower[at + 1 + name.length]
  return next === undefined || next === '/' || next === '>' || /\s/.test(next)
}

/** Index just past the script element that opens at `at`. */
function scriptEnd(html, lower, at) {
  let from = at + 1
  for (;;) {
    const close = lower.indexOf('</script', from)
    if (close === -1) return html.length
    if (isTagStart(lower, close + 1, 'script')) {
      const gt = html.indexOf('>', close)
      return gt === -1 ? html.length : gt + 1
    }
    from = close + 1
  }
}

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

/** Every `<name ...>` tag as a lowercase-keyed attribute map. `name` is a regex source. */
export function tags(html, name) {
  const re = new RegExp(`<${name}\\b((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'gi')
  const out = []
  for (const m of stripNonMarkup(html).matchAll(re)) {
    const attrs = {}
    for (const a of m[1].matchAll(ATTR)) {
      const key = a[1].toLowerCase()
      if (!Object.hasOwn(attrs, key)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
    }
    out.push(attrs)
  }
  return out
}

/**
 * Values of every <meta> for `key`. Open Graph keys (`og:*`) are read from `property=` only, which is
 * the Open Graph form; any other key (description, twitter:*) from `property=` or `name=`.
 */
export function metaValues(html, key) {
  const og = key.startsWith('og:')
  return tags(html, 'meta')
    .filter((a) => a.property === key || (!og && a.name === key))
    .map((a) => a.content ?? '')
}

/**
 * Schema.org type names declared in markup by microdata (`itemtype="https://schema.org/X"`) or RDFa
 * (`typeof="X"` or `typeof="schema:X"`), in document order.
 */
export function markupTypes(html) {
  const out = []
  for (const a of tags(html, '[a-z][a-z0-9-]*')) {
    for (const attr of ['itemtype', 'typeof']) {
      for (const token of (a[attr] ?? '').split(/\s+/).filter(Boolean)) {
        out.push(token.split(/[/#:]/).filter(Boolean).at(-1))
      }
    }
  }
  return out
}

export function titles(html) {
  const out = []
  for (const m of stripNonMarkup(html).matchAll(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi)) {
    out.push(decodeEntities(m[1]).replace(/\s+/g, ' ').trim())
  }
  return out
}

export function canonicals(html) {
  return tags(html, 'link')
    .filter((a) => (a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'))
    .map((a) => a.href ?? '')
}

/** A page's title, description and canonical URL (first of each; the gate enforces uniqueness). */
export function pageInfo(html) {
  return {
    title: titles(html)[0] ?? '',
    description: (metaValues(html, 'description')[0] ?? '').replace(/\s+/g, ' ').trim(),
    canonical: canonicals(html)[0] ?? '',
  }
}
