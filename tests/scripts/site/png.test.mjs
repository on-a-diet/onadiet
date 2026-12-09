import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'
import { inspectPng } from '../../../scripts/site/png.mjs'
import { SIGNATURE, chunk, ihdr, makePng, pixelData } from './png-fixtures.mjs'

// Pure PNG-reader cases; no sharp needed, so this file runs without installed dependencies.

test('refuses a declared size beyond the inflate cap without inflating it', () => {
  // 30000×30000 grey declares 900 MB of pixel data; the IDAT is tiny. The check must refuse on the header.
  const bomb = makePng({
    width: 30000,
    height: 30000,
    colorType: 0,
    idat: deflateSync(Buffer.alloc(1000)),
  })
  const started = process.hrtime.bigint()
  const r = inspectPng(bomb)
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  assert.equal(r.ok, false)
  assert.match(r.error, /more pixel data than the check will inflate/)
  assert.ok(ms < 500, `refusal took ${ms} ms; it should not inflate anything`)
})

test('rejects pixel data one byte longer than the header implies', () => {
  // 4×3 RGB at depth 8: 3 rows × (1 filter byte + 12) = 39 bytes.
  const r = inspectPng(makePng({ idat: deflateSync(Buffer.alloc(40)) }))
  assert.equal(r.ok, false)
  assert.match(r.error, /pixel data is 40 bytes, expected 39/)
  assert.equal(inspectPng(makePng({ idat: deflateSync(Buffer.alloc(39)) })).ok, true)
})

test('accepts an interlaced image whose data inflates, and rejects one whose data does not', () => {
  assert.equal(inspectPng(makePng({ interlace: 1, idat: deflateSync(Buffer.alloc(64)) })).ok, true)
  const bad = inspectPng(makePng({ interlace: 1, idat: Buffer.from('not zlib data') }))
  assert.equal(bad.ok, false)
  assert.match(bad.error, /does not inflate/)
})

test('accepts pixel data split across consecutive IDAT chunks', () => {
  const data = pixelData({ width: 4, height: 3 })
  const half = Math.floor(data.length / 2)
  const png = Buffer.concat([
    SIGNATURE,
    ihdr({ width: 4, height: 3 }),
    chunk('IDAT', data.subarray(0, half)),
    chunk('IDAT', data.subarray(half)),
    chunk('IEND'),
  ])
  assert.deepEqual(inspectPng(png).ok, true)
})

test('rejects a chunk whose length runs past the end of the file', () => {
  const png = makePng({})
  const idatAt = png.indexOf(Buffer.from('IDAT')) - 4
  png.writeUInt32BE(0xffffffff, idatAt)
  const r = inspectPng(png)
  assert.equal(r.ok, false)
  assert.match(r.error, /cut short/)
})
