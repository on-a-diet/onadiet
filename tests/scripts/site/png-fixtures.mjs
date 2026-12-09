// Builders for synthetic PNGs used by the site tests (not a test file itself).
import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'
import { crc32 } from '../../../scripts/site/png.mjs'

export const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

/** One chunk with a correct length and CRC. */
export function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])))
  return Buffer.concat([head, data, crc])
}

export function ihdr({ width, height, depth = 8, colorType = 2, interlace = 0 }) {
  const d = Buffer.alloc(13)
  d.writeUInt32BE(width, 0)
  d.writeUInt32BE(height, 4)
  d[8] = depth
  d[9] = colorType
  d[12] = interlace
  return chunk('IHDR', d)
}

/** Inflated-size-correct scanline data for a non-interlaced image (all zero bytes). */
export function pixelData({ width, height, depth = 8, colorType = 2 }) {
  const row = 1 + Math.ceil((width * CHANNELS[colorType] * depth) / 8)
  return deflateSync(Buffer.alloc(row * height))
}

/**
 * A whole PNG by default. `extra` chunks go between IHDR and IDAT; `idat` overrides the IDAT payload
 * (pass `null` for no IDAT chunk); `tail` is appended after IEND.
 */
export function makePng({ extra = [], idat, tail, ...hdr }) {
  const o = { width: 4, height: 3, ...hdr }
  const data = idat === undefined ? pixelData(o) : idat
  return Buffer.concat([
    SIGNATURE,
    ihdr(o),
    ...extra,
    ...(data === null ? [] : [chunk('IDAT', data)]),
    chunk('IEND'),
    ...(tail ? [tail] : []),
  ])
}
