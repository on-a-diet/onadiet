import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFHexString, PDFName, PDFNumber, type PDFArray } from 'pdf-lib'
import { findImages, hasSignature, imageByteTotal } from '../src/pdf-images'
import {
  bigJpeg,
  makePdfWithArrayFilterImage,
  makePdfWithEditedImage,
  makePdfWithIccImage,
  makePdfWithImage,
  makePdfWithSMaskedImage,
  makeSignedPdf,
  makeTextPdf,
  grayJpeg,
  photoJpeg,
} from './helpers'

describe('pdf image enumeration', () => {
  it('finds no images in an image-free PDF', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([100, 100])
    const loaded = await PDFDocument.load(await doc.save())
    expect(findImages(loaded)).toHaveLength(0)
    expect(imageByteTotal(loaded)).toBe(0)
  })

  it('finds an embedded image with its dimensions and encoded byte size', async () => {
    const doc = await PDFDocument.load(await makePdfWithImage(await bigJpeg(300, 200)))
    const images = findImages(doc)
    expect(images).toHaveLength(1)
    expect(images[0]?.width).toBe(300)
    expect(images[0]?.height).toBe(200)
    expect(images[0]?.bytes).toBeGreaterThan(0)
    expect(imageByteTotal(doc)).toBe(images[0]?.bytes)
  })

  it('marks a plain DCTDecode image slimmable, a soft-masked one not', async () => {
    const plain = await PDFDocument.load(await makePdfWithImage(await photoJpeg(300, 300)))
    expect(findImages(plain)[0]?.slimmable).toBe(true)

    const masked = await PDFDocument.load(await makePdfWithSMaskedImage(await photoJpeg(300, 300)))
    expect(findImages(masked)[0]?.slimmable).toBe(false)
  })

  it('accepts the one-element array form of a single JPEG filter, [ /DCTDecode ]', async () => {
    const doc = await PDFDocument.load(await makePdfWithArrayFilterImage(await photoJpeg(300, 300)))
    expect(findImages(doc)[0]?.slimmable).toBe(true)
  })

  it('rejects a filter chain, even one that ends in /DCTDecode', async () => {
    const chained = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      dict.set(
        PDFName.of('Filter'),
        doc.context.obj([PDFName.of('FlateDecode'), PDFName.of('DCTDecode')]),
      )
    })
    expect(findImages(await PDFDocument.load(chained))[0]?.slimmable).toBe(false)
  })

  it('rejects a JPEG with real decode parameters (a viewer would decode it differently)', async () => {
    const withParms = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      dict.set(PDFName.of('DecodeParms'), doc.context.obj({ ColorTransform: 0 }))
    })
    expect(findImages(await PDFDocument.load(withParms))[0]?.slimmable).toBe(false)

    // The array form that pairs with [ /DCTDecode ], carrying a real dict, is rejected the same way.
    const arrayParms = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      dict.set(PDFName.of('Filter'), doc.context.obj([PDFName.of('DCTDecode')]))
      dict.set(PDFName.of('DecodeParms'), doc.context.obj([{ ColorTransform: 0 }]))
    })
    expect(findImages(await PDFDocument.load(arrayParms))[0]?.slimmable).toBe(false)
  })
})

describe('colour spaces', () => {
  const slimmable = async (pdf: Uint8Array): Promise<boolean | undefined> =>
    findImages(await PDFDocument.load(pdf))[0]?.slimmable

  it('accepts an ICC-based RGB image (/N 3) and reports 3 components', async () => {
    const doc = await PDFDocument.load(await makePdfWithIccImage(await photoJpeg(300, 300), 3))
    expect(findImages(doc)[0]?.slimmable).toBe(true)
    expect(findImages(doc)[0]?.colorComponents).toBe(3)
  })

  it('accepts an ICC-based gray image (/N 1) and reports 1 component', async () => {
    const doc = await PDFDocument.load(await makePdfWithIccImage(await grayJpeg(300, 300), 1))
    expect(findImages(doc)[0]?.slimmable).toBe(true)
    expect(findImages(doc)[0]?.colorComponents).toBe(1)
  })

  it('rejects ICC-based CMYK (/N 4) and any other component count', async () => {
    expect(await slimmable(await makePdfWithIccImage(await photoJpeg(300, 300), 4))).toBe(false)
    expect(await slimmable(await makePdfWithIccImage(await photoJpeg(300, 300), 2))).toBe(false)
  })

  it('rejects an ICC colour space with no usable profile stream or /N', async () => {
    const noProfile = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      dict.set(PDFName.of('ColorSpace'), doc.context.obj([PDFName.of('ICCBased'), null]))
    })
    expect(await slimmable(noProfile)).toBe(false)
    const noN = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      const profile = doc.context.stream(new Uint8Array(8), {})
      dict.set(
        PDFName.of('ColorSpace'),
        doc.context.obj([PDFName.of('ICCBased'), doc.context.register(profile)]),
      )
    })
    expect(await slimmable(noN)).toBe(false)
  })

  it('rejects Indexed, Separation, Lab and Cal colour spaces', async () => {
    const spaces: ((doc: PDFDocument) => PDFArray)[] = [
      (doc) =>
        doc.context.obj([
          PDFName.of('Indexed'),
          PDFName.of('DeviceRGB'),
          1,
          PDFHexString.of('000000ffffff'),
        ]),
      (doc) =>
        doc.context.obj([
          PDFName.of('Separation'),
          PDFName.of('Spot'),
          PDFName.of('DeviceRGB'),
          null,
        ]),
      (doc) => doc.context.obj([PDFName.of('Lab'), {}]),
      (doc) => doc.context.obj([PDFName.of('CalRGB'), {}]),
    ]
    for (const make of spaces) {
      const pdf = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
        dict.set(PDFName.of('ColorSpace'), make(doc))
      })
      expect(await slimmable(pdf)).toBe(false)
    }
  })

  it('rejects an ICC image with decode parameters', async () => {
    const pdf = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict, doc) => {
      const profile = doc.context.stream(new Uint8Array(8), { N: 3 })
      dict.set(
        PDFName.of('ColorSpace'),
        doc.context.obj([PDFName.of('ICCBased'), doc.context.register(profile)]),
      )
      dict.set(PDFName.of('DecodeParms'), doc.context.obj({ ColorTransform: 0 }))
    })
    expect(await slimmable(pdf)).toBe(false)
  })

  it('rejects an image whose declared bit depth is not 8', async () => {
    const pdf = await makePdfWithEditedImage(await photoJpeg(300, 300), (dict) => {
      dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(16))
    })
    expect(await slimmable(pdf)).toBe(false)
  })
})

describe('hasSignature', () => {
  it('detects a signed PDF (SigFlags) and clears a plain one', async () => {
    expect(hasSignature(await PDFDocument.load(await makeSignedPdf(await bigJpeg(200, 200))))).toBe(
      true,
    )
    expect(hasSignature(await PDFDocument.load(await makeTextPdf()))).toBe(false)
  })
})
