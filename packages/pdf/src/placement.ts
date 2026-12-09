/**
 * Where each page image is drawn, and so how many pixels per inch it really has.
 *
 * {@link measurePlacements} walks every page's content stream (and the form XObjects it draws), tracking the
 * graphics state's `q`/`Q`/`cm`, and records the size each image XObject is drawn at. An image's effective
 * resolution is its pixel size over its drawn size in inches; with several drawings the lowest counts.
 *
 * Every doubt resolves toward a LOWER resolution, because a too-high figure would silently let the readability
 * limit be bypassed while a too-low one only costs savings. When a placement cannot be measured — the image
 * is never drawn, or a page that reaches it cannot be read faithfully (unsupported filter or decode
 * parameters, a stream over the size cap, malformed content, a malformed `cm` or `Do`, an over-long name,
 * work over a budget) — the image is assumed to fill its page (the larger of MediaBox and CropBox). A page
 * whose own objects cannot be read at all gives every image in the document that page's full-page figure as
 * an extra candidate, since it might draw any of them.
 *
 * The input is untrusted: work and memory are bounded per page and per document (stream size, form depth,
 * form invocations, bytes scanned, graphics-state depth), decoded content is memoized per stream, nothing
 * from the content stream is interned into a global pool, and the document is never modified. The only throw
 * is the caller's cancellation.
 */
import { inflateSync } from 'node:zlib'
import { throwIfAborted } from '@onadiet/core'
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

/** An image's effective resolution and how it was determined. */
export interface ImagePlacement {
  /** Pixels per inch where the image is displayed (the lowest across its drawings). */
  readonly ppi: number
  readonly placement: 'measured' | 'assumed-full-page'
}

/** Work bounds. A page or the whole document that goes over is unreadable: its images fall back. */
export interface PlacementLimits {
  /** Content bytes tokenized across the document. */
  readonly documentScanBytes: number
  /** Form XObject invocations walked across the document. */
  readonly documentFormCalls: number
  /** Content bytes tokenized per page across the page and every form invocation. */
  readonly pageScanBytes: number
  /** Form XObject invocations walked per page. */
  readonly pageFormCalls: number
}

const DEFAULT_LIMITS: PlacementLimits = {
  documentScanBytes: 256 * 1024 * 1024,
  documentFormCalls: 100_000,
  pageScanBytes: 128 * 1024 * 1024,
  pageFormCalls: 10_000,
}

/** Options for {@link measurePlacements}. */
export interface MeasureOptions {
  /** Cancellation, checked before each page. */
  readonly signal?: AbortSignal
  /** Override the work bounds (tests use small ones). */
  readonly limits?: Partial<PlacementLimits>
}

/** Largest content stream accepted after decompression. */
export const MAX_CONTENT_BYTES = 32 * 1024 * 1024
/** Decoded content kept for reuse across pages; the memo is dropped when it would grow past this. */
const MAX_MEMO_BYTES = 128 * 1024 * 1024
/** Form XObject nesting limit. */
const MAX_FORM_DEPTH = 8
const MAX_GRAPHICS_STATE_DEPTH = 4096
/** The PDF limit on a name's length in bytes; a longer one is invalid. */
const MAX_NAME_LENGTH = 127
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
class UnreadablePage extends Error {
  override readonly name = 'UnreadablePage'
}

interface PageGeometry {
  /** Page size in inches (the larger of MediaBox and CropBox, scaled by UserUnit). */
  readonly widthIn: number
  readonly heightIn: number
  /** The page's UserUnit (default 1): inches per user-space unit is `unit / 72`. */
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

/** A page box's size in points, or `undefined` when it is unreadable or degenerate. */
function boxSize(read: () => { width: number; height: number }): [number, number] | undefined {
  try {
    const { width, height } = read()
    if (Number.isFinite(width) && Number.isFinite(height) && width !== 0 && height !== 0) {
      return [Math.abs(width), Math.abs(height)]
    }
  } catch {
    // pdf-lib throws a plain Error for a malformed box; treat the box as absent
  }
  return undefined
}

/** The page's size in points: the larger of MediaBox and CropBox per side (the lower-ppi reading). */
function pageBox(page: PdfPage): [number, number] {
  const boxes = [boxSize(() => page.getMediaBox()), boxSize(() => page.getCropBox())]
  let width = 0
  let height = 0
  for (const box of boxes) {
    if (box === undefined) continue
    width = Math.max(width, box[0])
    height = Math.max(height, box[1])
  }
  return width > 0 && height > 0
    ? [width, height]
    : [DEFAULT_PAGE_POINTS.width, DEFAULT_PAGE_POINTS.height]
}

function geometryOf(box: readonly [number, number], unit: number): PageGeometry {
  return { widthIn: (box[0] * unit) / 72, heightIn: (box[1] * unit) / 72, unit }
}

/** Throws a pdf-lib error when `/UserUnit` is present but not a number. */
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

interface XObjectEntry {
  readonly tag: string
  readonly stream: PDFRawStream
  readonly kind: 'image' | 'form'
}

function formMatrix(dict: PDFDict): Matrix {
  const array = dict.lookupMaybe(PDFName.of('Matrix'), PDFArray)
  if (array === undefined) return IDENTITY
  const values = []
  for (let i = 0; i < array.size(); i += 1) {
    values.push(array.lookupMaybe(i, PDFNumber)?.asNumber())
  }
  return matrixFrom(values, values.length) ?? failMatrix()
}

function failMatrix(): never {
  throw new UnreadablePage('malformed form matrix')
}

/** The six finite numbers of a `cm` (or a form `/Matrix`), or `undefined` for anything else. */
function matrixFrom(operands: readonly unknown[], count: number): Matrix | undefined {
  if (count !== 6 || operands.length !== 6) return undefined
  for (const value of operands) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  }
  return operands as unknown as Matrix
}

/** `own ?? inherited`: a form without its own `/Resources` uses the caller's. */
function formResources(form: PDFRawStream, inherited: PDFDict | undefined): PDFDict | undefined {
  return form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? inherited
}

/**
 * Reads and memoizes the document structure the walk needs: decoded content per stream, resource lookup
 * tables per resources dictionary, and the reachable images per page resources. Names are looked up as
 * plain strings against keys decoded here, so nothing from a content stream reaches pdf-lib's global name pool.
 */
class DocumentReader {
  private readonly decoded = new Map<PDFObject, Uint8Array | UnreadablePage>()
  private retained = 0
  private readonly tables = new WeakMap<PDFDict, ReadonlyMap<string, PDFObject>>()
  private readonly reach = new WeakMap<PDFDict, ReadonlySet<string>>()

  constructor(private readonly doc: PDFDocument) {}

  /** A form's decoded content. */
  form(stream: PDFRawStream): Uint8Array {
    return this.memo(stream, () => decodeContent(stream))
  }

  /** A page's `/Contents`: one stream, or an array of them separated by whitespace. */
  page(pageNode: PDFDict): Uint8Array {
    const raw = pageNode.get(PDFName.of('Contents'))
    const contents = raw instanceof PDFRef ? this.doc.context.lookup(raw) : raw
    if (contents === undefined || contents === PDFNull) return new Uint8Array(0)
    if (!(contents instanceof PDFArray)) return this.stream(contents)
    return this.memo(contents, () => {
      const parts: Uint8Array[] = []
      let total = 0
      for (let i = 0; i < contents.size(); i += 1) {
        const bytes = this.stream(contents.get(i))
        total += bytes.length + 1
        if (total > MAX_CONTENT_BYTES) throw new UnreadablePage('content too large')
        parts.push(bytes, new Uint8Array([32]))
      }
      return Buffer.concat(parts)
    })
  }

  private stream(object: PDFObject | undefined): Uint8Array {
    const stream = object instanceof PDFRef ? this.doc.context.lookup(object) : object
    if (!(stream instanceof PDFRawStream)) throw new UnreadablePage('content is not a stream')
    return this.form(stream)
  }

  private memo(key: PDFObject, produce: () => Uint8Array): Uint8Array {
    const hit = this.decoded.get(key)
    if (hit instanceof UnreadablePage) throw hit
    if (hit !== undefined) return hit
    try {
      const bytes = produce()
      if (this.retained + bytes.length > MAX_MEMO_BYTES) {
        this.decoded.clear()
        this.retained = 0
      }
      this.decoded.set(key, bytes)
      this.retained += bytes.length
      return bytes
    } catch (error) {
      if (error instanceof UnreadablePage) this.decoded.set(key, error)
      throw error
    }
  }

  /** The `/XObject` entries of `resources` by decoded name. Throws a pdf-lib error when `/XObject` is malformed. */
  private table(resources: PDFDict | undefined): ReadonlyMap<string, PDFObject> {
    if (resources === undefined) return new Map()
    let table = this.tables.get(resources)
    if (table === undefined) {
      const entries = new Map<string, PDFObject>()
      const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
      for (const [key, value] of xobjects?.entries() ?? []) entries.set(key.decodeText(), value)
      table = entries
      this.tables.set(resources, table)
    }
    return table
  }

  private classify(entry: PDFObject | undefined): XObjectEntry | undefined {
    if (!(entry instanceof PDFRef)) return undefined
    const stream = this.doc.context.lookup(entry)
    if (!(stream instanceof PDFRawStream)) return undefined
    const subtype = stream.dict.lookup(PDFName.of('Subtype'))
    if (subtype === PDFName.of('Image')) return { tag: entry.tag, stream, kind: 'image' }
    if (subtype === PDFName.of('Form')) return { tag: entry.tag, stream, kind: 'form' }
    return undefined
  }

  /** Look up `name` (already decoded) in the resources' `/XObject` dictionary. */
  xobject(resources: PDFDict | undefined, name: string): XObjectEntry | undefined {
    return this.classify(this.table(resources).get(name))
  }

  /** Every image XObject reachable from a page's `resources`, through forms, depth-capped. */
  reachableImages(resources: PDFDict | undefined): ReadonlySet<string> {
    if (resources === undefined) return new Set()
    let images = this.reach.get(resources)
    if (images === undefined) {
      const out = new Set<string>()
      this.collect(resources, 0, new Set(), out)
      images = out
      this.reach.set(resources, images)
    }
    return images
  }

  private collect(
    resources: PDFDict | undefined,
    depth: number,
    visitedForms: Set<string>,
    out: Set<string>,
  ): void {
    for (const value of this.table(resources).values()) {
      const entry = this.classify(value)
      if (entry === undefined) continue
      if (entry.kind === 'image') {
        out.add(entry.tag)
      } else if (depth < MAX_FORM_DEPTH && !visitedForms.has(entry.tag)) {
        visitedForms.add(entry.tag)
        this.collect(formResources(entry.stream, resources), depth + 1, visitedForms, out)
      }
    }
  }
}

/** A running count of work against a limit; once over, every further charge throws. */
class Meter {
  private scanned = 0
  private calls = 0

  constructor(
    private readonly maxScanBytes: number,
    private readonly maxFormCalls: number,
  ) {}

  get exhausted(): boolean {
    return this.scanned > this.maxScanBytes || this.calls > this.maxFormCalls
  }

  scan(bytes: number): void {
    this.scanned += bytes
    this.check()
  }

  formCall(): void {
    this.calls += 1
    this.check()
  }

  private check(): void {
    if (this.exhausted) throw new UnreadablePage('over the work budget')
  }
}

/** Walks one page's content (and the forms it draws), recording the lowest measured ppi per image. */
class PageWalker {
  readonly measured = new Map<string, number>()

  constructor(
    private readonly reader: DocumentReader,
    private readonly imagesByTag: ReadonlyMap<string, PdfImage>,
    private readonly page: PageGeometry,
    private readonly meters: readonly Meter[],
  ) {}

  walk(bytes: Uint8Array, start: Matrix, resources: PDFDict | undefined, depth: number): void {
    for (const meter of this.meters) meter.scan(bytes.length)
    let ctm = start
    const stack: Matrix[] = []
    for (const { operator, operands, operandCount } of scanOperators(bytes)) {
      if (operator === 'q') {
        if (stack.length >= MAX_GRAPHICS_STATE_DEPTH) {
          throw new UnreadablePage('state nested too deep')
        }
        stack.push(ctm)
      } else if (operator === 'Q') {
        ctm = stack.pop() ?? ctm
      } else if (operator === 'cm') {
        const matrix = matrixFrom(operands, operandCount)
        if (matrix === undefined) throw new UnreadablePage('malformed cm')
        ctm = multiply(matrix, ctm)
      } else if (operator === 'Do') {
        const operand = operands[0]
        if (operandCount !== 1 || !isName(operand)) throw new UnreadablePage('malformed Do')
        this.draw(operand.name, ctm, resources, depth)
      }
    }
  }

  private draw(name: string, ctm: Matrix, resources: PDFDict | undefined, depth: number): void {
    if (name.length > MAX_NAME_LENGTH) throw new UnreadablePage('name too long')
    const entry = this.reader.xobject(resources, name)
    if (entry === undefined) return
    if (entry.kind === 'image') {
      this.record(entry.tag, ctm)
      return
    }
    if (depth >= MAX_FORM_DEPTH) throw new UnreadablePage('forms nested too deep')
    for (const meter of this.meters) meter.formCall()
    this.walk(
      this.reader.form(entry.stream),
      multiply(formMatrix(entry.stream.dict), ctm),
      formResources(entry.stream, resources),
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

function isName(operand: Operand | undefined): operand is { readonly name: string } {
  return typeof operand === 'object' && operand !== null
}

function setLower(map: Map<string, number>, tag: string, ppi: number): void {
  const known = map.get(tag)
  if (known === undefined || ppi < known) map.set(tag, ppi)
}

function lowest(...values: (number | undefined)[]): number | undefined {
  let best: number | undefined
  for (const value of values) {
    if (value !== undefined && (best === undefined || value < best)) best = value
  }
  return best
}

/** What was learned about one image across the document; the input to {@link resolvePlacement}. */
export interface PlacementEvidence {
  /** Lowest ppi measured at a drawing. */
  readonly drawn: number | undefined
  /** Lowest full-page ppi from pages that could not be read faithfully (or might hide a drawing). */
  readonly unreadable: number | undefined
  /** Lowest full-page ppi from readable pages that reach the image without drawing it. */
  readonly undrawn: number | undefined
  /** Some page reaches the image through its resources. */
  readonly found: boolean
  /** Full-page ppi on the document's largest page, used when no page reaches the image. */
  readonly largestPage: number | undefined
}

/**
 * The image's final placement: the lowest candidate wins, so a doubt never raises the figure. A measured
 * figure counts alongside the unreadable-page fallback; the undrawn fallback only applies when nothing was
 * measured. An image no page reaches takes the largest page's figure. `undefined` when there is no evidence
 * at all (a document with no pages).
 */
export function resolvePlacement(evidence: PlacementEvidence): ImagePlacement | undefined {
  const { drawn, found, largestPage } = evidence
  const assumed = lowest(evidence.unreadable, drawn === undefined ? evidence.undrawn : undefined)
  if (drawn !== undefined && (assumed === undefined || drawn <= assumed)) {
    return { ppi: drawn, placement: 'measured' }
  }
  if (assumed !== undefined) return { ppi: assumed, placement: 'assumed-full-page' }
  if (!found && largestPage !== undefined) {
    return { ppi: largestPage, placement: 'assumed-full-page' }
  }
  return undefined
}

/**
 * The effective resolution of every image with a known pixel size, keyed by the image's indirect-reference
 * tag. An image with no entry (a document with no pages) has no placement; the caller decides what that
 * means. Throws only the abort error when `options.signal` fires.
 */
export function measurePlacements(
  doc: PDFDocument,
  images: readonly PdfImage[],
  options: MeasureOptions = {},
): Map<string, ImagePlacement> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const imagesByTag = new Map<string, PdfImage>()
  for (const image of images) {
    if (image.width > 0 && image.height > 0) imagesByTag.set(image.ref.tag, image)
  }
  const reader = new DocumentReader(doc)
  const documentMeter = new Meter(limits.documentScanBytes, limits.documentFormCalls)
  const measured = new Map<string, number>() // lowest drawn ppi
  const unreadable = new Map<string, number>() // full-page ppi from pages we could not read
  const undrawn = new Map<string, number>() // full-page ppi from pages that reach the image without drawing it
  const found = new Set<string>()
  const poisoned: PageGeometry[] = [] // pages whose own objects could not be read
  let largest: PageGeometry | undefined
  const noteSize = (geometry: PageGeometry): void => {
    if (
      largest === undefined ||
      geometry.widthIn * geometry.heightIn > largest.widthIn * largest.heightIn
    ) {
      largest = geometry
    }
  }

  let pages: PdfPage[]
  try {
    pages = doc.getPages()
  } catch {
    pages = [] // a malformed page tree: pdf-lib throws a plain Error
  }
  for (const page of pages) {
    throwIfAborted(options.signal)
    const box = pageBox(page)
    noteSize(geometryOf(box, 1))
    let walker: PageWalker | undefined
    try {
      const geometry = geometryOf(box, userUnit(page.node))
      noteSize(geometry)
      const resources = page.node.Resources()
      const reach = reader.reachableImages(resources)
      const pageWalker = new PageWalker(reader, imagesByTag, geometry, [
        new Meter(limits.pageScanBytes, limits.pageFormCalls),
        documentMeter,
      ])
      walker = pageWalker
      let readable = !documentMeter.exhausted
      if (readable) {
        try {
          pageWalker.walk(reader.page(page.node), IDENTITY, resources, 0)
        } catch (error) {
          // Only this module's own "cannot read faithfully" errors; anything else is a bug or a pdf-lib
          // failure and is handled by the page-level catch below.
          if (!(error instanceof UnreadablePage || error instanceof ContentStreamError)) throw error
          readable = false
        }
      }
      for (const tag of reach) {
        const image = imagesByTag.get(tag)
        if (image === undefined) continue
        found.add(tag)
        const assumed = fullPagePpi(image, geometry)
        if (!readable) setLower(unreadable, tag, assumed)
        else if (!pageWalker.measured.has(tag)) setLower(undrawn, tag, assumed)
      }
    } catch {
      // Reading the page's own objects failed (pdf-lib throws on a wrong-typed /UserUnit, /XObject, form
      // /Resources, ...). The page may still draw any image, so each one gets this page's full-page figure.
      poisoned.push(geometryOf(box, 1))
    } finally {
      for (const [tag, ppi] of walker?.measured ?? []) setLower(measured, tag, ppi)
    }
  }

  const result = new Map<string, ImagePlacement>()
  for (const [tag, image] of imagesByTag) {
    for (const geometry of poisoned) setLower(unreadable, tag, fullPagePpi(image, geometry))
    const placement = resolvePlacement({
      drawn: measured.get(tag),
      unreadable: unreadable.get(tag),
      undrawn: undrawn.get(tag),
      found: found.has(tag),
      largestPage: largest === undefined ? undefined : fullPagePpi(image, largest),
    })
    if (placement !== undefined) result.set(tag, placement)
  }
  return result
}
