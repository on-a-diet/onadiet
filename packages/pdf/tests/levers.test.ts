import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, PDFNumber, type PDFDict } from 'pdf-lib'
import { sharpImageCodec, ssimMetric } from '../src/index'
import { buildImageLevers } from '../src/levers'
import type { ImagePlacement } from '../src/placement'
import { findImages } from '../src/pdf-images'
import {
  makePdfWithEditedImage,
  makePdfWithImage,
  makePdfWithSMaskedImage,
  makeTextPdf,
  photoJpeg,
} from './helpers'

async function leversFor(pdf: Uint8Array): ReturnType<typeof buildImageLevers> {
  return buildImageLevers(findImages(await PDFDocument.load(pdf)), sharpImageCodec, ssimMetric)
}

describe('buildImageLevers', () => {
  it('builds a lever per slimmable JPEG image', async () => {
    const levers = await leversFor(await makePdfWithImage(await photoJpeg(400, 400)))
    expect(levers).toHaveLength(1)
    expect(levers[0]?.raster.width).toBe(400)
    expect(levers[0]?.lever.originalBytes).toBeGreaterThan(0)
  })

  it('skips non-slimmable images (soft-masked) and image-free PDFs', async () => {
    expect(await leversFor(await makePdfWithSMaskedImage(await photoJpeg(400, 400)))).toHaveLength(
      0,
    )
    expect(await leversFor(await makeTextPdf())).toHaveLength(0)
  })

  it('memoizes evaluate by quality+scale (recode variants collapse to one call)', async () => {
    const levers = await leversFor(await makePdfWithImage(await photoJpeg(400, 400)))
    const lever = levers[0]?.lever
    if (lever === undefined) throw new Error('expected a lever')
    const a = await lever.evaluate({ quality: 80, scale: 1, recodeToJpeg: false })
    const b = await lever.evaluate({ quality: 80, scale: 1, recodeToJpeg: true }) // same op point
    expect(b.bytes).toBe(a.bytes)
    expect(b.quality).toBe(a.quality)
  })

  it('forwards the placement into lever.ppi and leaves it off when there is none', async () => {
    const doc = await PDFDocument.load(await makePdfWithImage(await photoJpeg(400, 400)))
    const images = findImages(doc)
    const tag = images[0]?.ref.tag ?? ''
    const placement: ImagePlacement = { ppi: 175, placement: 'measured' }
    const withPlacement = await buildImageLevers(
      images,
      sharpImageCodec,
      ssimMetric,
      undefined,
      new Map([[tag, placement]]),
    )
    expect(withPlacement[0]?.lever.ppi).toBe(175)
    expect(withPlacement[0]?.placement).toBe(placement)
    const without = await buildImageLevers(images, sharpImageCodec, ssimMetric)
    expect(without).toHaveLength(1)
    expect(without[0]?.lever).not.toHaveProperty('ppi')
  })

  it('leaves an image with no placement untouched when a readability minimum applies', async () => {
    const images = findImages(
      await PDFDocument.load(await makePdfWithImage(await photoJpeg(400, 400))),
    )
    const levers = await buildImageLevers(
      images,
      sharpImageCodec,
      ssimMetric,
      undefined,
      new Map(),
      true,
    )
    expect(levers).toHaveLength(0)
  })

  it.each([
    ['a missing /Width', (dict: PDFDict) => dict.delete(PDFName.of('Width'))],
    ['/Width 0', (dict: PDFDict) => dict.set(PDFName.of('Width'), PDFNumber.of(0))],
    [
      'a /Width that lies (100000)',
      (dict: PDFDict) => dict.set(PDFName.of('Width'), PDFNumber.of(100000)),
    ],
    ['a /Height that lies', (dict: PDFDict) => dict.set(PDFName.of('Height'), PDFNumber.of(10))],
  ])(
    'leaves an image untouched when its dictionary has %s but its pixels differ',
    async (_why, edit) => {
      const pdf = await makePdfWithEditedImage(await photoJpeg(400, 400), edit)
      expect(await leversFor(pdf)).toHaveLength(0)
    },
  )
})
