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
 * whose own objects cannot be read at all gives every image in the document one extra candidate: the full-page
 * figure on the envelope of those pages. The caller treats an assumed placement as unknown (no downscaling
 * under a readability minimum).
 *
 * The page tree is walked here, iteratively, with a visited set, a depth cap and a page cap: a node reached
 * twice (a shared subtree or a cycle), a cap hit, or a malformed node ends measurement and every image is
 * assumed. Inherited `/Resources`, `/MediaBox` and `/CropBox` come down the walked path; `/UserUnit` is read
 * from the page itself (it is not inheritable).
 *
 * The input is untrusted: all work is metered against document-wide budgets — content bytes scanned
 * (including every inflate attempt and the bytes it produces), form invocations, and structural units (page-tree nodes, resource
 * entries, reachable-set iterations, per-page fallback applications, array entries) — and per-page budgets
 * for content. Once the document budget is spent, measurement stops and every image is assumed. Decoded
 * content (up to a bound) and resource tables are memoized, nothing from a content stream is interned into a global pool,
 * and the document is never modified. The only throw is the caller's cancellation.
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
import type { NameOperand, Operand } from './content-stream'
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
  /** Structural units across the document: page-tree nodes, resource entries, set iterations, array entries. */
  readonly documentWork: number
  /** Content bytes tokenized per page across the page and every form invocation. */
  readonly pageScanBytes: number
  /** Form XObject invocations walked per page. */
  readonly pageFormCalls: number
  /** Leaf pages walked; a larger page tree is unmeasured. */
  readonly maxPages: number
  /** Page-tree depth; a deeper tree is unmeasured. */
  readonly maxTreeDepth: number
}

const DEFAULT_LIMITS: PlacementLimits = {
  documentScanBytes: 256 * 1024 * 1024,
  documentFormCalls: 100_000,
  documentWork: 5_000_000,
  pageScanBytes: 128 * 1024 * 1024,
  pageFormCalls: 10_000,
  maxPages: 10_000,
  maxTreeDepth: 32,
}

/** Options for {@link measurePlacements}. */
export interface MeasureOptions {
  /** Cancellation, checked before each page and inside every long loop. */
  readonly signal?: AbortSignal
  /** Override the work bounds (tests use small ones). */
  readonly limits?: Partial<PlacementLimits>
}

/** Largest content stream accepted after decompression. */
export const MAX_CONTENT_BYTES = 32 * 1024 * 1024
/** Decoded content kept for reuse across pages; the memo is dropped when it would grow past this. */
const MAX_MEMO_BYTES = 128 * 1024 * 1024
/** Charge for a failed inflate, per compressed byte (capped at the per-stream size cap). */
const FAILED_INFLATE_FACTOR = 64
/** Form XObject nesting limit. */
const MAX_FORM_DEPTH = 8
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

/**
 * Effective ppi if the image filled a page: shorter side to shorter side, longer to longer. Never
 * non-finite: a page so small that the ratio overflows gives 0 ("unknown", the lowest figure).
 */
function fullPagePpi(image: PdfImage, page: PageGeometry): number {
  const [pixelShort, pixelLong] = sorted(image.width, image.height)
  const [pageShort, pageLong] = sorted(page.widthIn, page.heightIn)
  const ppi = ppiOf(pixelShort, pixelLong, pageShort, pageLong)
  return Number.isFinite(ppi) ? ppi : 0
}

function sorted(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a]
}

/** A page box's size in points, or `undefined` when it is unreadable, degenerate or too small to invert. */
function boxSize(box: PDFObject | undefined): [number, number] | undefined {
  if (!(box instanceof PDFArray) || box.size() !== 4) return undefined
  try {
    const [x1, y1, x2, y2] = [0, 1, 2, 3].map((i) => box.lookupMaybe(i, PDFNumber)?.asNumber())
    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined)
      return undefined
    const width = Math.abs(x2 - x1)
    const height = Math.abs(y2 - y1)
    if (Number.isFinite(1 / width) && Number.isFinite(1 / height) && width > 0 && height > 0) {
      return [width, height]
    }
  } catch {
    // a non-number entry: treat the box as absent
  }
  return undefined
}

/** The leaf page's size in points: the larger of MediaBox and CropBox per side (the lower-ppi reading). */
function pageBox(
  mediaBox: PDFObject | undefined,
  cropBox: PDFObject | undefined,
): [number, number] {
  let width = 0
  let height = 0
  for (const box of [boxSize(mediaBox), boxSize(cropBox)]) {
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

/**
 * The smallest page that no page in the set exceeds, per side (shorter and longer separately). The
 * full-page ppi of an image on it is the lowest over every page in the set, so one envelope stands for all.
 */
class PageEnvelope {
  private short = 0
  private long = 0

  add(page: PageGeometry): void {
    const [short, long] = sorted(page.widthIn, page.heightIn)
    this.short = Math.max(this.short, short)
    this.long = Math.max(this.long, long)
  }

  get geometry(): PageGeometry | undefined {
    return this.short > 0 && this.long > 0
      ? { widthIn: this.short, heightIn: this.long, unit: 1 }
      : undefined
  }
}

/** The page's `/UserUnit` (default 1). Throws a pdf-lib error when it is present but not a number. */
function userUnit(pageNode: PDFDict): number {
  const unit = pageNode.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber()
  return unit !== undefined && Number.isFinite(unit) && unit > 0 ? unit : 1
}

/** The stream's decoded bytes when it is unfiltered or a single FlateDecode without parameters. */
function decodeContent(stream: PDFRawStream, meter: Meter): Uint8Array {
  const dict = stream.dict
  if (!hasNoDecodeParms(dict.lookup(PDFName.of('DecodeParms')) ?? dict.lookup(PDFName.of('DP')))) {
    throw new UnreadablePage('decode parameters')
  }
  let filter: PDFObject | undefined =
    dict.lookup(PDFName.of('Filter')) ?? dict.lookup(PDFName.of('F'))
  if (filter instanceof PDFArray && filter.size() === 1) filter = filter.lookup(0)
  if (filter === undefined || filter === PDFNull) {
    if (stream.contents.length > MAX_CONTENT_BYTES) throw new UnreadablePage('stream too large')
    return stream.contents
  }
  if (filter !== PDFName.of('FlateDecode')) throw new UnreadablePage('unsupported filter')
  const compressed = stream.contents.length
  meter.scan(compressed) // an inflate attempt costs at least its input
  let inflated: Uint8Array
  try {
    inflated = inflateSync(stream.contents, { maxOutputLength: MAX_CONTENT_BYTES })
  } catch {
    // A failed inflate may have produced output before giving up: charge a bounded multiple of the input, so a
    // few damaged streams in an honest file are cheap while a flood of bombs still exhausts the budget.
    meter.scan(Math.min(compressed * FAILED_INFLATE_FACTOR, MAX_CONTENT_BYTES))
    throw new UnreadablePage('stream did not inflate within the size cap')
  }
  meter.scan(inflated.length) // every inflation counts, including repeats after the memo was cleared
  return inflated
}

/** Absent, `null` or `[null]` decode parameters: nothing to apply. */
function hasNoDecodeParms(parms: PDFObject | undefined): boolean {
  if (parms === undefined || parms === PDFNull) return true
  return parms instanceof PDFArray && parms.size() === 1 && parms.lookup(0) === PDFNull
}

interface XObjectEntry {
  readonly tag: string
  readonly stream: PDFRawStream
  readonly kind: 'image' | 'form'
}

function formMatrix(dict: PDFDict): Matrix {
  const array = dict.lookupMaybe(PDFName.of('Matrix'), PDFArray)
  if (array === undefined) return IDENTITY
  if (array.size() !== 6) return failMatrix() // checked before iterating: the array is untrusted
  const values = []
  for (let i = 0; i < 6; i += 1) {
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
 * Reads and memoizes the document structure the walk needs: decoded content per stream, name tables per
 * `/XObject` dictionary, and the reachable images per `/XObject` dictionary. Names are looked up as plain
 * strings against keys decoded here, so nothing from a content stream reaches pdf-lib's global name pool.
 * Every unit of work is charged to the document meter.
 */
class DocumentReader {
  private readonly decoded = new Map<PDFObject, Uint8Array | UnreadablePage>()
  private retained = 0
  private readonly tables = new WeakMap<PDFDict, ReadonlyMap<string, PDFObject>>()
  private readonly reach = new WeakMap<PDFDict, ReadonlySet<string>>()

  constructor(
    private readonly doc: PDFDocument,
    private readonly meter: Meter,
  ) {}

  /** A form's decoded content. */
  form(stream: PDFRawStream): Uint8Array {
    return this.memo(stream, () => decodeContent(stream, this.meter))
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
        this.meter.charge(1)
        const entry = contents.get(i)
        if (entry === PDFNull) continue
        const bytes = this.stream(entry)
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

  /** `resources`' `/XObject` dictionary. Throws a pdf-lib error when it is not a dictionary. */
  private xobjects(resources: PDFDict | undefined): PDFDict | undefined {
    return resources?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  }

  /** The `/XObject` entries by decoded name, built once per dictionary. */
  private table(xobjects: PDFDict | undefined): ReadonlyMap<string, PDFObject> {
    if (xobjects === undefined) return new Map()
    let table = this.tables.get(xobjects)
    if (table === undefined) {
      const entries = new Map<string, PDFObject>()
      for (const [key, value] of xobjects.entries()) {
        this.meter.charge(1)
        entries.set(key.decodeText(), value)
      }
      table = entries
      this.tables.set(xobjects, table)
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
    return this.classify(this.table(this.xobjects(resources)).get(name))
  }

  /** Every image XObject reachable from a page's `resources`, through forms, depth-capped. */
  reachableImages(resources: PDFDict | undefined): ReadonlySet<string> {
    const xobjects = this.xobjects(resources)
    if (xobjects === undefined) return new Set()
    let images = this.reach.get(xobjects)
    if (images === undefined) {
      const out = new Set<string>()
      this.collect(resources, 0, new Set(), out)
      images = out
      this.reach.set(xobjects, images)
    }
    return images
  }

  private collect(
    resources: PDFDict | undefined,
    depth: number,
    visitedForms: Set<string>,
    out: Set<string>,
  ): void {
    for (const value of this.table(this.xobjects(resources)).values()) {
      this.meter.charge(1)
      const entry = this.classify(value)
      if (entry === undefined) continue
      if (entry.kind === 'image') {
        out.add(entry.tag)
      } else if (!visitedForms.has(entry.tag)) {
        // An image drawn only beyond the cap would stay unreached: the page is unreadable instead.
        if (depth >= MAX_FORM_DEPTH) throw new UnreadablePage('forms nested too deep')
        visitedForms.add(entry.tag)
        this.collect(formResources(entry.stream, resources), depth + 1, visitedForms, out)
      }
    }
  }
}

/**
 * A running count of work against limits; once over, every further charge throws. Content bytes, form
 * invocations and structural units are counted separately. Each charge also checks for cancellation.
 */
class Meter {
  private scanned = 0
  private calls = 0
  private units = 0

  constructor(
    private readonly maxScanBytes: number,
    private readonly maxFormCalls: number,
    private readonly maxUnits = Number.POSITIVE_INFINITY,
    private readonly signal?: AbortSignal,
  ) {}

  get exhausted(): boolean {
    return (
      this.scanned > this.maxScanBytes ||
      this.calls > this.maxFormCalls ||
      this.units > this.maxUnits
    )
  }

  scan(bytes: number): void {
    this.scanned += bytes
    this.check()
  }

  formCall(): void {
    this.calls += 1
    this.check()
  }

  /** Structural work: one unit per node, entry or iteration. */
  charge(units: number): void {
    this.units += units
    this.check()
  }

  private check(): void {
    throwIfAborted(this.signal)
    if (this.exhausted) throw new UnreadablePage('over the work budget')
  }
}

/** Lets the event loop run (timers, I/O) when the measurement has held it for a while. */
class Yielder {
  private last = Date.now()

  /** Whether `YIELD_AFTER_MS` have passed since the last yield: cheap enough to ask after every operator. */
  due(): boolean {
    return Date.now() - this.last >= YIELD_AFTER_MS
  }

  /** Yield now if `YIELD_AFTER_MS` have passed since the last yield (or always, with `force`). */
  async maybe(signal: AbortSignal | undefined, force = false): Promise<void> {
    if (!force && !this.due()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
    this.last = Date.now()
    throwIfAborted(signal)
  }
}

/** Longest the measurement runs without handing control back to the event loop. */
const YIELD_AFTER_MS = 10

/** Walks one page's content (and the forms it draws), recording the lowest measured ppi per image. */
class PageWalker {
  readonly measured = new Map<string, number>()

  constructor(
    private readonly reader: DocumentReader,
    private readonly imagesByTag: ReadonlyMap<string, PdfImage>,
    private readonly page: PageGeometry,
    private readonly meters: readonly Meter[],
    private readonly signal: AbortSignal | undefined,
    private readonly yielder: Yielder,
  ) {}

  async walk(
    bytes: Uint8Array,
    start: Matrix,
    resources: PDFDict | undefined,
    depth: number,
  ): Promise<void> {
    for (const meter of this.meters) meter.scan(bytes.length)
    let ctm = start
    const stack: Matrix[] = []
    for (const { operator, operands, operandCount } of scanOperators(bytes)) {
      if (this.yielder.due()) await this.yielder.maybe(this.signal)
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
        if (operand.tooLong === true) throw new UnreadablePage('name too long')
        await this.draw(operand.name, ctm, resources, depth)
      }
    }
  }

  private async draw(
    name: string,
    ctm: Matrix,
    resources: PDFDict | undefined,
    depth: number,
  ): Promise<void> {
    const entry = this.reader.xobject(resources, name)
    if (entry === undefined) return
    if (entry.kind === 'image') {
      this.record(entry.tag, ctm)
      return
    }
    if (depth >= MAX_FORM_DEPTH) throw new UnreadablePage('forms nested too deep')
    for (const meter of this.meters) meter.formCall()
    await this.walk(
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
    // A drawn size that overflowed is unknown, not absent: it is recorded as 0 (the lowest figure).
    const overflowed = !Number.isFinite(widthIn) || !Number.isFinite(heightIn)
    if (!overflowed && !(widthIn > 0 && heightIn > 0)) return
    const ppi = overflowed ? 0 : ppiOf(image.width, image.height, widthIn, heightIn)
    const known = this.measured.get(tag)
    if (Number.isFinite(ppi) && ppi >= 0 && (known === undefined || ppi < known)) {
      this.measured.set(tag, ppi)
    }
  }
}

function isName(operand: Operand | undefined): operand is NameOperand {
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
 * The image's final placement: the lowest candidate wins, so a doubt never raises the figure. An image is
 * `measured` only when every page that might draw it was read: any unreadable page that reaches it (or any
 * poisoned page) makes it `assumed-full-page`, with the lowest figure seen. The undrawn fallback only applies
 * when nothing was measured. An image no page reaches takes the largest page's figure. `undefined` when there
 * is no evidence at all (a document with no pages).
 */
export function resolvePlacement(evidence: PlacementEvidence): ImagePlacement | undefined {
  const { drawn, found, largestPage, unreadable } = evidence
  if (unreadable !== undefined) {
    const undrawn = drawn === undefined ? evidence.undrawn : undefined
    return { ppi: lowest(unreadable, undrawn, drawn) ?? unreadable, placement: 'assumed-full-page' }
  }
  if (drawn !== undefined) return { ppi: drawn, placement: 'measured' }
  if (evidence.undrawn !== undefined) {
    return { ppi: evidence.undrawn, placement: 'assumed-full-page' }
  }
  if (!found && largestPage !== undefined) {
    return { ppi: largestPage, placement: 'assumed-full-page' }
  }
  return undefined
}

/** What the page-tree walk yields for each leaf page. */
interface LeafPage {
  readonly node: PDFDict
  /** `/Resources` from the ancestors; the page's own, read by the caller, wins. */
  readonly inheritedResources: PDFDict | undefined
  readonly mediaBox: PDFObject | undefined
  readonly cropBox: PDFObject | undefined
}

/** Attributes a page inherits from its ancestors along the walked path. */
interface Inherited {
  readonly resources: PDFDict | undefined
  readonly mediaBox: PDFObject | undefined
  readonly cropBox: PDFObject | undefined
}

const KIDS = PDFName.of('Kids')
const TYPE = PDFName.of('Type')

/**
 * The leaf pages of the document's page tree, depth-first, by an iterative walk from the catalog's `/Pages`.
 * Every node is charged to the meter, visited at most once (a shared subtree or a cycle is refused), and the
 * depth and page counts are capped. A malformed node throws {@link UnreadablePage}; the caller treats that
 * as "the tree cannot be trusted" and stops measuring. Inherited attributes that fail to read on an
 * internal node are a malformed node too.
 */
function* leafPages(
  doc: PDFDocument,
  meter: Meter,
  limits: Pick<PlacementLimits, 'maxPages' | 'maxTreeDepth'>,
): Generator<LeafPage> {
  const rootRef = doc.catalog.get(PDFName.of('Pages'))
  const none: Inherited = { resources: undefined, mediaBox: undefined, cropBox: undefined }
  const stack: { object: PDFObject | undefined; depth: number; inherited: Inherited }[] = [
    { object: rootRef, depth: 0, inherited: none },
  ]
  const visited = new Set<string>()
  let pages = 0
  while (stack.length > 0) {
    const { object, depth, inherited } = stack.pop() as (typeof stack)[number]
    meter.charge(1)
    if (depth > limits.maxTreeDepth) throw new UnreadablePage('page tree too deep')
    if (object instanceof PDFRef) {
      if (visited.has(object.tag)) throw new UnreadablePage('page tree node reached twice')
      visited.add(object.tag)
    }
    const node = object instanceof PDFRef ? doc.context.lookup(object) : object
    if (!(node instanceof PDFDict)) throw new UnreadablePage('page tree node is not a dictionary')
    if (node.lookup(TYPE) === PDFName.of('Page')) {
      pages += 1
      if (pages > limits.maxPages) throw new UnreadablePage('too many pages')
      yield {
        node,
        inheritedResources: inherited.resources,
        mediaBox: node.lookup(PDFName.of('MediaBox')) ?? inherited.mediaBox,
        cropBox: node.lookup(PDFName.of('CropBox')) ?? inherited.cropBox,
      }
      continue
    }
    const kids = node.lookup(KIDS)
    if (!(kids instanceof PDFArray)) throw new UnreadablePage('page tree node has no kids')
    let own: Inherited
    try {
      own = {
        resources: node.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? inherited.resources,
        mediaBox: node.lookup(PDFName.of('MediaBox')) ?? inherited.mediaBox,
        cropBox: node.lookup(PDFName.of('CropBox')) ?? inherited.cropBox,
      }
    } catch {
      throw new UnreadablePage('page tree node attributes unreadable')
    }
    for (let i = kids.size() - 1; i >= 0; i -= 1) {
      meter.charge(1)
      stack.push({ object: kids.get(i), depth: depth + 1, inherited: own })
    }
  }
}
/**
 * The effective resolution of every image with a known pixel size, keyed by the image's indirect-reference
 * tag. An image with no entry (a document with no pages) has no placement; the caller decides what that
 * means. When measurement stops early, every image is assumed (figure 0 if no page was seen). It hands
 * control back to the event loop regularly, so a timer-based signal can fire mid-measurement. Rejects only
 * with the abort error when `options.signal` fires.
 */
export async function measurePlacements(
  doc: PDFDocument,
  images: readonly PdfImage[],
  options: MeasureOptions = {},
): Promise<Map<string, ImagePlacement>> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const imagesByTag = new Map<string, PdfImage>()
  for (const image of images) {
    if (image.width > 0 && image.height > 0) imagesByTag.set(image.ref.tag, image)
  }
  const documentMeter = new Meter(
    limits.documentScanBytes,
    limits.documentFormCalls,
    limits.documentWork,
    options.signal,
  )
  const reader = new DocumentReader(doc, documentMeter)
  const measured = new Map<string, number>() // lowest drawn ppi
  const unreadable = new Map<string, number>() // full-page ppi from pages we could not read
  const undrawn = new Map<string, number>() // full-page ppi from pages that reach the image without drawing it
  const found = new Set<string>()
  const poisoned = new PageEnvelope() // pages whose own objects could not be read
  let anyPoisoned = false
  const largest = new PageEnvelope()
  let stopped = false // the tree or the budget failed: no figure can be trusted
  const yielder = new Yielder()

  try {
    for (const leaf of leafPages(doc, documentMeter, limits)) {
      await yielder.maybe(options.signal, true)
      documentMeter.charge(1)
      const box = pageBox(leaf.mediaBox, leaf.cropBox)
      largest.add(geometryOf(box, 1))
      let unit = 1
      let unitReadable = true
      try {
        unit = userUnit(leaf.node)
      } catch {
        unitReadable = false // wrong-typed /UserUnit: unit 1 for the fallback geometry
      }
      const geometry = geometryOf(box, unit)
      largest.add(geometry)
      let walker: PageWalker | undefined
      try {
        if (!unitReadable) throw new UnreadablePage('unreadable UserUnit')
        const resources =
          leaf.node.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? leaf.inheritedResources
        const reach = reader.reachableImages(resources)
        const pageWalker = new PageWalker(
          reader,
          imagesByTag,
          geometry,
          [new Meter(limits.pageScanBytes, limits.pageFormCalls), documentMeter],
          options.signal,
          yielder,
        )
        walker = pageWalker
        let readable = !documentMeter.exhausted
        if (readable) {
          try {
            await pageWalker.walk(reader.page(leaf.node), IDENTITY, resources, 0)
          } catch (error) {
            // Only this module's own "cannot read faithfully" errors; anything else is a bug or a pdf-lib
            // failure and is handled by the page-level catch below.
            if (!(error instanceof UnreadablePage || error instanceof ContentStreamError))
              throw error
            readable = false
          }
        }
        for (const tag of reach) {
          documentMeter.charge(1)
          const image = imagesByTag.get(tag)
          if (image === undefined) continue
          found.add(tag)
          const assumed = fullPagePpi(image, geometry)
          if (!readable) setLower(unreadable, tag, assumed)
          else if (!pageWalker.measured.has(tag)) setLower(undrawn, tag, assumed)
        }
      } catch {
        // Reading the page's own objects failed (pdf-lib throws on a wrong-typed /UserUnit, /XObject, form
        // /Resources, ...). The page may still draw any image, so each one gets the full-page figure of the
        // poisoned pages' envelope. A cancellation is not a read failure.
        throwIfAborted(options.signal)
        poisoned.add(geometry)
        anyPoisoned = true
      } finally {
        for (const [tag, ppi] of walker?.measured ?? []) setLower(measured, tag, ppi)
      }
      if (documentMeter.exhausted) {
        stopped = true
        break
      }
    }
  } catch (error) {
    // The page tree is malformed, too big or shared, or the work budget ran out while listing it.
    throwIfAborted(options.signal)
    if (!(error instanceof UnreadablePage)) throw error
    stopped = true
  }

  const largestPage = largest.geometry
  const poisonedPage = anyPoisoned ? poisoned.geometry : undefined
  const result = new Map<string, ImagePlacement>()
  for (const [tag, image] of imagesByTag) {
    const fallback = largestPage === undefined ? undefined : fullPagePpi(image, largestPage)
    if (stopped) {
      result.set(tag, { ppi: fallback ?? 0, placement: 'assumed-full-page' })
      continue
    }
    if (poisonedPage !== undefined) setLower(unreadable, tag, fullPagePpi(image, poisonedPage))
    const placement = resolvePlacement({
      drawn: measured.get(tag),
      unreadable: unreadable.get(tag),
      undrawn: undrawn.get(tag),
      found: found.has(tag),
      largestPage: fallback,
    })
    if (placement !== undefined) result.set(tag, placement)
  }
  return result
}
