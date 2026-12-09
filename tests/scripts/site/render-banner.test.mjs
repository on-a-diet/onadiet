import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectPng } from '../../../scripts/site/png.mjs'
import { stripAlpha } from '../../../scripts/site/opaque.mjs'
import { assertBanner, chromeArgs, TARGETS } from '../../../scripts/site/render-banner.mjs'
import { crc32, inspectPng as inspect } from '../../../scripts/site/png.mjs'
import { chunk, makePng, pixelData, SIGNATURE } from './png-fixtures.mjs'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
function loadSharp() {
  try {
    return createRequire(path.join(ROOT, 'packages/image/package.json'))('sharp')
  } catch (e) {
    if (e?.code !== 'MODULE_NOT_FOUND') throw e
    throw new Error('sharp not found — run pnpm install', { cause: e })
  }
}
const sharp = loadSharp()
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

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(crc32(Buffer.alloc(0)), 0)
})

test('inspectPng accepts synthetic whole PNGs of each colour type', () => {
  for (const [colorType, depth] of [
    [0, 1],
    [2, 8],
    [3, 4],
    [4, 16],
    [6, 8],
  ]) {
    const r = inspect(makePng({ colorType, depth, width: 5, height: 3 }))
    assert.equal(r.ok, true, `type ${colorType} depth ${depth}: ${r.error}`)
  }
})

test('any tRNS chunk makes an image non-opaque; a palette without tRNS stays opaque', () => {
  const plte = chunk('PLTE', Buffer.from([1, 2, 3]))
  assert.equal(
    inspect(makePng({ colorType: 2, extra: [chunk('tRNS', Buffer.alloc(6))] })).hasAlpha,
    true,
  )
  assert.equal(
    inspect(makePng({ colorType: 3, extra: [plte, chunk('tRNS', Buffer.from([0]))] })).hasAlpha,
    true,
  )
  assert.equal(inspect(makePng({ colorType: 3, extra: [plte] })).hasAlpha, false)
  assert.equal(inspect(makePng({ colorType: 6 })).hasAlpha, true)
})

test('inspectPng requires a decodable image', () => {
  assert.match(inspect(makePng({ idat: null })).error, /no IDAT/)
  assert.match(inspect(makePng({ idat: Buffer.from('not zlib data') })).error, /does not inflate/)
  assert.match(inspect(makePng({ width: 0 })).error, /zero size/)
  assert.match(inspect(makePng({ colorType: 2, depth: 4 })).error, /colour type 2, depth 4/)
  assert.match(inspect(makePng({ colorType: 5, idat: Buffer.alloc(1) })).error, /colour type 5/)
  // pixel data for a different size than the header declares
  const other = pixelData({ width: 2, height: 2 })
  assert.match(inspect(makePng({ width: 9, height: 9, idat: other })).error, /expected/)
  assert.match(
    inspect(makePng({ idat: pixelData({ width: 4, height: 3 }).subarray(0, -4) })).error,
    /does not inflate/,
  )
})

test('inspectPng rejects IHDR not first, IDAT after another chunk, and a bad CRC', () => {
  const plain = makePng({})
  const text = chunk('tEXt', Buffer.from('k\0v'))
  const swapped = Buffer.concat([SIGNATURE, text, plain.subarray(8)])
  assert.match(inspect(swapped).error, /does not start with IHDR/)
  const idat = plain.subarray(plain.indexOf('IDAT') - 4, plain.length - 12)
  const split = Buffer.concat([
    plain.subarray(0, plain.indexOf('IDAT') - 4),
    idat,
    text,
    idat,
    chunk('IEND'),
  ])
  assert.match(inspect(split).error, /not consecutive/)
  const bad = Buffer.from(plain)
  bad[bad.indexOf('IDAT') + 6] ^= 0xff
  assert.match(inspect(bad).error, /bad CRC in IDAT/)
})

test('assertBanner accepts a matching opaque PNG and rejects the rest', async () => {
  const ok = makePng({ width: 12, height: 6 })
  assert.doesNotThrow(() => assertBanner(ok, { width: 12, height: 6 }))
  assert.throws(
    () => assertBanner(ok, { width: 12, height: 7 }, 'x.png'),
    /x\.png: output is 12x6, expected 12x7/,
  )
  assert.throws(
    () => assertBanner(makePng({ colorType: 6 }), { width: 4, height: 3 }),
    /alpha channel/,
  )
  assert.throws(() => assertBanner(ok.subarray(0, 50), { width: 12, height: 6 }), /not a whole PNG/)
  const rgba = await sharp({
    create: { width: 3, height: 3, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } },
  })
    .png()
    .toBuffer()
  assert.throws(() => assertBanner(rgba, { width: 3, height: 3 }), /alpha channel/)
})
