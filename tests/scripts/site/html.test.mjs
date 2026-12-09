import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsonLdBlocks, metaValues, titles } from '../../../scripts/site/html.mjs'

const names = (html) => metaValues(html, 'n')

test('a tag inside a comment is ignored, one after it is read', () => {
  assert.deepEqual(names('<!-- <meta name="n" content="a"> --><meta name="n" content="b">'), ['b'])
})

test('a comment may also end with --!>', () => {
  assert.deepEqual(names('<!-- <meta name="n" content="a"> --!><meta name="n" content="b">'), ['b'])
})

test('<!--> and <!---> are empty comments that end at once', () => {
  assert.deepEqual(names('<!--><meta name="n" content="a">'), ['a'])
  assert.deepEqual(names('<!---><meta name="n" content="a">'), ['a'])
})

test('an unterminated comment hides the rest of the document', () => {
  assert.deepEqual(names('<meta name="n" content="a"><!-- <meta name="n" content="b">'), ['a'])
})

test('text either side of a removed comment is not read as a new comment', () => {
  // The meta is outside the only comment. Cutting the comment leaves "<!" and "--" side by side; the
  // scanner never rescans its own output, so that pair does not hide the meta.
  assert.deepEqual(names('<!<!-- x -->-- <meta name="n" content="a"> -->'), ['a'])
})

test('a tag inside a script is ignored, whatever form the end tag takes', () => {
  for (const close of [
    '</script>',
    '</script >',
    '</SCRIPT>',
    '</script foo="bar">',
    '</script\n>',
  ]) {
    const html = `<script>var s = '<meta name="n" content="a">'${close}<meta name="n" content="b">`
    assert.deepEqual(names(html), ['b'], close)
  }
})

test('"</scripts" does not end a script', () => {
  const html = `<script>var s = '</scripts><meta name="n" content="a">'</script><meta name="n" content="b">`
  assert.deepEqual(names(html), ['b'])
})

test('an element whose name only starts with "script" is not a script', () => {
  assert.deepEqual(names('<scripted><meta name="n" content="a">'), ['a'])
})

test('an unterminated script hides the rest of the document', () => {
  assert.deepEqual(
    names('<meta name="n" content="a"><script>var s = 1; <meta name="n" content="b">'),
    ['a'],
  )
})

test('titles skip comments and scripts', () => {
  assert.deepEqual(
    titles('<!-- <title>old</title> --><script>"<title>x</title>"</script><title>New</title>'),
    ['New'],
  )
})

test('a JSON-LD block inside a --!> comment is ignored; a live one is read', () => {
  const live = '<script type="application/ld+json">{"@type":"WebSite"}</script>'
  const dead = '<!-- <script type="application/ld+json">{"@type":"Thing"}</script> --!>'
  assert.deepEqual(jsonLdBlocks(dead + live), ['{"@type":"WebSite"}'])
})
