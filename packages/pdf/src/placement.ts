/**
 * Where each page image is drawn, and so how many pixels per inch it really has.
 *
 * {@link measurePlacements} walks every page's content stream (and the form XObjects it draws), tracking the
 * graphics state's `q`/`Q`/`cm`, and records the size each image XObject is drawn at. An image's effective
 * resolution is its pixel size over its drawn size in inches; with several drawings the lowest counts.
 *
 * When a placement cannot be measured — the image is never drawn, or a page that reaches it has a content
 * stream we cannot read (unsupported filter or decode parameters, over the size cap, malformed) — the image is
 * assumed to fill its page's CropBox, so the readability limit errs on the side of keeping pixels.
 *
 * The input is untrusted: work and memory are bounded (stream size, form depth, form invocations, bytes
 * scanned per page), nothing here throws, and the document is never modified.
 */
import { inflateSync } from 'node:zlib'
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  type PDFDocument,
  type PDFObject,
} from 'pdf-lib'
import { ContentStreamError, scanOperators } from './content-stream'
import type { Operand } from './content-stream'
import type { PdfImage } from './pdf-images'

/** How an image's resolution was determined. */
export type PlacementKind = 'measured' | 'assumed-full-page'

/** An image's effective resolution and how it was determined. */
export interface ImagePlacement {
  /** Pixels per inch where the image is displayed (the lowest across its drawings). */
  readonly ppi: number
  readonly placement: PlacementKind
}

/** Largest content stream accepted after decompression. */
export const MAX_CONTENT_BYTES = 32 * 1024 * 1024
/** Form XObject nesting limit. */
export const MAX_FORM_DEPTH = 8
/** Form XObject invocations walked per page. */
export const MAX_FORM_CALLS = 10_000
/** Content bytes tokenized per page across the page and every form invocation. */
const MAX_PAGE_SCAN_BYTES = 128 * 1024 * 1024
const MAX_GRAPHICS_STATE_DEPTH = 4096
const DEFAULT_PAGE_POINTS = { width: 612, height: 792 }

type Matrix = readonly [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** `m × n` in the PDF row-vector convention (apply `m` first, then `n`). */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ]
}

/** A page whose content could not be read faithfully; its images fall back to the full-page assumption. */
class UnreadablePage extends Error {}

interface PageGeometry {
  /** Page size in inches (CropBox, scaled by UserUnit). */
  readonly widthIn: number
  readonly heightIn: number
  /** The page's UserUnit (default 1): points per user-space unit is `72 * unit / 72` inches. */
  readonly unit: number
}

/** Effective ppi of a `width × height` pixel image shown at `widthIn × heightIn` inches. */
function ppiOf(pixelWidth: number, pixelHeight: number, widthIn: number, heightIn: number): number {
  return Math.min(pixelWidth / widthIn, pixelHeight / heightIn)
}

/** Effective ppi if the image filled a page: shorter side to shorter side, longer to longer. */
function fullPagePpi(image: PdfImage, page: PageGeometry): number {
  const [pixelShort, pixelLong] = sorted(image.width, image.height)
  const [pageShort, pageLong] = sorted(page.widthIn, page.heightIn)
  return ppiOf(pixelShort, pixelLong, pageShort, pageLong)
}

function sorted(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a]
}

type PdfPage = ReturnType<PDFDocument['getPages']>[number]

function pageGeometry(page: PdfPage): PageGeometry {
  let width: number = DEFAULT_PAGE_POINTS.width
  let height: number = DEFAULT_PAGE_POINTS.height
  try {
    const box = page.getCropBox()
    if (Number.isFinite(box.width) && Number.isFinite(box.height)) {
      if (Math.abs(box.width) > 0 && Math.abs(box.height) > 0) {
        width = Math.abs(box.width)
        height = Math.abs(box.height)
      }
    }
  } catch {
    // keep the default size
  }
  const unit = userUnit(page.node)
  return { widthIn: (width * unit) / 72, heightIn: (height * unit) / 72, unit }
}

function userUnit(pageNode: PDFDict): number {
  const unit = pageNode.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber()
  return unit !== undefined && Number.isFinite(unit) && unit > 0 ? unit : 1
}

/** The stream's decoded bytes when it is unfiltered or a single FlateDecode without parameters. */
function decodeContent(stream: PDFRawStream): Uint8Array {
  const dict = stream.dict
  const parms = dict.lookup(PDFName.of('DecodeParms')) ?? dict.lookup(PDFName.of('DP'))
  if (parms !== undefined && parms !== PDFNull) throw new UnreadablePage('decode parameters')
  let filter: PDFObject | undefined =
    dict.lookup(PDFName.of('Filter')) ?? dict.lookup(PDFName.of('F'))
  if (filter instanceof PDFArray && filter.size() === 1) filter = filter.lookup(0)
  if (filter === undefined || filter === PDFNull) {
    if (stream.contents.length > MAX_CONTENT_BYTES) throw new UnreadablePage('stream too large')
    return stream.contents
  }
  if (filter !== PDFName.of('FlateDecode')) throw new UnreadablePage('unsupported filter')
  try {
    return inflateSync(stream.contents, { maxOutputLength: MAX_CONTENT_BYTES })
  } catch {
    throw new UnreadablePage('stream did not inflate within the size cap')
  }
}

/** Concatenate a page's `/Contents` (one stream, or an array of them separated by whitespace). */
function pageContent(doc: PDFDocument, pageNode: PDFDict): Uint8Array {
  const contents = pageNode.lookup(PDFName.of('Contents'))
  if (contents === undefined || contents === PDFNull) return new Uint8Array(0)
  const parts: Uint8Array[] = []
  let total = 0
  const add = (object: PDFObject | undefined): void => {
    const stream = object instanceof PDFRef ? doc.context.lookup(object) : object
    if (!(stream instanceof PDFRawStream)) throw new UnreadablePage('content is not a stream')
    const bytes = decodeContent(stream)
    total += bytes.length + 1
    if (total > MAX_CONTENT_BYTES) throw new UnreadablePage('content too large')
    parts.push(bytes, new Uint8Array([32]))
  }
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i += 1) add(contents.get(i))
  } else {
    add(pageNode.get(PDFName.of('Contents')))
  }
  return Buffer.concat(parts)
}

interface XObjectEntry {
  readonly tag: string
  readonly stream: PDFRawStream
  readonly kind: 'image' | 'form'
}

function classify(doc: PDFDocument, entry: PDFObject | undefined): XObjectEntry | undefined {
  if (!(entry instanceof PDFRef)) return undefined
  const stream = doc.context.lookup(entry)
  if (!(stream instanceof PDFRawStream)) return undefined
  const subtype = stream.dict.lookup(PDFName.of('Subtype'))
  if (subtype === PDFName.of('Image')) return { tag: entry.tag, stream, kind: 'image' }
  if (subtype === PDFName.of('Form')) return { tag: entry.tag, stream, kind: 'form' }
  return undefined
}

/** Look up `/Name` in the resources' `/XObject` dictionary. */
function lookupXObject(
  doc: PDFDocument,
  resources: PDFDict | undefined,
  name: string,
): XObjectEntry | undefined {
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  return classify(doc, xobjects?.get(PDFName.of(name)))
}

function formMatrix(dict: PDFDict): Matrix {
  const array = dict.lookupMaybe(PDFName.of('Matrix'), PDFArray)
  if (array === undefined || array.size() !== 6) return IDENTITY
  const values: number[] = []
  for (let i = 0; i < 6; i += 1) {
    const value = array.lookupMaybe(i, PDFNumber)?.asNumber()
    if (value === undefined || !Number.isFinite(value)) return IDENTITY
    values.push(value)
  }
  return values as unknown as Matrix
}

/** Every image XObject reachable from `resources`, through forms, depth-capped. */
function reachableImages(
  doc: PDFDocument,
  resources: PDFDict | undefined,
  depth: number,
  visitedForms: Set<string>,
  out: Set<string>,
): void {
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  if (xobjects === undefined) return
  for (const [, value] of xobjects.entries()) {
    const entry = classify(doc, value)
    if (entry === undefined) continue
    if (entry.kind === 'image') {
      out.add(entry.tag)
    } else if (depth < MAX_FORM_DEPTH && !visitedForms.has(entry.tag)) {
      visitedForms.add(entry.tag)
      const own = entry.stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict)
      reachableImages(doc, own ?? resources, depth + 1, visitedForms, out)
    }
  }
}

function numbers6(operands: readonly Operand[], count: number): Matrix | undefined {
  if (count !== 6 || operands.length !== 6) return undefined
  for (const value of operands) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  }
  return operands as unknown as Matrix
}

/** Walks one page's content (and the forms it draws), recording the lowest measured ppi per image. */
class PageWalker {
  readonly measured = new Map<string, number>()
  private formCalls = 0
  private scannedBytes = 0

  constructor(
    private readonly doc: PDFDocument,
    private readonly imagesByTag: ReadonlyMap<string, PdfImage>,
    private readonly page: PageGeometry,
  ) {}

  walk(bytes: Uint8Array, start: Matrix, resources: PDFDict | undefined, depth: number): void {
    this.scannedBytes += bytes.length
    if (this.scannedBytes > MAX_PAGE_SCAN_BYTES) throw new UnreadablePage('page too large to scan')
    let ctm = start
    const stack: Matrix[] = []
    try {
      for (const { operator, operands, operandCount } of scanOperators(bytes)) {
        if (operator === 'q') {
          if (stack.length >= MAX_GRAPHICS_STATE_DEPTH)
            throw new UnreadablePage('state nested too deep')
          stack.push(ctm)
        } else if (operator === 'Q') {
          ctm = stack.pop() ?? ctm
        } else if (operator === 'cm') {
          const matrix = numbers6(operands, operandCount)
          if (matrix !== undefined) ctm = multiply(matrix, ctm)
        } else if (operator === 'Do') {
          const operand = operands[operands.length - 1]
          if (typeof operand === 'object' && operand !== null) {
            this.draw(operand.name, ctm, resources, depth)
          }
        }
      }
    } catch (error) {
      if (error instanceof ContentStreamError) throw new UnreadablePage(error.message)
      throw error
    }
  }

  private draw(name: string, ctm: Matrix, resources: PDFDict | undefined, depth: number): void {
    const entry = lookupXObject(this.doc, resources, name)
    if (entry === undefined) return
    if (entry.kind === 'image') {
      this.record(entry.tag, ctm)
      return
    }
    if (depth >= MAX_FORM_DEPTH) throw new UnreadablePage('forms nested too deep')
    this.formCalls += 1
    if (this.formCalls > MAX_FORM_CALLS) throw new UnreadablePage('too many form invocations')
    const own = entry.stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict)
    this.walk(
      decodeContent(entry.stream),
      multiply(formMatrix(entry.stream.dict), ctm),
      own ?? resources,
      depth + 1,
    )
  }

  private record(tag: string, ctm: Matrix): void {
    const image = this.imagesByTag.get(tag)
    if (image === undefined) return
    const widthIn = (Math.hypot(ctm[0], ctm[1]) * this.page.unit) / 72
    const heightIn = (Math.hypot(ctm[2], ctm[3]) * this.page.unit) / 72
    if (!(widthIn > 0 && heightIn > 0) || !Number.isFinite(widthIn + heightIn)) return
    const ppi = ppiOf(image.width, image.height, widthIn, heightIn)
    const known = this.measured.get(tag)
    if (Number.isFinite(ppi) && ppi > 0 && (known === undefined || ppi < known)) {
      this.measured.set(tag, ppi)
    }
  }
}

function setLower(map: Map<string, number>, tag: string, ppi: number): void {
  const known = map.get(tag)
  if (known === undefined || ppi < known) map.set(tag, ppi)
}

/**
 * The effective resolution of every image with a known pixel size, keyed by the image's indirect-reference
 * tag. Never throws; an image with no entry (a document with no pages) has no readability limit.
 */
export function measurePlacements(
  doc: PDFDocument,
  images: readonly PdfImage[],
): Map<string, ImagePlacement> {
  const imagesByTag = new Map<string, PdfImage>()
  for (const image of images) {
    if (image.width > 0 && image.height > 0) imagesByTag.set(image.ref.tag, image)
  }
  const measured = new Map<string, number>() // lowest drawn ppi
  const unreadable = new Map<string, number>() // full-page ppi from pages we could not read
  const undrawn = new Map<string, number>() // full-page ppi from pages that reach the image without drawing it
  const found = new Set<string>()
  let largest: PageGeometry | undefined

  let pages: PdfPage[]
  try {
    pages = doc.getPages()
  } catch {
    pages = []
  }
  for (const page of pages) {
    try {
      const geometry = pageGeometry(page)
      if (
        largest === undefined ||
        geometry.widthIn * geometry.heightIn > largest.widthIn * largest.heightIn
      ) {
        largest = geometry
      }
      const resources = page.node.Resources()
      const reach = new Set<string>()
      reachableImages(doc, resources, 0, new Set(), reach)
      const walker = new PageWalker(doc, imagesByTag, geometry)
      let readable = true
      try {
        walker.walk(pageContent(doc, page.node), IDENTITY, resources, 0)
      } catch {
        readable = false
      }
      for (const [tag, ppi] of walker.measured) setLower(measured, tag, ppi)
      for (const tag of reach) {
        const image = imagesByTag.get(tag)
        if (image === undefined) continue
        found.add(tag)
        const assumed = fullPagePpi(image, geometry)
        if (!readable) setLower(unreadable, tag, assumed)
        else if (!walker.measured.has(tag)) setLower(undrawn, tag, assumed)
      }
    } catch {
      // a page that cannot even be described is skipped; its images fall back below
    }
  }

  const result = new Map<string, ImagePlacement>()
  for (const [tag, image] of imagesByTag) {
    const drawn = measured.get(tag)
    const assumed = lowest(unreadable.get(tag), drawn === undefined ? undrawn.get(tag) : undefined)
    if (drawn !== undefined && (assumed === undefined || drawn <= assumed)) {
      result.set(tag, { ppi: drawn, placement: 'measured' })
      continue
    }
    if (assumed !== undefined) {
      result.set(tag, { ppi: assumed, placement: 'assumed-full-page' })
    } else if (!found.has(tag) && largest !== undefined) {
      result.set(tag, { ppi: fullPagePpi(image, largest), placement: 'assumed-full-page' })
    }
  }
  return result
}

function lowest(...values: (number | undefined)[]): number | undefined {
  let best: number | undefined
  for (const value of values)
    if (value !== undefined && (best === undefined || value < best)) best = value
  return best
}
