// Minimal PNG reader: enough to prove a file is whole (structure, CRCs, decodable pixel data) and to
// read its header. It does not decode pixels; it only checks the compressed data inflates to the
// size the header implies.
import { Buffer } from 'node:buffer'
import { inflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ALPHA_COLOR_TYPES = new Set([4, 6]) // grey+alpha, RGBA
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
// The most decompressed pixel data the check will hold in memory. A 1200×630 RGB banner is about 2.3 MB, so
// this only refuses absurd declared sizes, the kind a decompression bomb uses.
const MAX_INFLATED_BYTES = 256 * 1024 * 1024

// CRC-32 (IEEE) with a lookup table; zlib.crc32 needs Node 22.2 and the repo supports 22.0.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

/** CRC-32 of a buffer, as an unsigned 32-bit integer. */
export function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Inspect a PNG buffer. Returns `{ ok: true, width, height, colorType, hasAlpha }` or
 * `{ ok: false, error }`. Whole means: signature, IHDR first with a valid size, bit depth and colour
 * type, every chunk length and CRC valid, one or more consecutive IDAT chunks before IEND, IEND the
 * final chunk with nothing after it, and the IDAT data inflating to exactly the size the header
 * implies (for interlaced images: just inflating). `hasAlpha` is true for alpha colour types and for
 * any image carrying a tRNS chunk (transparency for palette, grey and RGB images alike).
 */
export function inspectPng(buf) {
  if (buf.length < SIGNATURE.length || !buf.subarray(0, 8).equals(SIGNATURE)) {
    return { ok: false, error: 'not a PNG (bad signature)' }
  }
  let pos = 8
  let first = true
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let interlace = 0
  let trns = false
  const idat = []
  let idatClosed = false
  for (;;) {
    if (pos + 12 > buf.length) return { ok: false, error: 'truncated PNG (no IEND chunk)' }
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const end = pos + 12 + len
    if (end > buf.length) return { ok: false, error: `truncated PNG (chunk ${type} cut short)` }
    if (first && type !== 'IHDR') return { ok: false, error: 'PNG does not start with IHDR' }
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) {
      return { ok: false, error: `corrupt PNG (bad CRC in ${type})` }
    }
    if (type === 'IHDR') {
      if (!first || len !== 13) return { ok: false, error: 'malformed IHDR' }
      width = buf.readUInt32BE(pos + 8)
      height = buf.readUInt32BE(pos + 12)
      bitDepth = buf[pos + 16]
      colorType = buf[pos + 17]
      interlace = buf[pos + 20]
      if (width === 0 || height === 0) return { ok: false, error: 'malformed IHDR (zero size)' }
      if (!DEPTHS[colorType]?.includes(bitDepth)) {
        return { ok: false, error: `malformed IHDR (colour type ${colorType}, depth ${bitDepth})` }
      }
      if (buf[pos + 18] !== 0 || buf[pos + 19] !== 0 || interlace > 1) {
        return { ok: false, error: 'malformed IHDR (unknown method)' }
      }
    } else if (type === 'IDAT') {
      if (idatClosed) return { ok: false, error: 'corrupt PNG (IDAT chunks not consecutive)' }
      idat.push(buf.subarray(pos + 8, pos + 8 + len))
    } else if (idat.length > 0) {
      idatClosed = true
    }
    if (type === 'tRNS') trns = true
    first = false
    pos = end
    if (type === 'IEND') break
  }
  if (pos !== buf.length) return { ok: false, error: 'PNG has trailing bytes after IEND' }
  if (idat.length === 0) return { ok: false, error: 'corrupt PNG (no IDAT before IEND)' }

  const expected =
    interlace === 0 ? height * (1 + Math.ceil((width * CHANNELS[colorType] * bitDepth) / 8)) : null
  if (expected !== null && expected > MAX_INFLATED_BYTES) {
    return {
      ok: false,
      error: `PNG declares ${width}×${height}, more pixel data than the check will inflate (${MAX_INFLATED_BYTES} bytes)`,
    }
  }
  let pixels
  try {
    pixels = inflateSync(Buffer.concat(idat), {
      maxOutputLength: expected === null ? MAX_INFLATED_BYTES : expected + 1,
    })
  } catch {
    return { ok: false, error: 'corrupt PNG (pixel data does not inflate to the declared size)' }
  }
  if (expected !== null && pixels.length !== expected) {
    return {
      ok: false,
      error: `corrupt PNG (pixel data is ${pixels.length} bytes, expected ${expected})`,
    }
  }
  return {
    ok: true,
    width,
    height,
    colorType,
    hasAlpha: ALPHA_COLOR_TYPES.has(colorType) || trns,
  }
}
