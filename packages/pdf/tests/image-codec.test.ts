import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import type { RasterImage } from '@onadiet/core'
import { sharpImageCodec, ssimMetric } from '../src/index'
import { runImageCodecConformance, runQualityMetricConformance } from '@onadiet/testkit'
import { bigJpeg, cmykJpeg, stripIccSegments } from './helpers'

runImageCodecConformance('sharp-jpeg', sharpImageCodec, () => bigJpeg(256, 256))

// The QualityMetric contract lives here (pdf has @onadiet/testkit); core can't depend on testkit without a
// cycle, so its ssim test is self-contained. ssimMetric is re-exported by @onadiet/pdf for API stability.
runQualityMetricConformance('ssim', ssimMetric)

const flat = (width: number, height: number, channels: number, fill: number): RasterImage => ({
  width,
  height,
  channels,
  pixels: new Uint8Array(width * height * channels).fill(fill),
})

describe('sharpImageCodec specifics', () => {
  it('emits JPEG (DCTDecode-compatible) bytes', async () => {
    const raster = await sharpImageCodec.decode(await bigJpeg(128, 128))
    const bytes = await sharpImageCodec.encode(raster, {
      quality: 70,
      scale: 1,
      recodeToJpeg: false,
    })
    const meta = await sharp(Buffer.from(bytes)).metadata()
    expect(meta.format).toBe('jpeg')
  })

  it('scales dimensions proportionally', async () => {
    const raster = await sharpImageCodec.decode(await bigJpeg(400, 200))
    const bytes = await sharpImageCodec.encode(raster, {
      quality: 80,
      scale: 0.5,
      recodeToJpeg: false,
    })
    const back = await sharpImageCodec.decode(bytes)
    expect(back.width).toBe(200)
    expect(back.height).toBe(100)
  })

  it('encodes a grayscale (1-channel) raster to JPEG', async () => {
    const bytes = await sharpImageCodec.encode(flat(8, 8, 1, 100), {
      quality: 80,
      scale: 1,
      recodeToJpeg: false,
    })
    expect((await sharp(Buffer.from(bytes)).metadata()).format).toBe('jpeg')
  })

  it('flattens an RGBA (4-channel) raster to an alpha-free JPEG', async () => {
    const bytes = await sharpImageCodec.encode(flat(8, 8, 4, 128), {
      quality: 80,
      scale: 1,
      recodeToJpeg: false,
    })
    const meta = await sharp(Buffer.from(bytes)).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.hasAlpha).toBe(false)
  })

  it('composites transparent gray+alpha (2-channel) onto white, not black', async () => {
    // gray 0, alpha 0 everywhere → fully transparent. Correct = white (~255); the old bug baked it black.
    const bytes = await sharpImageCodec.encode(flat(8, 8, 2, 0), {
      quality: 95,
      scale: 1,
      recodeToJpeg: false,
    })
    const { data } = await sharp(Buffer.from(bytes)).raw().toBuffer({ resolveWithObject: true })
    expect(data[0]).toBeGreaterThan(230)
  })

  it('decodes the stored samples, ignoring a colour profile embedded in the JPEG', async () => {
    // PDF viewers ignore a JPEG's own APP2 profile (the PDF /ColorSpace decides), so a decode that converts
    // through it would compare and re-encode shifted values. Same samples with and without the profile.
    const width = 64
    const raw = Buffer.alloc(width * width * 3)
    for (let i = 0; i < raw.length; i += 3) {
      const p = i / 3
      raw[i] = p % width
      raw[i + 1] = Math.floor(p / width)
      raw[i + 2] = (p % width) + Math.floor(p / width)
    }
    const tagged = await sharp(raw, { raw: { width, height: width, channels: 3 } })
      .withIccProfile('p3')
      .jpeg({ quality: 95 })
      .toBuffer()
    expect((await sharp(tagged).metadata()).icc).toBeDefined()
    const decoded = await sharpImageCodec.decode(tagged)
    const stored = await sharp(stripIccSegments(tagged)).raw().toBuffer()
    const converted = await sharp(tagged).raw().toBuffer() // what a converting decode returns
    expect(Buffer.from(decoded.pixels).equals(stored)).toBe(true)
    expect(Buffer.from(decoded.pixels).equals(converted)).toBe(false)
  })

  it('refuses CMYK JPEG data instead of converting it to RGB', async () => {
    const cmyk = await cmykJpeg(64, 64)
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk')
    await expect(sharpImageCodec.decode(cmyk)).rejects.toMatchObject({ code: 'UNSUPPORTED_INPUT' })
  })

  it('wraps a decode of non-image bytes in a typed error', async () => {
    await expect(
      sharpImageCodec.decode(new TextEncoder().encode('not an image')),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_INPUT',
    })
  })
})
