import { afterEach, describe, expect, it, vi } from 'vitest'
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib'
import sharp from 'sharp'
import type { DietPlan } from '@onadiet/core'
import { pdfAdapter } from '../src/index'
import { findImages } from '../src/pdf-images'
import {
  bigJpeg,
  cmykJpeg,
  grayJpeg,
  makePdfWithArrayFilterImage,
  makePdfWithDeviceRgbImage,
  makePdfWithIccImage,
  makePdfWithImage,
  makePdfWithImages,
  makePdfWithSMaskedImage,
  makeSignedPdf,
  makeTextPdf,
  photoJpeg,
} from './helpers'

/** A one-page PDF dominated by an embedded noise JPEG (hardest to compress; kept modest for CI speed). */
const imageHeavyPdf = async (): Promise<Uint8Array> => makePdfWithImage(await bigJpeg(900, 900))
/** A one-page PDF with a compressible gradient image (a slim is feasible within a quality floor). */
const photoPdf = async (): Promise<Uint8Array> => makePdfWithImage(await photoJpeg(900, 900))

describe('pdfAdapter.slim — happy path', () => {
  it('hits an aggressive byte target (floorless), stays smaller, keeps a valid PDF', async () => {
    const input = await imageHeavyPdf()
    const target = Math.floor(input.length / 3)
    const result = await pdfAdapter.slim(input, { plan: 'crash', targetBytes: target })

    expect(result.outcome.ok).toBe(true)
    expect(result.output).not.toBeNull()
    const output = result.output as Uint8Array
    expect(output.length).toBeLessThanOrEqual(target)
    expect(output.length).toBeLessThan(input.length)
    if (result.outcome.ok) {
      expect(result.outcome.keptOriginal).toBe(false)
      expect(result.outcome.outputBytes).toBe(output.length)
    }

    // Output is a valid PDF with the page preserved and a smaller embedded image.
    const reloaded = await PDFDocument.load(output)
    expect(reloaded.getPageCount()).toBe(1)
    const before = findImages(await PDFDocument.load(input))[0]?.bytes ?? 0
    const after = findImages(reloaded)[0]?.bytes ?? 0
    expect(after).toBeLessThan(before)
  })

  it('slims a compressible image plan-only while holding a real quality floor', async () => {
    const input = await photoPdf()
    const result = await pdfAdapter.slim(input, { plan: 'balanced' })
    expect(result.outcome.ok).toBe(true)
    expect(result.output).not.toBeNull()
    expect((result.output as Uint8Array).length).toBeLessThan(input.length)
  })

  it('a lower quality floor lets it go smaller than a strict floor (the floor really binds)', async () => {
    const input = await photoPdf()
    const strict = await pdfAdapter.slim(input, { plan: 'lowcarb' }) // floor 0.96
    const loose = await pdfAdapter.slim(input, { plan: 'crash' }) // floor 0
    const strictLen = (strict.output as Uint8Array).length
    const looseLen = (loose.output as Uint8Array).length
    expect(strictLen).toBeLessThan(input.length)
    expect(looseLen).toBeLessThan(strictLen)
  })

  it('slims a grayscale image and keeps it grayscale (DeviceGray path)', async () => {
    const input = await makePdfWithImage(await grayJpeg(800, 800))
    const result = await pdfAdapter.slim(input, {
      plan: 'crash',
      targetBytes: Math.floor(input.length / 2),
    })
    expect(result.outcome.ok).toBe(true)
    const output = result.output as Uint8Array
    expect(output.length).toBeLessThan(input.length)
    const image = findImages(await PDFDocument.load(output))[0]
    const meta = await sharp(Buffer.from(image?.stream.contents ?? new Uint8Array())).metadata()
    expect(meta.channels).toBe(1) // still grayscale, not ballooned to RGB
  })

  it.each([
    ['RGB', 3, () => photoJpeg(900, 900)],
    ['gray', 1, () => grayJpeg(800, 800)],
  ] as const)(
    'slims an ICC-based %s image and keeps its colour space object identical',
    async (_label, n, make) => {
      const input = await makePdfWithIccImage(await make(), n)
      const before = findImages(await PDFDocument.load(input))[0]
      const csBefore = before?.stream.dict.get(PDFName.of('ColorSpace'))
      const result = await pdfAdapter.slim(input, {
        plan: 'crash',
        targetBytes: Math.floor(input.length / 2),
      })
      expect(result.outcome.ok).toBe(true)
      const output = result.output as Uint8Array
      expect(output.length).toBeLessThan(input.length)
      const after = findImages(await PDFDocument.load(output))[0]
      // Same ICC stream object reference (not a Device name), and the stream really was re-encoded.
      expect(after?.stream.dict.get(PDFName.of('ColorSpace'))?.toString()).toBe(
        csBefore?.toString(),
      )
      expect(after?.stream.dict.lookup(PDFName.of('ColorSpace'))).toBeInstanceOf(PDFArray)
      expect(after?.bytes).toBeLessThan(before?.bytes ?? 0)
      const meta = await sharp(Buffer.from(after?.stream.contents ?? new Uint8Array())).metadata()
      expect(meta.channels).toBe(n)
    },
  )

  it('leaves an ICC-based CMYK (/N 4) image untouched and keeps the original', async () => {
    const input = await makePdfWithIccImage(await photoJpeg(900, 900), 4)
    const result = await pdfAdapter.slim(input, { plan: 'crash' })
    expect(result.output).toBeNull()
    expect(result.outcome.ok && result.outcome.method).toMatch(/no images it can safely re-encode/)
  })

  it('leaves an ICC-tagged image whose JPEG channel count disagrees with /N untouched', async () => {
    const input = await makePdfWithIccImage(await grayJpeg(800, 800), 3)
    const result = await pdfAdapter.slim(input, { plan: 'crash' })
    expect(result.output).toBeNull()
  })

  it.each([
    ['DeviceRGB', () => cmykJpeg(600, 600).then(makePdfWithDeviceRgbImage)],
    ['ICC-based RGB', () => cmykJpeg(600, 600).then((j) => makePdfWithIccImage(j, 3))],
  ])('leaves CMYK JPEG data under a %s colour space untouched', async (_label, make) => {
    const result = await pdfAdapter.slim(await make(), { plan: 'crash' })
    expect(result.output).toBeNull()
    if (result.outcome.ok) expect(result.outcome.keptOriginal).toBe(true)
  })

  it('leaves a gray JPEG under a DeviceRGB colour space untouched', async () => {
    const input = await makePdfWithDeviceRgbImage(await grayJpeg(800, 800))
    const result = await pdfAdapter.slim(input, { plan: 'crash' })
    expect(result.output).toBeNull()
  })

  it('slims every image in a multi-image PDF', async () => {
    const input = await makePdfWithImages([await photoJpeg(700, 700), await photoJpeg(600, 800)])
    const before = findImages(await PDFDocument.load(input)).map((i) => i.bytes)
    const result = await pdfAdapter.slim(input, {
      plan: 'crash',
      targetBytes: Math.floor(input.length / 3),
    })
    expect(result.outcome.ok).toBe(true)
    if (result.outcome.ok) expect(result.outcome.method).toMatch(/re-encoded 2 images/)
    const after = findImages(await PDFDocument.load(result.output as Uint8Array)).map(
      (i) => i.bytes,
    )
    expect(after).toHaveLength(2)
    expect(after[0]).toBeLessThan(before[0] ?? 0)
    expect(after[1]).toBeLessThan(before[1] ?? 0)
  })
})

describe('pdfAdapter.slim — cancellation', () => {
  it('returns an honest ABORTED (not a throw) when the signal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    const result = await pdfAdapter.slim(await photoPdf(), { plan: 'balanced', signal: ac.signal })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('ABORTED')
    expect(result.output).toBeNull()
  })
})

describe('pdfAdapter.slim — safety guards', () => {
  it('refuses a signed PDF by default', async () => {
    const input = await makeSignedPdf(await bigJpeg(800, 800))
    const result = await pdfAdapter.slim(input, { plan: 'balanced', targetBytes: 1000 })
    expect(result.outcome.ok).toBe(false)
    expect(result.output).toBeNull()
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('SIGNED_PDF')
  })

  it('proceeds on a signed PDF when allowSigned is set', async () => {
    const input = await makeSignedPdf(await photoJpeg(1200, 1200))
    const result = await pdfAdapter.slim(input, {
      plan: 'crash',
      targetBytes: Math.floor(input.length / 2),
      allowSigned: true,
    })
    // Not refused for being signed — the floorless crash plan should actually slim it.
    expect(result.outcome.ok).toBe(true)
    expect(result.output).not.toBeNull()
  })

  it('refuses a non-PDF with UNSUPPORTED_INPUT (no throw)', async () => {
    const result = await pdfAdapter.slim(new TextEncoder().encode('not a pdf'), {
      plan: 'balanced',
    })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('UNSUPPORTED_INPUT')
  })

  it('refuses an encrypted PDF with ENCRYPTED_PDF', async () => {
    vi.spyOn(PDFDocument, 'load').mockResolvedValue({ isEncrypted: true } as unknown as PDFDocument)
    const header = new TextEncoder().encode('%PDF-1.7\n%%EOF')
    const result = await pdfAdapter.slim(header, { plan: 'balanced' })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('ENCRYPTED_PDF')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })
})

describe('pdfAdapter.slim — honest non-success', () => {
  it('reports TARGET_INFEASIBLE when the target is unreachable within the floor', async () => {
    const input = await imageHeavyPdf()
    const result = await pdfAdapter.slim(input, { plan: 'lowcarb', targetBytes: 1024 })
    expect(result.outcome.ok).toBe(false)
    expect(result.output).toBeNull()
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('TARGET_INFEASIBLE')
  })

  it('keeps the original when already under target', async () => {
    const input = await imageHeavyPdf()
    const result = await pdfAdapter.slim(input, { plan: 'balanced', targetBytes: input.length * 2 })
    expect(result.outcome.ok).toBe(true)
    expect(result.output).toBeNull() // nothing to write
    if (result.outcome.ok) expect(result.outcome.keptOriginal).toBe(true)
  })

  it('keeps a text-only PDF in plan-only mode and says it has no images it can re-encode', async () => {
    const result = await pdfAdapter.slim(await makeTextPdf(), { plan: 'balanced' })
    expect(result.outcome.ok).toBe(true)
    expect(result.output).toBeNull()
    if (result.outcome.ok) {
      expect(result.outcome.keptOriginal).toBe(true)
      expect(result.outcome.method).toBe('kept original (no images it can safely re-encode)')
    }
  })

  it('says when it tried the images but could not make them smaller', async () => {
    // A JPEG already crushed to quality 10: lowcarb's gentle re-encodes only come out bigger.
    const input = await makePdfWithImage(await bigJpeg(400, 400, 10))
    // Control: the image IS eligible, so this exercises the "tried and couldn't" path, not "no images".
    expect(findImages(await PDFDocument.load(input))[0]?.slimmable).toBe(true)
    const result = await pdfAdapter.slim(input, { plan: 'lowcarb' })
    expect(result.outcome.ok).toBe(true)
    expect(result.output).toBeNull()
    if (result.outcome.ok) {
      expect(result.outcome.keptOriginal).toBe(true)
      expect(result.outcome.method).toBe(
        "kept original (couldn't make the existing images smaller within the plan's settings)",
      )
    }
  })

  it('is infeasible for a target on a PDF with no slimmable images', async () => {
    const input = await makeTextPdf()
    const result = await pdfAdapter.slim(input, { plan: 'balanced', targetBytes: 100 })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('TARGET_INFEASIBLE')
  })

  it('skips an image with a soft mask rather than corrupting its transparency', async () => {
    const input = await makePdfWithSMaskedImage(await photoJpeg(800, 800))
    const result = await pdfAdapter.slim(input, { plan: 'crash' })
    // The only image carries an /SMask → not slimmable → original kept untouched.
    expect(result.outcome.ok).toBe(true)
    expect(result.output).toBeNull()
    if (result.outcome.ok) {
      expect(result.outcome.keptOriginal).toBe(true)
      expect(result.outcome.method).toBe('kept original (no images it can safely re-encode)')
    }
  })

  it('slims a JPEG written with the array filter form [ /DCTDecode ]', async () => {
    // Many producers (bank statements, generated reports) write a single filter as a one-element array;
    // it is the same JPEG and must be slimmed like the bare /DCTDecode form.
    const input = await makePdfWithArrayFilterImage(await photoJpeg(900, 900))
    const result = await pdfAdapter.slim(input, { plan: 'balanced' })
    expect(result.outcome.ok).toBe(true)
    if (result.outcome.ok) expect(result.outcome.keptOriginal).toBe(false)
    expect(result.output).not.toBeNull()
    const output = result.output as Uint8Array
    expect(output.length).toBeLessThan(input.length)
    // The re-embedded image is a plain single-filter JPEG with no leftover decode parameters.
    const image = findImages(await PDFDocument.load(output))[0]
    expect(image?.stream.dict.lookup(PDFName.of('Filter'))).toBe(PDFName.of('DCTDecode'))
    expect(image?.stream.dict.lookup(PDFName.of('DecodeParms'))).toBeUndefined()
  })

  it('reports a receipt method describing what was done', async () => {
    const input = await photoPdf()
    const result = await pdfAdapter.slim(input, {
      plan: 'crash',
      targetBytes: Math.floor(input.length / 2),
    })
    expect(result.outcome.ok).toBe(true)
    if (result.outcome.ok) expect(result.outcome.method).toMatch(/re-encoded 1 image: q\d+/)
  })
})

describe('pdfAdapter.slim — invalid request returns a failure (never throws)', () => {
  it('maps an out-of-range floor to a typed failure', async () => {
    const input = await photoPdf()
    const result = await pdfAdapter.slim(input, { plan: 'balanced', floor: 1.5 })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('INVALID_SIZE')
  })

  it('maps an unknown plan to a typed failure', async () => {
    const input = await photoPdf()
    const result = await pdfAdapter.slim(input, { plan: 'bogus' as DietPlan })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('UNKNOWN_PLAN')
  })
})

/** A one-page PDF whose single JPEG is drawn `inches` wide and tall (so its ppi is its pixel width / inches). */
async function pdfWithImageDrawnAt(jpeg: Buffer, inches: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const img = await doc.embedJpg(jpeg)
  const page = doc.addPage([612, 792])
  page.drawImage(img, { x: 0, y: 0, width: inches * 72, height: inches * 72 })
  return doc.save()
}

async function outputImageWidth(output: Uint8Array | null): Promise<number> {
  if (output === null) throw new Error('expected an output file')
  return findImages(await PDFDocument.load(output))[0]?.width ?? 0
}

describe('pdfAdapter.slim — readability floor', () => {
  // 1500 px drawn 5 in wide is 300 ppi.
  const SIZE = 1500
  const scan300 = async (): Promise<Uint8Array> =>
    pdfWithImageDrawnAt(await photoJpeg(SIZE, SIZE), 5)

  it('never writes keto below 120 ppi, and crash is unrestricted', async () => {
    const input = await scan300()
    const keto = await pdfAdapter.slim(input, { plan: 'keto' })
    expect(await outputImageWidth(keto.output)).toBeGreaterThanOrEqual(0.4 * SIZE)
    const crash = await pdfAdapter.slim(input, { plan: 'crash' })
    expect(await outputImageWidth(crash.output)).toBeLessThan(0.4 * SIZE)
  })

  it('never writes balanced below 150 ppi', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'balanced' })
    expect(await outputImageWidth(result.output)).toBeGreaterThanOrEqual(0.5 * SIZE)
  })

  it('re-encodes an image already at 150 ppi at full scale only under lowcarb', async () => {
    const input = await pdfWithImageDrawnAt(await photoJpeg(750, 750, 100), 5)
    const result = await pdfAdapter.slim(input, { plan: 'lowcarb' })
    if (result.output !== null) expect(await outputImageWidth(result.output)).toBe(750)
    if (result.outcome.ok && !result.outcome.keptOriginal) {
      expect(result.outcome.readability).toEqual({
        minPpi: 200,
        lowestPpi: 150,
        assumedPlacements: 0,
      })
    }
  })

  it('reports the readability summary on the receipt', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'keto' })
    expect(result.outcome.ok).toBe(true)
    if (!result.outcome.ok) return
    const { readability } = result.outcome
    expect(readability?.minPpi).toBe(120)
    expect(readability?.assumedPlacements).toBe(0)
    expect(readability?.lowestPpi).toBeGreaterThanOrEqual(120)
    expect(readability?.lowestPpi).toBeLessThanOrEqual(300)

    const crash = await pdfAdapter.slim(await scan300(), { plan: 'crash' })
    if (crash.outcome.ok) expect(crash.outcome.readability).not.toHaveProperty('minPpi')
  })

  it('counts an image with no measurable drawing as an assumed full-page placement', async () => {
    const input = await photoPdf() // drawn by pdf-lib, so measured; strip the page content to unmeasure it
    const doc = await PDFDocument.load(input)
    doc.getPages()[0]?.node.delete(PDFName.of('Contents'))
    const result = await pdfAdapter.slim(await doc.save(), { plan: 'crash' })
    expect(result.outcome.ok && result.outcome.readability?.assumedPlacements).toBe(1)
  })

  it('keeps the readability minimum under a non-zero request.floor', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'keto', floor: 0.5 })
    expect(await outputImageWidth(result.output)).toBeGreaterThanOrEqual(0.4 * SIZE)
  })

  it('drops the readability minimum when floorless (floor 0, what --force sends)', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'keto', floor: 0 })
    expect(await outputImageWidth(result.output)).toBeLessThan(0.4 * SIZE)
    expect(result.outcome.ok && result.outcome.readability).not.toHaveProperty('minPpi')
  })

  it('names the readability floor when it is what blocks the target', async () => {
    const input = await scan300()
    // The smallest keto output that keeps 120 ppi; a target a little under it is reachable only by
    // downscaling further (keto's 0.35 step is 105 ppi), so the readability floor is what blocks it.
    const readable = await pdfAdapter.slim(input, { plan: 'keto', floor: 0.01 })
    const target = Math.floor((readable.output as Uint8Array).length * 0.8)
    const result = await pdfAdapter.slim(input, { plan: 'keto', floor: 0.01, targetBytes: target })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) {
      expect(result.outcome.reason).toBe('TARGET_INFEASIBLE')
      expect(result.outcome.detail).toContain('keeping small print readable (≥ 120 ppi)')
      expect(result.outcome.detail).toContain('--force')
    }
  })
})
