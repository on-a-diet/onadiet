/** Shared test fixtures — deterministic image + PDF builders (no disk, no randomness). */
import { PDFDocument, PDFName, StandardFonts, type PDFDict } from 'pdf-lib'
import sharp from 'sharp'
import { findImages } from '../src/pdf-images'

/** A high-frequency RGB pattern that compresses to a non-trivial JPEG (solid colors would be tiny). */
export async function bigJpeg(width = 1600, height = 1600, quality = 95): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3
      raw[i] = (x ^ y) & 255
      raw[i + 1] = (x * 2) & 255
      raw[i + 2] = (y * 3) & 255
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toBuffer()
}

/**
 * A smooth-gradient JPEG — realistic, compressible content whose SSIM stays high under moderate
 * quality/scale reduction (unlike {@link bigJpeg}'s pure noise, which is adversarial for SSIM). Use this
 * where a slim must be *feasible* within a quality floor.
 */
export async function photoJpeg(width = 1200, height = 1200, quality = 92): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3
      raw[i] = Math.round((x * 255) / (width - 1))
      raw[i + 1] = Math.round((y * 255) / (height - 1))
      raw[i + 2] = Math.round(((x + y) * 255) / (width + height - 2))
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toBuffer()
}

/** A smooth-gradient GRAYSCALE (1-channel) JPEG — exercises the DeviceGray path. */
export async function grayJpeg(width = 800, height = 800, quality = 90): Promise<Buffer> {
  const raw = Buffer.alloc(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      raw[y * width + x] = Math.round(((x + y) * 255) / (width + height - 2))
    }
  }
  // toColourspace('b-w') → a true 1-component (DeviceGray) JPEG; plain .jpeg() would emit 3-channel sRGB.
  return sharp(raw, { raw: { width, height, channels: 1 } })
    .toColourspace('b-w')
    .jpeg({ quality })
    .toBuffer()
}

/** A one-page PDF with a single embedded JPEG drawn to fill the page. */
export async function makePdfWithImage(jpeg: Buffer): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const img = await doc.embedJpg(jpeg)
  const page = doc.addPage([612, 792])
  page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 })
  return doc.save()
}

/** A one-page PDF with several embedded JPEGs (distinct XObjects), stacked. */
export async function makePdfWithImages(jpegs: readonly Buffer[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([612, 792])
  let y = 0
  for (const jpeg of jpegs) {
    const img = await doc.embedJpg(jpeg)
    page.drawImage(img, { x: 0, y, width: 306, height: 396 })
    y += 396
  }
  return doc.save()
}

/**
 * A one-page PDF with a real embedded JPEG whose image dictionary is then edited — for exercising the
 * eligibility rules (masks, array-form filters, decode parameters) on a genuine image stream.
 */
export async function makePdfWithEditedImage(
  jpeg: Buffer,
  edit: (dict: PDFDict, doc: PDFDocument) => void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makePdfWithImage(jpeg))
  const image = findImages(doc)[0]
  if (image === undefined) throw new Error('expected an embedded image')
  edit(image.stream.dict, doc)
  return doc.save()
}

/**
 * A PDF whose (DCTDecode) image carries an `/SMask` — must be treated as NOT slimmable (re-encoding it
 * would drop the soft transparency).
 */
export async function makePdfWithSMaskedImage(jpeg: Buffer): Promise<Uint8Array> {
  return makePdfWithEditedImage(jpeg, (dict, doc) => {
    dict.set(
      PDFName.of('SMask'),
      doc.context.register(doc.context.obj({ Type: 'XObject', Subtype: 'Image' })),
    )
  })
}

/**
 * A PDF whose JPEG uses the array form of a single filter, `/Filter [ /DCTDecode ]`, with the matching
 * `/DecodeParms [ null ]` — equivalent to the bare name, and common in bank-statement and report PDFs.
 */
export async function makePdfWithArrayFilterImage(jpeg: Buffer): Promise<Uint8Array> {
  return makePdfWithEditedImage(jpeg, (dict, doc) => {
    dict.set(PDFName.of('Filter'), doc.context.obj([PDFName.of('DCTDecode')]))
    dict.set(PDFName.of('DecodeParms'), doc.context.obj([null]))
  })
}

/**
 * A PDF whose JPEG image is tagged `/ColorSpace [ /ICCBased <stream> ]` with the profile stream declaring
 * `/N n`. The profile bytes are a placeholder: onadiet never parses or alters the profile, it only reads
 * `/N` and keeps the colour-space entry as it is, so structural tests need no real ICC data.
 */
/** A CMYK JPEG (4 components): a PDF should label it DeviceCMYK; under a gray/RGB colour space it is malformed. */
export async function cmykJpeg(width = 400, height = 400): Promise<Buffer> {
  return sharp(await bigJpeg(width, height))
    .toColourspace('cmyk')
    .jpeg({ quality: 95 })
    .toBuffer()
}

/**
 * A PDF whose single image is `jpeg` with its /ColorSpace forced to DeviceRGB, whatever the JPEG holds. Any
 * /Decode remap pdf-lib wrote (it inverts CMYK data) is dropped, so eligibility does not reject the image
 * before its JPEG data is ever decoded.
 */
export async function makePdfWithDeviceRgbImage(jpeg: Buffer): Promise<Uint8Array> {
  return makePdfWithEditedImage(jpeg, (dict) => {
    dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'))
    dict.delete(PDFName.of('Decode'))
  })
}

export async function makePdfWithIccImage(jpeg: Buffer, n: number): Promise<Uint8Array> {
  return makePdfWithEditedImage(jpeg, (dict, doc) => {
    const profile = doc.context.stream(new Uint8Array(128), { N: n })
    dict.set(
      PDFName.of('ColorSpace'),
      doc.context.obj([PDFName.of('ICCBased'), doc.context.register(profile)]),
    )
    dict.delete(PDFName.of('Decode')) // see makePdfWithDeviceRgbImage
  })
}

/** A one-page text-only PDF (no image XObjects). */
export async function makeTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([612, 792])
  page.drawText('onadiet test document — no images here', { x: 40, y: 700, size: 18, font })
  return doc.save()
}

/**
 * A one-page PDF (the page draws `jpeg`) whose page tree has `levels` intermediate nodes, each listing the
 * same child twice: a few KB on disk, but 2^levels pages to any walk that follows every path.
 */
export async function makePdfWithRepeatedPageTree(
  jpeg: Buffer,
  levels: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makePdfWithImage(jpeg))
  const leaf = doc.getPages()[0]?.ref
  if (leaf === undefined) throw new Error('expected one page')
  let child = leaf
  for (let i = 0; i < levels; i += 1) {
    child = doc.context.register(
      doc.context.obj({ Type: 'Pages', Kids: [child, child], Count: 2 ** (i + 1) }),
    )
  }
  doc.catalog.set(PDFName.of('Pages'), child)
  return doc.save({ addDefaultPage: false })
}

/** A PDF flagged as signed (AcroForm `SigFlags` SignaturesExist bit) — enough for the refuse-or-warn guard. */
export async function makeSignedPdf(jpeg: Buffer): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const img = await doc.embedJpg(jpeg)
  const page = doc.addPage([612, 792])
  page.drawImage(img, { x: 0, y: 0, width: 612, height: 792 })
  const acroForm = doc.context.obj({ SigFlags: 3, Fields: [] })
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(acroForm))
  return doc.save()
}

/**
 * The JPEG with every embedded ICC profile segment (APP2 `ICC_PROFILE`) removed — an independent reference
 * for "the samples as stored", used to prove a decode does not convert through the embedded profile.
 */
export function stripIccSegments(jpeg: Buffer): Buffer {
  const parts: Buffer[] = [jpeg.subarray(0, 2)]
  let i = 2
  while (i < jpeg.length) {
    const marker = jpeg[i + 1]
    if (jpeg[i] !== 0xff || marker === 0xda) {
      parts.push(jpeg.subarray(i)) // start of scan: the rest is entropy-coded data
      break
    }
    const end = i + 2 + jpeg.readUInt16BE(i + 2)
    const isIcc =
      marker === 0xe2 && jpeg.subarray(i + 4, i + 15).toString('latin1') === 'ICC_PROFILE'
    if (!isIcc) parts.push(jpeg.subarray(i, end))
    i = end
  }
  return Buffer.concat(parts)
}
