import { afterEach, describe, expect, it, vi } from 'vitest'
import { PDFArray, PDFDocument, PDFName, PDFNumber } from 'pdf-lib'
import sharp from 'sharp'
import type { DietPlan, DietSuccess, SlimResult } from '@onadiet/core'
import { pdfAdapter } from '../src/index'
import { findImages } from '../src/pdf-images'
import {
  bigJpeg,
  cmykJpeg,
  grayJpeg,
  makePdfWithArrayFilterImage,
  makePdfWithDeviceRgbImage,
  makePdfWithEditedImage,
  makePdfWithIccImage,
  makePdfWithImage,
  makePdfWithImages,
  makePdfWithRepeatedPageTree,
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
    expect(result.outcome.ok).toBe(true)
    expect(result.output).toBeNull()
    if (!result.outcome.ok) throw new Error('unreachable')
    expect(result.outcome.keptOriginal).toBe(true)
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
  it('never walks the page tree, so a tree listing the same child at every level cannot blow up', async () => {
    // 2^20 pages to a walk that follows every path; saving used to count them (to add a default page).
    const input = await makePdfWithRepeatedPageTree(await photoJpeg(600, 600), 20)
    const counted = vi.spyOn(PDFDocument.prototype, 'getPageCount')
    try {
      const result = await pdfAdapter.slim(input, { plan: 'balanced' })
      expect(counted).not.toHaveBeenCalled()
      expect(result.outcome.ok).toBe(true)
      expect(result.output).not.toBeNull()
    } finally {
      counted.mockRestore()
    }
  })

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

/** One page image: its JPEG and the width (inches, either direction) and height it is drawn at on the page. */
interface DrawnImage {
  readonly jpeg: Buffer
  readonly widthPoints: number
  readonly heightPoints?: number
}

async function pdfWithImagesDrawn(
  images: readonly DrawnImage[],
  pageSize: [number, number] = [612, 792],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const page = doc.addPage(pageSize)
  let y = 0
  for (const { jpeg, widthPoints, heightPoints = widthPoints } of images) {
    const img = await doc.embedJpg(jpeg)
    page.drawImage(img, { x: 0, y, width: widthPoints, height: heightPoints })
    y += heightPoints
  }
  return doc.save()
}

/** A one-page PDF whose single JPEG is drawn `inches` wide and tall (so its ppi is its pixel width / inches). */
const pdfWithImageDrawnAt = async (jpeg: Buffer, inches: number): Promise<Uint8Array> =>
  pdfWithImagesDrawn([{ jpeg, widthPoints: inches * 72 }])

async function outputImageWidths(output: Uint8Array | null): Promise<number[]> {
  if (output === null) throw new Error('expected an output file')
  return findImages(await PDFDocument.load(output)).map((image) => image.width)
}

async function outputImageWidth(output: Uint8Array | null): Promise<number> {
  return (await outputImageWidths(output))[0] ?? 0
}

/** The success outcome of a run that re-encoded something; throws otherwise so assertions never skip. */
function expectSlimmed(result: SlimResult): DietSuccess {
  const { outcome } = result
  if (!outcome.ok) throw new Error(`expected a success, got ${outcome.reason}: ${outcome.detail}`)
  if (outcome.keptOriginal) throw new Error(`expected a slim, got "${outcome.method}"`)
  return outcome
}

describe('pdfAdapter.slim — readability floor', () => {
  // 1500 px drawn 5 in wide is 300 ppi.
  const SIZE = 1500
  const scan300 = async (): Promise<Uint8Array> =>
    pdfWithImageDrawnAt(await photoJpeg(SIZE, SIZE), 5)

  it('never writes keto below 120 ppi, and crash is unrestricted', async () => {
    const input = await scan300()
    const keto = await pdfAdapter.slim(input, { plan: 'keto' })
    expectSlimmed(keto)
    expect(await outputImageWidth(keto.output)).toBeGreaterThanOrEqual(0.4 * SIZE)
    const crash = await pdfAdapter.slim(input, { plan: 'crash' })
    expectSlimmed(crash)
    expect(await outputImageWidth(crash.output)).toBeLessThan(0.4 * SIZE)
  })

  it('never writes balanced below 150 ppi', async () => {
    // 250 ppi: the 0.5 step would land on 125 ppi, so only the floor keeps it out
    const input = await pdfWithImageDrawnAt(await photoJpeg(SIZE, SIZE), 6)
    const result = await pdfAdapter.slim(input, { plan: 'balanced' })
    expectSlimmed(result)
    expect(await outputImageWidth(result.output)).toBeGreaterThanOrEqual(0.6 * SIZE)
  })

  it('keeps a 150 ppi image at full size under lowcarb, whose 200 ppi minimum rules out downscaling', async () => {
    // a quality-100 source always shrinks when re-encoded at full scale
    const input = await pdfWithImageDrawnAt(await photoJpeg(750, 750, 100), 5)
    const result = await pdfAdapter.slim(input, { plan: 'lowcarb' })
    const outcome = expectSlimmed(result)
    expect(await outputImageWidth(result.output)).toBe(750)
    expect(outcome.readability).toEqual({ minPpi: 200, lowestPpi: 150, assumedPlacements: 0 })
  })

  it('reports the readability summary on the receipt, without a minimum on crash', async () => {
    const keto = expectSlimmed(await pdfAdapter.slim(await scan300(), { plan: 'keto' }))
    expect(keto.readability?.minPpi).toBe(120)
    expect(keto.readability?.assumedPlacements).toBe(0)
    expect(keto.readability?.lowestPpi).toBeGreaterThanOrEqual(120)
    expect(keto.readability?.lowestPpi).toBeLessThanOrEqual(300)

    const crash = expectSlimmed(await pdfAdapter.slim(await scan300(), { plan: 'crash' }))
    expect(crash.readability).toBeDefined()
    expect(crash.readability).not.toHaveProperty('minPpi')
  })

  it('counts an image with no measurable drawing as an assumed full-page placement', async () => {
    const input = await photoPdf() // drawn by pdf-lib, so measured; strip the page content to unmeasure it
    const doc = await PDFDocument.load(input)
    doc.getPages()[0]?.node.delete(PDFName.of('Contents'))
    const outcome = expectSlimmed(await pdfAdapter.slim(await doc.save(), { plan: 'crash' }))
    expect(outcome.readability?.assumedPlacements).toBe(1)
  })

  it('keeps the readability minimum under a non-zero request.floor', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'keto', floor: 0.5 })
    expectSlimmed(result)
    expect(await outputImageWidth(result.output)).toBeGreaterThanOrEqual(0.4 * SIZE)
  })

  it('drops the readability minimum when floorless (floor 0, what --force sends)', async () => {
    const result = await pdfAdapter.slim(await scan300(), { plan: 'keto', floor: 0 })
    const outcome = expectSlimmed(result)
    expect(await outputImageWidth(result.output)).toBeLessThan(0.4 * SIZE)
    expect(outcome.readability).toBeDefined()
    expect(outcome.readability).not.toHaveProperty('minPpi')
  })

  it('names the readability floor when it is what blocks the target', async () => {
    const input = await scan300()
    // The smallest keto output that keeps 120 ppi; a target a little under it is reachable only by
    // downscaling further (keto's 0.35 step is 105 ppi), so the readability floor is what blocks it.
    const readable = await pdfAdapter.slim(input, { plan: 'keto', floor: 0.01 })
    expectSlimmed(readable)
    const target = Math.floor((readable.output as Uint8Array).length * 0.8)
    const result = await pdfAdapter.slim(input, { plan: 'keto', floor: 0.01, targetBytes: target })
    if (result.outcome.ok) throw new Error('expected a failure')
    expect(result.outcome.reason).toBe('TARGET_INFEASIBLE')
    expect(result.outcome.detail).toContain('keeping small print readable (≥ 120 ppi)')
    expect(result.outcome.detail).toContain('--force')
  })

  it('compares whole ppi: an A4 300-dpi scan at half size passes the 150 ppi balanced minimum', async () => {
    // 620 px over 148.819 pt (2.0669 in) is 299.97 ppi, like 2480 px over 595.276 pt; at half size that is
    // 149.985 ppi, which is 150 in whole ppi
    const input = await pdfWithImagesDrawn([
      { jpeg: await photoJpeg(620, 620), widthPoints: 148.819 },
    ])
    const result = await pdfAdapter.slim(input, { plan: 'balanced' })
    const outcome = expectSlimmed(result)
    expect(await outputImageWidth(result.output)).toBe(310)
    expect(outcome.readability?.lowestPpi).toBe(150)
  })

  it('reports an unscaled 149.6 ppi image as 150, the number the receipt compares', async () => {
    // 748 px over 5 in is 149.6 ppi; balanced cannot downscale it, so it is re-encoded at full scale
    const input = await pdfWithImageDrawnAt(await photoJpeg(748, 748, 100), 5)
    const outcome = expectSlimmed(await pdfAdapter.slim(input, { plan: 'balanced' }))
    expect(outcome.readability).toEqual({ minPpi: 150, lowestPpi: 150, assumedPlacements: 0 })
  })

  it('reports the lowest image when a document has several (the lower one sets lowestPpi)', async () => {
    // a 600 ppi image (1200 px over 2 in) and a 150 ppi one (300 px over 2 in); the lower one comes first
    const input = await pdfWithImagesDrawn([
      { jpeg: await photoJpeg(300, 300, 100), widthPoints: 144 },
      { jpeg: await photoJpeg(1200, 1200), widthPoints: 144 },
    ])
    const result = await pdfAdapter.slim(input, { plan: 'keto' })
    const outcome = expectSlimmed(result)
    const widths = await outputImageWidths(result.output)
    expect(Math.min(...widths) / 2).toBe(150) // the small image cannot go below 120 ppi, so it is untouched
    expect(outcome.readability).toEqual({ minPpi: 120, lowestPpi: 150, assumedPlacements: 0 })
  })

  it.each(['keto', 'crash'] as const)(
    'leaves an image untouched on %s when its dictionary lies about its size',
    async (plan) => {
      const input = await makePdfWithEditedImage(await photoJpeg(900, 900), (dict) => {
        dict.set(PDFName.of('Width'), PDFNumber.of(100000))
      })
      const kept = await pdfAdapter.slim(input, { plan })
      expect(kept.outcome.ok).toBe(true)
      expect(kept.output).toBeNull()
    },
  )

  describe('an image whose placement is not measured', () => {
    // A quality-100 source always shrinks when re-encoded at full scale. 2200 px over the 11 in page is 200
    // ppi, so a guessed placement would allow keto's 0.7 step (140 ppi) if it were trusted.
    const SIDE = 2200
    const unmeasuredPage = async (): Promise<Uint8Array> => {
      const doc = await PDFDocument.load(await makePdfWithImage(await photoJpeg(SIDE, SIDE, 100)))
      doc.getPages()[0]?.node.delete(PDFName.of('Contents')) // reachable but never drawn: assumed
      return doc.save()
    }
    const orphanImage = async (addDefaultPage: boolean): Promise<Uint8Array> => {
      const doc = await PDFDocument.create()
      await doc.embedJpg(await photoJpeg(SIDE, SIDE, 100))
      return doc.save({ addDefaultPage }) // false: no page at all, so no placement
    }

    it.each([
      ['an assumed placement', unmeasuredPage],
      ['an image no page reaches', () => orphanImage(true)],
      ['no placement (a document with no pages)', () => orphanImage(false)],
    ])(
      'is re-encoded at full size under keto, and downscaled under crash (%s)',
      async (_why, make) => {
        const input = await make()
        const keto = await pdfAdapter.slim(input, { plan: 'keto' })
        expectSlimmed(keto)
        expect(await outputImageWidth(keto.output)).toBe(SIDE)
        const crash = await pdfAdapter.slim(input, { plan: 'crash' })
        expectSlimmed(crash)
        expect(await outputImageWidth(crash.output)).toBeLessThan(SIDE)
      },
    )

    it('counts the assumed placement on the receipt', async () => {
      const outcome = expectSlimmed(await pdfAdapter.slim(await unmeasuredPage(), { plan: 'keto' }))
      expect(outcome.readability?.assumedPlacements).toBe(1)
    })
  })
})
