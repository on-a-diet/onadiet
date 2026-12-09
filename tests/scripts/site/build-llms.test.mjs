import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLlms, guideSummary } from '../../../scripts/site/build-llms.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const out = buildLlms({ repoRoot: ROOT })

test('two runs are byte-identical', () => {
  assert.equal(buildLlms({ repoRoot: ROOT }), out)
})

test('follows the llmstxt.org shape', () => {
  const lines = out.split('\n')
  assert.equal(lines[0], '# onadiet')
  assert.match(lines[2], /^> \S/)
  assert.ok(lines.some((l) => l === '## Docs'))
  for (const l of lines.filter((x) => x.startsWith('- ')))
    assert.match(l, /^- \[[^\]]+\]\(https:\/\/[^)]+\): \S/)
})

test('lists every guide', () => {
  for (const f of readdirSync(path.join(ROOT, 'docs/guide')).filter((x) => x.endsWith('.md'))) {
    assert.ok(out.includes(`/docs/guide/${f})`), f)
  }
})

test('lists every published package and no private one', () => {
  for (const d of readdirSync(path.join(ROOT, 'packages'))) {
    const json = JSON.parse(readFileSync(path.join(ROOT, 'packages', d, 'package.json'), 'utf8'))
    const link = `https://www.npmjs.com/package/${json.name})`
    assert.equal(out.includes(link), json.private !== true, json.name)
  }
  assert.ok(!out.includes('testkit'))
})

test('never mentions qpdf', () => {
  assert.ok(!/qpdf/i.test(out))
})

test('guideSummary takes the H1 and the first sentence, skipping status lines and links', () => {
  const r = guideSummary(
    '# Title\n\n> First [link](x.md) **bold** sentence. Second one.\n\n## Next\n',
  )
  assert.deepEqual(r, { title: 'Title', summary: 'First link bold sentence.' })
  assert.throws(() => guideSummary('no heading'))
})

test('site pages are listed at their clean URLs', () => {
  assert.ok(out.includes('(https://onadiet.pages.dev/)'))
  assert.ok(out.includes('(https://onadiet.pages.dev/why)'))
  assert.ok(out.includes('(https://onadiet.pages.dev/docs)'))
  assert.ok(!/\.html\)/.test(out))
})

test('backticks are removed from every summary', () => {
  assert.ok(!out.includes('`'))
  assert.deepEqual(guideSummary('# T\n\nRun `diet` now.\n'), {
    title: 'T',
    summary: 'Run diet now.',
  })
})

test('never lists the 404 page', () => {
  assert.ok(!out.includes('Page not found'))
  assert.ok(!out.includes('404.html'))
})
