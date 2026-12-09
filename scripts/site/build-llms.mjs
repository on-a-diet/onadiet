// Builds site/llms.txt (the llmstxt.org index for agents) from tracked sources only:
//   - docs/guide/*.md           H1 title + first sentence of the first paragraph
//   - packages/*/package.json   name + description of every non-private package
//   - site/*.html               title + meta description + canonical URL
//   - the `onadiet` CLI package its description (the one-line summary) and repository URL
// The output is deterministic: same sources, same bytes. Nothing is written by hand, so nothing
// can claim more than the sources do.
//
// Usage: node scripts/site/build-llms.mjs          (writes site/llms.txt)
//        node scripts/site/build-llms.mjs --stdout (prints it instead)
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pageInfo } from './html.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(HERE, '../..')
const BLOB = 'https://github.com/on-a-diet/onadiet/blob/main/docs/guide/'
const NPM = 'https://www.npmjs.com/package/'

// Backticks are dropped everywhere (guide summaries, package descriptions, the one-line summary).
const plain = (s) =>
  s
    .replace(/`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

/** Title (first H1) and first sentence of the first prose paragraph of a guide. */
export function guideSummary(markdown) {
  const lines = markdown.split(/\r?\n/)
  const h1 = lines.findIndex((l) => /^#\s+\S/.test(l))
  if (h1 < 0) throw new Error('guide has no H1 title')
  const title = plain(lines[h1].replace(/^#\s+/, ''))
  let para = []
  for (const raw of lines.slice(h1 + 1)) {
    const line = raw.replace(/^>\s?/, '')
    if (/^#{1,6}\s/.test(raw)) {
      if (para.length) break
      continue
    }
    if (line.trim() === '') {
      if (para.length) break
      continue
    }
    if (
      /^(\*\*)?Status:?/i.test(line.trim()) ||
      /^[-*]\s/.test(line.trim()) ||
      line.startsWith('|')
    ) {
      if (para.length) break
      continue
    }
    para.push(line)
  }
  const text = plain(para.join(' '))
  if (!text) throw new Error(`guide "${title}" has no summary paragraph`)
  const m = text.match(/^(.+?[.!?])(?:\s+(?=[A-Z])|$)/)
  return { title, summary: m ? m[1] : text }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function buildLlms({ repoRoot = DEFAULT_ROOT, siteDir = path.join(repoRoot, 'site') } = {}) {
  const sorted = (xs) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  const packages = sorted(readdirSync(path.join(repoRoot, 'packages')))
    .map((d) => ({ dir: d, json: readJson(path.join(repoRoot, 'packages', d, 'package.json')) }))
    .filter((p) => p.json.private !== true)
  const cli = packages.find((p) => p.json.name === 'onadiet')
  if (!cli) throw new Error('the onadiet CLI package was not found')
  const summary = plain(cli.json.description)
  const repoUrl = cli.json.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')

  const guides = sorted(
    readdirSync(path.join(repoRoot, 'docs/guide')).filter((f) => f.endsWith('.md')),
  )
  const pages = sorted(readdirSync(siteDir).filter((f) => f.endsWith('.html')))
    .sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : 0))
    .map((f) => pageInfo(readFileSync(path.join(siteDir, f), 'utf8')))

  const home = pages[0]
  const out = []
  out.push('# onadiet', '', `> ${summary}`, '')
  out.push(`${home.description}`, '')
  out.push('## Docs', '')
  for (const g of guides) {
    const { title, summary: s } = guideSummary(
      readFileSync(path.join(repoRoot, 'docs/guide', g), 'utf8'),
    )
    out.push(`- [${title}](${BLOB}${g}): ${s}`)
  }
  out.push('', '## Packages', '')
  for (const p of packages) {
    out.push(`- [${p.json.name}](${NPM}${p.json.name}): ${plain(p.json.description)}`)
  }
  out.push('', '## Site', '')
  for (const p of pages) out.push(`- [${p.title}](${p.canonical}): ${p.description}`)
  out.push(
    '',
    '## Source',
    '',
    `- [Repository](${repoUrl}): source code of the packages above.`,
    '',
  )
  return out.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = buildLlms()
  if (process.argv.includes('--stdout')) process.stdout.write(text)
  else writeFileSync(path.join(DEFAULT_ROOT, 'site/llms.txt'), text)
}
