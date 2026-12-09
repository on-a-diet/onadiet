import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectPng } from '../../../scripts/site/png.mjs'
import { stripAlpha } from '../../../scripts/site/opaque.mjs'
import { chromeArgs, TARGETS } from '../../../scripts/site/render-banner.mjs'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sharp = createRequire(path.join(ROOT, 'packages/image/package.json'))('sharp')
const real = readFileSync(path.join(ROOT, 'site/assets/og-banner.png'))

test('inspectPng reads a whole PNG', () => {
  assert.deepEqual(inspectPng(real), {
    ok: true,
    width: 1200,
    height: 630,
    colorType: 2,
    hasAlpha: false,
  })
})

test('inspectPng rejects bad signature, truncation, corruption and trailing bytes', () => {
  assert.equal(inspectPng(Buffer.from('hello world, not a png')).ok, false)
  assert.match(inspectPng(real.subarray(0, real.length - 12)).error, /no IEND/)
  assert.match(inspectPng(real.subarray(0, 100)).error, /truncated/)
  const bad = Buffer.from(real)
  bad[40] ^= 0xff
  assert.match(inspectPng(bad).error, /CRC/)
  assert.match(inspectPng(Buffer.concat([real, Buffer.from([0])])).error, /trailing/)
})

test('stripAlpha turns an RGBA PNG into opaque RGB of the same size', async () => {
  const rgba = await sharp({
    create: { width: 8, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } },
  })
    .png()
    .toBuffer()
  assert.equal(inspectPng(rgba).hasAlpha, true)
  const out = inspectPng(await stripAlpha(rgba))
  assert.deepEqual([out.ok, out.hasAlpha, out.width, out.height], [true, false, 8, 4])
})

test('chromeArgs pins window size, scale and output', () => {
  const args = chromeArgs({ width: 1200, height: 630, out: '/o.png', url: 'file:///b.html' })
  assert.ok(args.includes('--window-size=1200,630'))
  assert.ok(args.includes('--force-device-scale-factor=1'))
  assert.ok(args.includes('--screenshot=/o.png'))
  assert.equal(args.at(-1), 'file:///b.html')
})

test('the committed banners match their render targets', () => {
  for (const t of TARGETS) {
    const r = inspectPng(readFileSync(path.join(ROOT, t.file)))
    assert.deepEqual([r.ok, r.hasAlpha, r.width, r.height], [true, false, t.width, t.height])
  }
})
