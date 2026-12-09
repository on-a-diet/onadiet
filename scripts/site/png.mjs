// Minimal PNG structure reader: enough to prove a file is whole and to read its header.
import { Buffer } from 'node:buffer'
import { crc32 } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ALPHA_COLOR_TYPES = new Set([4, 6]) // grey+alpha, RGBA

/**
 * Inspect a PNG buffer. Returns `{ ok: true, width, height, colorType, hasAlpha }` or
 * `{ ok: false, error }`. Whole means: signature, IHDR first, every chunk length and CRC valid,
 * IEND the final chunk with nothing after it. `hasAlpha` is true for alpha colour types and for a
 * palette image carrying a tRNS chunk.
 */
export function inspectPng(buf) {
  if (buf.length < SIGNATURE.length || !buf.subarray(0, 8).equals(SIGNATURE)) {
    return { ok: false, error: 'not a PNG (bad signature)' }
  }
  let pos = 8
  let first = true
  let width = 0
  let height = 0
  let colorType = -1
  let trns = false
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
      colorType = buf[pos + 17]
    }
    if (type === 'tRNS') trns = true
    first = false
    pos = end
    if (type === 'IEND') break
  }
  if (pos !== buf.length) return { ok: false, error: 'PNG has trailing bytes after IEND' }
  return {
    ok: true,
    width,
    height,
    colorType,
    hasAlpha: ALPHA_COLOR_TYPES.has(colorType) || (colorType === 3 && trns),
  }
}
