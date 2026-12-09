/**
 * Low-level pdf-lib helpers for finding, describing, and replacing embedded image XObjects, plus signature
 * detection. The pdf-lib object-model details live here so the adapter/levers stay readable.
 */
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  type PDFDocument,
  type PDFRef,
} from 'pdf-lib'

/** One embedded image: its indirect ref, its stream, the encoded byte size it occupies, and dimensions. */
export interface PdfImage {
  readonly ref: PDFRef
  readonly stream: PDFRawStream
  /** Encoded bytes the image contributes to the file. */
  readonly bytes: number
  readonly width: number
  readonly height: number
  /**
   * Safe to re-encode: a single-filter DCTDecode (JPEG) image in a Device gray/RGB or ICC-based gray/RGB
   * colorspace with no decode parameters, soft-mask, color-key mask, or `/Decode` remap. Anything else is
   * left untouched — re-encoding it would risk silent corruption (lost transparency, inverted colors,
   * colorspace shift).
   */
  readonly slimmable: boolean
  /**
   * Colour components the image's `/ColorSpace` declares (1 gray, 3 RGB), or `undefined` for a colorspace
   * that is not supported. A re-encode must produce exactly this many channels, because the dictionary's
   * `/ColorSpace` is kept as it is.
   */
  readonly colorComponents: 1 | 3 | undefined
}

/** Every image XObject in the document. */
export function findImages(doc: PDFDocument): PdfImage[] {
  const images: PdfImage[] = []
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue
    if (obj.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue
    images.push({
      ref,
      stream: obj,
      bytes: obj.contents.length,
      width: numberEntry(obj, 'Width'),
      height: numberEntry(obj, 'Height'),
      slimmable: isSimplySlimmable(obj),
      colorComponents: supportedColorComponents(obj.dict),
    })
  }
  return images
}

/** Total encoded bytes across all embedded images. */
export function imageByteTotal(doc: PDFDocument): number {
  let total = 0
  for (const image of findImages(doc)) total += image.bytes
  return total
}

/**
 * Replace an image XObject in place with new JPEG (DCTDecode) bytes — the pattern proven by the capability
 * probe. Clones the original dict (preserving unrelated keys) and fixes dimensions/length. `/ColorSpace`
 * is deliberately left exactly as it was (for an ICC-based image, the same profile stream object): the new
 * JPEG carries the same channels, so the samples keep their meaning. Only called on
 * {@link PdfImage.slimmable} images, so there is no live SMask/Mask/Decode to worry about; we drop those keys
 * defensively anyway.
 */
export function replaceImageWithJpeg(
  doc: PDFDocument,
  image: PdfImage,
  jpegBytes: Uint8Array,
  width: number,
  height: number,
): void {
  const dict = image.stream.dict.clone(doc.context)
  dict.set(PDFName.of('Width'), PDFNumber.of(width))
  dict.set(PDFName.of('Height'), PDFNumber.of(height))
  dict.set(PDFName.of('Length'), PDFNumber.of(jpegBytes.length))
  dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8))
  dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'))
  dict.delete(PDFName.of('SMask'))
  dict.delete(PDFName.of('DecodeParms'))
  dict.delete(PDFName.of('Decode'))
  doc.context.assign(image.ref, PDFRawStream.of(dict, jpegBytes))
}

/**
 * Does the document carry a digital signature? Fail-safe (refuse when unsure): the AcroForm `SigFlags`
 * SignaturesExist bit, OR any AcroForm field of type `/Sig` (some producers omit `SigFlags`), OR a
 * certification `/Perms` entry. A re-save invalidates all of these, so the adapter refuses unless `allowSigned`.
 */
export function hasSignature(doc: PDFDocument): boolean {
  // lookupMaybe (not lookup(key, type)) — the two-arg lookup THROWS when the key is absent.
  const acroForm = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  if (acroForm) {
    const sigFlags = acroForm.lookupMaybe(PDFName.of('SigFlags'), PDFNumber)
    if (sigFlags && (sigFlags.asNumber() & 1) !== 0) return true // SignaturesExist
    const fields = acroForm.lookupMaybe(PDFName.of('Fields'), PDFArray)
    if (fields && fieldsContainSignature(fields, 0, new Set())) return true
  }
  return doc.catalog.lookupMaybe(PDFName.of('Perms'), PDFDict) !== undefined
}

/**
 * Recursively scan AcroForm fields (and their `/Kids`) for a signature field. Each field is checked once
 * (`seen`), so a field tree that lists the same child many times costs one visit per distinct field rather
 * than one per path; the depth cap stops a deep chain from exhausting the stack.
 */
function fieldsContainSignature(fields: PDFArray, depth: number, seen: Set<PDFDict>): boolean {
  if (depth > 50) return false
  for (let i = 0; i < fields.size(); i += 1) {
    const field = fields.lookupMaybe(i, PDFDict)
    if (!field || seen.has(field)) continue
    seen.add(field)
    if (field.lookup(PDFName.of('FT')) === PDFName.of('Sig')) return true
    const kids = field.lookupMaybe(PDFName.of('Kids'), PDFArray)
    if (kids && fieldsContainSignature(kids, depth + 1, seen)) return true
  }
  return false
}

function numberEntry(stream: PDFRawStream, key: string): number {
  const value = stream.dict.lookup(PDFName.of(key))
  return value instanceof PDFNumber ? value.asNumber() : 0
}

/**
 * True only for images we can faithfully round-trip: a single-filter DCTDecode stream with no decode
 * parameters, a supported gray/RGB colorspace (see {@link supportedColorComponents}), and no soft-mask /
 * color-key mask / `/Decode` remap. Chained filters, other colorspaces, and masked or decode-remapped images
 * are all excluded.
 */
function isSimplySlimmable(stream: PDFRawStream): boolean {
  const dict = stream.dict
  if (!isSingleDctFilter(dict.lookup(PDFName.of('Filter')))) return false
  if (!hasNoDecodeParms(dict.lookup(PDFName.of('DecodeParms')))) return false
  if (supportedColorComponents(dict) === undefined) return false
  return (
    dict.lookup(PDFName.of('SMask')) === undefined &&
    dict.lookup(PDFName.of('Mask')) === undefined &&
    dict.lookup(PDFName.of('Decode')) === undefined
  )
}

/**
 * The component count (1 gray, 3 RGB) of the image's colorspace when it is one we can re-encode without
 * changing what the samples mean, else `undefined`. Supported: the names `/DeviceGray` and `/DeviceRGB`, and
 * `[ /ICCBased stream ]` whose stream declares `/N 1` or `/N 3` (the profile itself is never parsed or
 * touched — the colorspace entry is kept as is). Samples must be 8-bit when `/BitsPerComponent` is given.
 * Left alone: ICC `/N 4` (CMYK), Indexed, Separation, DeviceN, Lab, CalRGB/CalGray and anything else.
 */
function supportedColorComponents(dict: PDFDict): 1 | 3 | undefined {
  const bits = dict.lookup(PDFName.of('BitsPerComponent'))
  if (bits !== undefined && !(bits instanceof PDFNumber && bits.asNumber() === 8)) return undefined
  const cs = dict.lookup(PDFName.of('ColorSpace'))
  if (cs === PDFName.of('DeviceGray')) return 1
  if (cs === PDFName.of('DeviceRGB')) return 3
  if (!(cs instanceof PDFArray) || cs.size() !== 2) return undefined
  if (cs.lookup(0) !== PDFName.of('ICCBased')) return undefined
  const profile = cs.lookup(1)
  if (!(profile instanceof PDFStream)) return undefined
  const n = profile.dict.lookup(PDFName.of('N'))
  if (!(n instanceof PDFNumber)) return undefined
  return n.asNumber() === 1 ? 1 : n.asNumber() === 3 ? 3 : undefined
}

/**
 * One JPEG filter, in either form the PDF spec allows: the name `/DCTDecode`, or a one-element array
 * `[ /DCTDecode ]` (many PDF producers write the array form). A longer array is a filter chain — not handled.
 */
function isSingleDctFilter(filter: unknown): boolean {
  const dct = PDFName.of('DCTDecode')
  if (filter === dct) return true
  return filter instanceof PDFArray && filter.size() === 1 && filter.lookup(0) === dct
}

/**
 * No decode parameters: the entry is absent, `null`, or the one-element array `[ null ]` that pairs with an
 * array-form filter. A real parameters dictionary (for example `/ColorTransform`) changes how a viewer
 * decodes the JPEG, and the codec would not honour it, so such images are left untouched.
 */
function hasNoDecodeParms(parms: unknown): boolean {
  if (parms === undefined || parms === PDFNull) return true
  return parms instanceof PDFArray && parms.size() === 1 && parms.lookup(0) === PDFNull
}
