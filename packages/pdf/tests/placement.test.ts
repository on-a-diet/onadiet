import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  type PDFRawStream,
  type PDFRef,
} from 'pdf-lib'
import sharp from 'sharp'
import { pdfAdapter } from '../src/index'
import { findImages } from '../src/pdf-images'
import {
  MAX_CONTENT_BYTES,
  measurePlacements,
  resolvePlacement,
  type ImagePlacement,
  type MeasureOptions,
} from '../src/placement'

/** A tiny flat JPEG of the given pixel size (placement only needs the dimensions). */
async function flat(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#888' } })
    .jpeg()
    .toBuffer()
}

type Content = string | Uint8Array
/** A raw dictionary literal for pdf-lib (numbers, names via strings, arrays, nested dictionaries, refs). */
type Raw = NonNullable<Parameters<PDFDocument['context']['stream']>[1]>

interface PageSpec {
  /** Page content: one stream, or several (a /Contents array). */
  readonly content: Content | readonly Content[]
  /** Images registered under `/XObject` of the page resources, by name. */
  readonly images?: Readonly<Record<string, PDFRef>>
  /** Extra XObjects (forms) registered on the page, by name. */
  readonly forms?: Readonly<Record<string, PDFRef>>
  readonly size?: [number, number]
  readonly cropBox?: [number, number, number, number]
  readonly userUnit?: number
  /** Use this stream as the whole `/Contents` (a direct reference, not an array); `content` is then unused. */
  readonly contentRef?: PDFRef
  /** Extra raw entries set on the page dictionary (for malformed-object cases). */
  readonly pageEntries?: Raw
  /** Replace the page's `/Resources` entirely with this raw object. */
  readonly resources?: Raw
}

const bytesOf = (c: Content): Uint8Array => (typeof c === 'string' ? Buffer.from(c, 'latin1') : c)

/** Build a PDF through `build`, save and reload it, and return its placements by image pixel width. */
async function placements(
  images: Readonly<Record<string, number | [number, number]>>,
  build: (ctx: {
    doc: PDFDocument
    ref: (name: string) => PDFRef
    form: (content: Content, dict: Raw) => PDFRef
    stream: (content: Content) => PDFRef
  }) => PageSpec[],
  options?: MeasureOptions,
): Promise<Record<string, ImagePlacement | undefined>> {
  const doc = await PDFDocument.create()
  const refs = new Map<string, PDFRef>()
  for (const [name, size] of Object.entries(images)) {
    const [w, h] = typeof size === 'number' ? [size, size] : size
    refs.set(name, (await doc.embedJpg(await flat(w, h))).ref)
  }
  const ref = (name: string): PDFRef => {
    const found = refs.get(name)
    if (found === undefined) throw new Error(`no image ${name}`)
    return found
  }
  const form = (content: Content, dict: Raw): PDFRef =>
    doc.context.register(
      doc.context.flateStream(bytesOf(content), {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 9999, 9999],
        ...dict,
      }),
    )
  const stream = (content: Content): PDFRef =>
    doc.context.register(doc.context.stream(bytesOf(content)))
  for (const spec of build({ doc, ref, form, stream })) {
    const page = doc.addPage(spec.size ?? [612, 792])
    const contents = Array.isArray(spec.content) ? spec.content : [spec.content as Content]
    page.node.set(
      PDFName.of('Contents'),
      spec.contentRef ?? doc.context.obj(contents.map((c) => stream(c))),
    )
    const xobjects: Record<string, PDFRef> = { ...spec.images, ...spec.forms }
    page.node.set(PDFName.of('Resources'), doc.context.obj(spec.resources ?? { XObject: xobjects }))
    for (const [key, value] of doc.context.obj(spec.pageEntries ?? {}).entries()) {
      page.node.set(key, value)
    }
    if (spec.cropBox !== undefined) page.setCropBox(...spec.cropBox)
    if (spec.userUnit !== undefined)
      page.node.set(PDFName.of('UserUnit'), doc.context.obj(spec.userUnit))
  }
  const reloaded = await PDFDocument.load(await doc.save())
  const found = findImages(reloaded)
  const byTag = await measurePlacements(reloaded, found, options)
  const out: Record<string, ImagePlacement | undefined> = {}
  for (const image of found) {
    // images are told apart by their (distinct) pixel width
    const name = Object.entries(images).find(
      ([, s]) => (typeof s === 'number' ? s : s[0]) === image.width,
    )?.[0]
    if (name !== undefined) out[name] = byTag.get(image.ref.tag)
  }
  return out
}

const ppi = (p: ImagePlacement | undefined): number => Math.round(p?.ppi ?? -1)

describe('measurePlacements — measured drawings', () => {
  it('computes 300 ppi exactly for a 600 px image drawn 2 in wide', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 144 0 0 144 0 0 cm /Im0 Do Q', images: { Im0: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('treats a full-page 300 ppi scan drawn as W 0 0 H 0 0 cm as 300 ppi', async () => {
    const r = await placements({ a: [2550, 3300] }, ({ ref }) => [
      { content: '612 0 0 792 0 0 cm /Im0 Do', images: { Im0: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('does not change lengths under a 90 degree rotation', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 0 144 -144 0 144 0 cm /Im0 Do Q', images: { Im0: ref('a') } },
    ])
    expect(ppi(r.a)).toBe(300)
  })

  it('composes nested cm operators and restores the state on Q, ignoring an extra Q', async () => {
    const r = await placements({ a: 600, b: 300 }, ({ ref }) => [
      {
        content: 'Q q 2 0 0 2 0 0 cm q 72 0 0 72 0 0 cm /A Do Q /B Do Q Q',
        images: { A: ref('a'), B: ref('b') },
      },
    ])
    expect(ppi(r.a)).toBe(300) // 144 pt = 2 in
    expect(ppi(r.b)).toBe(Math.round(300 / (2 / 72))) // B drawn at 2x2 pt: 300 px over 2/72 in
  })

  it('takes the lowest ppi across several drawings of one image', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      {
        content: 'q 144 0 0 144 0 0 cm /A Do Q q 288 0 0 288 0 0 cm /A Do Q',
        images: { A: ref('a') },
      },
    ])
    expect(r.a).toEqual({ ppi: 150, placement: 'measured' })
  })

  it('measures an image drawn on a second page of the same document', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 144 0 0 144 0 0 cm /A Do Q', images: { A: ref('a') } },
      { content: 'q 576 0 0 576 0 0 cm /A Do Q', images: { A: ref('a') } },
    ])
    expect(ppi(r.a)).toBe(75)
  })

  it('uses the lower of width-based and height-based ppi for a stretched image', async () => {
    const r = await placements({ a: [600, 300] }, ({ ref }) => [
      { content: 'q 144 0 0 144 0 0 cm /A Do Q', images: { A: ref('a') } },
    ])
    expect(ppi(r.a)).toBe(150) // 300 px over 2 in
  })

  it('applies UserUnit to the drawn size', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 72 0 0 72 0 0 cm /A Do Q', images: { A: ref('a') }, userUnit: 2 },
    ])
    expect(ppi(r.a)).toBe(300) // 72 units x 2 = 144 pt = 2 in
  })

  it('ignores a zero-size drawing instead of recording infinite resolution', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 144 0 0 144 0 0 cm /A Do Q q 0 0 0 0 0 0 cm /A Do Q', images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('measures a /Contents that is one direct stream reference', async () => {
    const r = await placements({ a: 600 }, ({ ref, stream }) => [
      { content: '', contentRef: stream('q 144 0 0 144 0 0 cm /A Do Q'), images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('concatenates a /Contents array with whitespace between streams', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: ['q 144 0 0 144 0 0 cm', '/A Do Q'], images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })
})

describe('measurePlacements — matrix order', () => {
  it('applies a cm to the current matrix in order (non-uniform scale under a 90 degree rotation)', async () => {
    // 600 x 300 px. The scale 144 x 72 is applied first, then the rotation: the image's width axis is
    // (0, 144) (2 in) and its height axis (-72, 0) (1 in), so ppi = min(600 / 2, 300 / 1) = 300.
    // Composing in the other order would give 1 in by 2 in, i.e. min(600, 150) = 150.
    const r = await placements({ a: [600, 300] }, ({ ref }) => [
      { content: 'q 0 1 -1 0 0 0 cm 144 0 0 72 0 0 cm /A Do Q', images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('applies a non-uniform rotated form /Matrix before the rotated caller CTM', async () => {
    // 600 x 900 px. Form matrix M maps (x, y) to (-72y, 144x); the caller CTM (scale 3 x 1, then rotate 90)
    // maps (u, v) to (-v, 3u). Together (x, y) -> (-144x, -216y): the image is 2 in by 3 in, ppi
    // = min(600 / 2, 900 / 3) = 300. Composing the form matrix after the CTM would give 3 in by 2 in: 200.
    const r = await placements({ a: [600, 900] }, ({ ref, form }) => {
      const f = form('/A Do', {
        Matrix: [0, 144, -72, 0, 0, 0],
        Resources: { XObject: { A: ref('a') } },
      })
      return [{ content: '0 1 -1 0 0 0 cm 3 0 0 1 0 0 cm /F Do', forms: { F: f } }]
    })
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })
})

describe('measurePlacements — names', () => {
  it('decodes a #xx escape exactly once when matching a resource name', async () => {
    // /A#2341 is the name "A#41"; decoding twice would turn it into "AA" and hit the other image
    const r = await placements({ a: 600, b: 300 }, ({ ref }) => [
      {
        content: 'q 144 0 0 144 0 0 cm /A#2341 Do Q',
        images: { AA: ref('a'), 'A#2341': ref('b') },
      },
    ])
    expect(r.b).toEqual({ ppi: 150, placement: 'measured' })
    expect(r.a?.placement).toBe('assumed-full-page') // reachable, never drawn
  })

  it('treats a name over 127 bytes as an unreadable page', async () => {
    const long = 'N'.repeat(200)
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: `q 36 0 0 36 0 0 cm /${long} Do Q`, images: { [long]: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('still resolves a name of exactly 127 bytes', async () => {
    const edge = 'N'.repeat(127)
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: `q 144 0 0 144 0 0 cm /${edge} Do Q`, images: { [edge]: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })
})

describe('measurePlacements — malformed operators fail closed', () => {
  // The image is drawn 0.5 in wide after the bad operator (1224 ppi if the operator were ignored); an
  // unreadable page assumes it fills the page (72 ppi).
  const bad = async (badOperator: string): Promise<ImagePlacement | undefined> => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: `q 36 0 0 36 0 0 cm ${badOperator} /A Do Q`, images: { A: ref('a') } },
    ])
    return r.a
  }

  it.each([
    ['a number that is not one (--5)', '1 0 0 1 --5 0 cm'],
    ['seven operands', '1 2 3 4 5 6 7 cm'],
    ['five operands', '1 0 0 1 0 cm'],
    ['a name operand', '1 0 0 1 0 /X cm'],
    ['a number that overflows to Infinity', `1 0 0 1 0 ${'9'.repeat(400)} cm`],
  ])('treats a cm with %s as an unreadable page', async (_why, operator) => {
    expect(await bad(operator)).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it.each([
    ['a number operand', '5 Do'],
    ['two operands', '/B /A Do'],
    ['no operand', 'Do'],
  ])('treats a Do with %s as an unreadable page', async (_why, operator) => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: `q 36 0 0 36 0 0 cm /A Do ${operator} Q`, images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('treats a form /Matrix that is not six numbers as an unreadable page', async () => {
    const r = await placements({ a: [612, 792] }, ({ ref, form }) => {
      const f = form('36 0 0 36 0 0 cm /A Do', {
        Matrix: [1, 0, 0],
        Resources: { XObject: { A: ref('a') } },
      })
      return [{ content: '/F Do', forms: { F: f } }]
    })
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })
})

describe('measurePlacements — pages whose own objects cannot be read', () => {
  // Page 1 draws the 600 px image 2 in wide (300 ppi). Page 2 is broken and may draw it at any size, so
  // the image takes page 2's full-page figure (a square 600 px image over the 11 in side = 54.5 ppi) when that is lower.
  const withBrokenSecondPage = async (
    broken: Raw,
    resources?: Raw,
  ): Promise<ImagePlacement | undefined> => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: 'q 144 0 0 144 0 0 cm /A Do Q', images: { A: ref('a') } },
      {
        content: 'q 576 0 0 576 0 0 cm /A Do Q',
        images: { A: ref('a') },
        pageEntries: broken,
        ...(resources !== undefined ? { resources } : {}),
      },
    ])
    return r.a
  }

  it('poisons every image when /UserUnit is not a number', async () => {
    const p = await withBrokenSecondPage({ UserUnit: PDFName.of('Foo') })
    expect(p?.placement).toBe('assumed-full-page')
    expect(p?.ppi).toBeCloseTo(600 / 11, 6)
  })

  it('poisons every image when /XObject is not a dictionary', async () => {
    const p = await withBrokenSecondPage({}, { XObject: 5 })
    expect(p?.placement).toBe('assumed-full-page')
  })

  it('poisons every image when a drawn form has /Resources that is not a dictionary', async () => {
    const r = await placements({ a: 600 }, ({ ref, form }) => [
      { content: 'q 144 0 0 144 0 0 cm /A Do Q', images: { A: ref('a') } },
      { content: '/F Do', forms: { F: form('/A Do', { Resources: [] }) } },
    ])
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('treats a /Contents that is not a stream as an unreadable page', async () => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: '', images: { A: ref('a') }, pageEntries: { Contents: 5 } },
    ])
    expect(r.a?.placement).toBe('assumed-full-page')
  })
})

describe('measurePlacements — work bounds', () => {
  const padded = (tail: string, pad = 100_000): string => `${' '.repeat(pad)}${tail}`
  const sharedStream = async (options?: MeasureOptions): Promise<ImagePlacement | undefined> => {
    // six pages share one 100 KB content stream that draws the image 0.5 in wide (1224 ppi)
    let shared: PDFRef | undefined
    const r = await placements(
      { a: [612, 792] },
      ({ ref, stream }) => {
        shared = stream(padded('q 36 0 0 36 0 0 cm /A Do Q'))
        return Array.from({ length: 6 }, () => ({
          content: '',
          contentRef: shared as PDFRef,
          images: { A: ref('a') },
        }))
      },
      options,
    )
    return r.a
  }

  it('measures pages sharing one content stream while the document budget lasts', async () => {
    const p = await sharedStream()
    expect(p?.placement).toBe('measured')
    expect(Math.round(p?.ppi ?? 0)).toBe(1224)
  })

  it('makes every page past the document scan budget unreadable (full-page fallback)', async () => {
    // 350 KB allows three scans of the 100 KB stream; the fourth page and the rest are unreadable
    const p = await sharedStream({ limits: { documentScanBytes: 350_000 } })
    expect(p).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('makes every page past the document form-invocation budget unreadable', async () => {
    const r = await placements(
      { a: [612, 792] },
      ({ ref, form }) => {
        const f = form('q 36 0 0 36 0 0 cm /A Do Q', { Resources: { XObject: { A: ref('a') } } })
        return Array.from({ length: 5 }, () => ({ content: '/F Do', forms: { F: f } }))
      },
      { limits: { documentFormCalls: 3 } },
    )
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('makes a page over the per-page scan budget unreadable', async () => {
    const r = await placements(
      { a: [612, 792] },
      ({ ref }) => [{ content: padded('q 36 0 0 36 0 0 cm /A Do Q'), images: { A: ref('a') } }],
      { limits: { pageScanBytes: 50_000 } },
    )
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('makes a page over the per-page form-invocation budget unreadable', async () => {
    const r = await placements(
      { a: [612, 792] },
      ({ ref, form }) => {
        const f = form('q 36 0 0 36 0 0 cm /A Do Q', { Resources: { XObject: { A: ref('a') } } })
        return [{ content: '/F Do /F Do /F Do', forms: { F: f } }]
      },
      { limits: { pageFormCalls: 2 } },
    )
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('makes a page that nests graphics states past the cap unreadable', async () => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: `${'q '.repeat(5000)}36 0 0 36 0 0 cm /A Do`, images: { A: ref('a') } },
    ])
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('stops at the abort signal before reading a page', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      placements({ a: 600 }, ({ ref }) => [{ content: '/A Do', images: { A: ref('a') } }], {
        signal: controller.signal,
      }),
    ).rejects.toThrow()
  })
})

describe('resolvePlacement', () => {
  const none = {
    drawn: undefined,
    unreadable: undefined,
    undrawn: undefined,
    found: false,
    largestPage: undefined,
  }

  it('has no placement without any evidence', () => {
    expect(resolvePlacement(none)).toBeUndefined()
  })

  it('reports a measured figure when nothing is assumed lower', () => {
    expect(resolvePlacement({ ...none, drawn: 300, found: true })).toEqual({
      ppi: 300,
      placement: 'measured',
    })
  })

  it('is assumed (never measured) whenever an unreadable page might draw the image, keeping the lowest figure', () => {
    expect(resolvePlacement({ ...none, drawn: 300, unreadable: 72, found: true })).toEqual({
      ppi: 72,
      placement: 'assumed-full-page',
    })
    expect(resolvePlacement({ ...none, drawn: 60, unreadable: 72, found: true })).toEqual({
      ppi: 60,
      placement: 'assumed-full-page',
    })
  })

  it('applies the undrawn figure only when nothing was measured', () => {
    expect(resolvePlacement({ ...none, drawn: 300, undrawn: 72, found: true })).toEqual({
      ppi: 300,
      placement: 'measured',
    })
    expect(resolvePlacement({ ...none, undrawn: 72, found: true })).toEqual({
      ppi: 72,
      placement: 'assumed-full-page',
    })
  })

  it('takes the lowest of the unreadable and undrawn figures', () => {
    expect(resolvePlacement({ ...none, unreadable: 90, undrawn: 72, found: true })?.ppi).toBe(72)
  })

  it('uses the largest page only for an image no page reaches', () => {
    expect(resolvePlacement({ ...none, largestPage: 50 })).toEqual({
      ppi: 50,
      placement: 'assumed-full-page',
    })
    expect(resolvePlacement({ ...none, found: true, largestPage: 50 })).toBeUndefined()
  })
})

describe('measurePlacements — forms', () => {
  it('applies a form /Matrix and the caller CTM', async () => {
    const r = await placements({ a: 600 }, ({ ref, form }) => {
      const f = form('144 0 0 144 0 0 cm /A Do', {
        Matrix: [0.5, 0, 0, 0.5, 0, 0],
        Resources: { XObject: { A: ref('a') } },
      })
      return [{ content: 'q 2 0 0 2 0 0 cm /F Do Q', forms: { F: f } }]
    })
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('falls back to the caller resources when the form has none', async () => {
    const r = await placements({ a: 600 }, ({ ref, form }) => [
      {
        content: '/F Do',
        images: { A: ref('a') },
        forms: { F: form('144 0 0 144 0 0 cm /A Do', {}) },
      },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('walks a form nested in a form', async () => {
    const r = await placements({ a: 600 }, ({ ref, form }) => {
      const inner = form('144 0 0 144 0 0 cm /A Do', { Resources: { XObject: { A: ref('a') } } })
      const outer = form('/Inner Do', { Resources: { XObject: { Inner: inner } } })
      return [{ content: '/Outer Do', forms: { Outer: outer } }]
    })
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('stops a self-recursive form at the depth cap and assumes the full page', async () => {
    const r = await placements({ a: [612, 792] }, ({ doc, ref, form }) => {
      const f = form('/F Do /F Do', {})
      // point the form's own resources at itself
      const stream = doc.context.lookup(f) as PDFRawStream
      stream.dict.set(PDFName.of('Resources'), doc.context.obj({ XObject: { F: f, A: ref('a') } }))
      return [
        { content: '144 0 0 144 0 0 cm /A Do /F Do', images: { A: ref('a') }, forms: { F: f } },
      ]
    })
    // the page is unreadable (depth cap): the image is assumed to fill the 8.5 x 11 in page (72 ppi),
    // which is lower than the 306 ppi it was measured at, so the assumption wins
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('stops a form that draws itself many times at the invocation budget', async () => {
    const calls = '/F Do '.repeat(60)
    const r = await placements({ a: [612, 792] }, ({ doc, ref, form }) => {
      const f = form(calls, {})
      const stream = doc.context.lookup(f) as PDFRawStream
      stream.dict.set(PDFName.of('Resources'), doc.context.obj({ XObject: { F: f, A: ref('a') } }))
      return [{ content: '/F Do', images: { A: ref('a') }, forms: { F: f } }]
    })
    expect(r.a?.placement).toBe('assumed-full-page')
  })
})

describe('measurePlacements — full-page assumption', () => {
  it('assumes the larger of MediaBox and CropBox for an image reachable but never drawn', async () => {
    const r = await placements({ a: 306, b: 612 }, ({ ref }) => [
      // MediaBox 612 x 792, CropBox 306 x 306: the page is taken as 612 x 792 (the lower ppi)
      { content: '', images: { A: ref('a'), B: ref('b') }, cropBox: [0, 0, 306, 306] },
    ])
    // a square image fills the page's longer side last: 306 px over 11 in, not over the 4.25 in CropBox
    expect(r.a?.ppi).toBeCloseTo(306 / 11, 6)
    expect(r.b?.ppi).toBeCloseTo(612 / 11, 6)
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('takes a CropBox larger than the MediaBox when that is the larger reading', async () => {
    const r = await placements({ a: 612 }, ({ ref }) => [
      { content: '', images: { A: ref('a') }, size: [306, 306], cropBox: [0, 0, 612, 612] },
    ])
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('uses the largest page for an image no page reaches', async () => {
    const r = await placements({ a: [612, 792] }, () => [
      { content: '', size: [306, 306] },
      { content: '', size: [612, 792] },
    ])
    expect(ppi(r.a)).toBe(72) // 612 px over 8.5 in, the larger page
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('falls back on an unsupported content filter', async () => {
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(612, 792))
    const page = doc.addPage([612, 792])
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(
        doc.context.stream(Buffer.from('q 612 0 0 612 0 0 cm /A Do Q 31'), {
          Filter: 'ASCIIHexDecode',
        }),
      ),
    )
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { A: image.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    const found = findImages(reloaded)
    const p = (await measurePlacements(reloaded, found)).get(found[0]?.ref.tag ?? '')
    expect(p).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })

  it('falls back when DecodeParms are present on the content stream', async () => {
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(612, 792))
    const page = doc.addPage([612, 792])
    const raw = deflateSync(Buffer.from('q 612 0 0 612 0 0 cm /A Do Q'))
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(
        doc.context.stream(raw, {
          Filter: 'FlateDecode',
          DecodeParms: { Predictor: 12, Columns: 4 },
        }),
      ),
    )
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { A: image.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    const found = findImages(reloaded)
    expect((await measurePlacements(reloaded, found)).get(found[0]?.ref.tag ?? '')?.placement).toBe(
      'assumed-full-page',
    )
  })

  it('falls back when a stream inflates past the size cap', async () => {
    const big = Buffer.concat([
      Buffer.from('q 612 0 0 612 0 0 cm /A Do Q'),
      Buffer.alloc(MAX_CONTENT_BYTES + 1024, 32),
    ])
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(612, 792))
    const page = doc.addPage([612, 792])
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(doc.context.stream(deflateSync(big), { Filter: 'FlateDecode' })),
    )
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { A: image.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    const found = findImages(reloaded)
    // measured would be 72 ppi too, so tell the two apart by the label
    expect((await measurePlacements(reloaded, found)).get(found[0]?.ref.tag ?? '')?.placement).toBe(
      'assumed-full-page',
    )
  })

  it('falls back on a malformed content stream', async () => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: 'q 306 0 0 306 0 0 cm /A Do Q (unterminated', images: { A: ref('a') } },
    ])
    expect(r.a?.placement).toBe('assumed-full-page')
  })

  it('takes the lower of the measured and the assumed value', async () => {
    const r = await placements({ a: [612, 792] }, ({ ref }) => [
      { content: 'q 36 0 0 36 0 0 cm /A Do Q (bad', images: { A: ref('a') } },
    ])
    // drawn 0.5 in wide would be 1224 ppi, the full page assumption is 72
    expect(r.a).toEqual({ ppi: 72, placement: 'assumed-full-page' })
  })
})

describe('measurePlacements — inline images and lookalike bytes', () => {
  it('ignores Do/cm inside inline-image data, strings and comments', async () => {
    const decoys = 'q 7200 0 0 7200 0 0 cm /A Do Q'
    const inline = Buffer.concat([
      Buffer.from('BI /W 2 /H 2 /CS /G /BPC 8 ID ', 'latin1'),
      Buffer.from(decoys, 'latin1'),
      Buffer.from([0, 255, 128, 10]),
      Buffer.from('\nEI\n', 'latin1'),
    ])
    const content = Buffer.concat([
      Buffer.from(
        `q 144 0 0 144 0 0 cm /A Do Q\n(${decoys})\n% ${decoys}\n<2f41> Tj\nq `,
        'latin1',
      ),
      inline,
      Buffer.from(' Q', 'latin1'),
    ])
    const r = await placements({ a: 600 }, ({ ref }) => [{ content, images: { A: ref('a') } }])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })
})

describe('measurePlacements — safety', () => {
  it('never mutates the document and never throws on an image no page reaches', async () => {
    const doc = await PDFDocument.create()
    await doc.embedJpg(await flat(100, 100))
    const reloaded = await PDFDocument.load(await doc.save())
    const before = await reloaded.save()
    await expect(measurePlacements(reloaded, findImages(reloaded))).resolves.toBeDefined()
    expect((await reloaded.save()).length).toBe(before.length)
  })
})

/** 1e60 as plain digits (PDF has no exponent notation; the scanner reads at most 64 characters per number). */
const BIG = `1${'0'.repeat(60)}`
const BIG_CM = `${BIG} 0 0 ${BIG} 0 0 cm`
const DRAW = 'q 144 0 0 144 0 0 cm /Im0 Do Q'
const placementOf = (
  result: Record<string, ImagePlacement | undefined>,
  name = 'a',
): ImagePlacement | undefined => result[name]

describe('measurePlacements — one document-wide work meter', () => {
  it('measures many pages that share one /XObject dictionary (it is decoded once)', async () => {
    const r = await placements(
      { a: 600 },
      ({ doc, ref }) => {
        const entries: Record<string, number | PDFRef> = { Im0: ref('a') }
        for (let i = 0; i < 100; i += 1) entries[`J${i}`] = i
        const shared = doc.context.register(doc.context.obj(entries))
        return Array.from({ length: 100 }, () => ({
          content: DRAW,
          resources: { XObject: shared },
        }))
      },
      { limits: { documentWork: 5_000 } },
    )
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })

  it('assumes every image when one big /XObject dictionary is over the budget', async () => {
    const started = Date.now()
    const r = await placements(
      { a: 600 },
      ({ ref }) => {
        const entries: Record<string, number | PDFRef> = { Im0: ref('a') }
        for (let i = 0; i < 20_000; i += 1) entries[`J${i}`] = i
        return [{ content: DRAW, resources: { XObject: entries } }]
      },
      { limits: { documentWork: 1_000 } },
    )
    expect(placementOf(r)?.placement).toBe('assumed-full-page')
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('assumes every image when many pages each reach many images exceed the budget', async () => {
    const sizes = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`i${i}`, i + 1]))
    const r = await placements(
      sizes,
      ({ doc, ref }) => {
        const entries: Record<string, PDFRef> = {}
        for (let i = 0; i < 60; i += 1) entries[`Im${i}`] = ref(`i${i}`)
        const shared = doc.context.register(doc.context.obj(entries))
        return Array.from({ length: 100 }, () => ({
          content: 'q 144 0 0 144 0 0 cm /Im59 Do Q',
          resources: { XObject: shared },
        }))
      },
      { limits: { documentWork: 3_000 } },
    )
    for (const name of Object.keys(sizes))
      expect(placementOf(r, name)?.placement).toBe('assumed-full-page')
  })

  it('assumes every image when pages whose objects cannot be read exhaust the budget', async () => {
    const r = await placements(
      { a: 600 },
      ({ ref }) => [
        { content: DRAW, images: { Im0: ref('a') } },
        ...Array.from({ length: 1_000 }, () => ({
          content: '',
          pageEntries: { UserUnit: 'NotANumber' },
        })),
      ],
      { limits: { documentWork: 500 } },
    )
    expect(placementOf(r)?.placement).toBe('assumed-full-page')
  })

  it('reads at most six entries of a form /Matrix, however long the array is', async () => {
    const lookup = vi.spyOn(PDFArray.prototype, 'lookupMaybe')
    try {
      const r = await placements({ a: 600 }, ({ ref, form }) => [
        {
          content: 'q /F Do Q',
          forms: {
            F: form('/Im0 Do', {
              Matrix: Array.from({ length: 100_000 }, () => 1),
              Resources: { XObject: { Im0: ref('a') } },
            }),
          },
        },
      ])
      expect(placementOf(r)?.placement).toBe('assumed-full-page')
      expect(lookup.mock.calls.length).toBeLessThan(100)
    } finally {
      lookup.mockRestore()
    }
  })

  describe('failed inflates are charged in proportion to their input', () => {
    const bomb = (doc: PDFDocument): PDFRef =>
      doc.context.register(
        doc.context.stream(deflateSync(Buffer.alloc(MAX_CONTENT_BYTES + 1024)), {
          Filter: 'FlateDecode',
        }),
      )
    // A bomb deflates to ~33 KB, so it is charged ~2 MiB: two exhaust a 3 MiB budget, one does not.
    const limits = { documentScanBytes: 3 * 1024 * 1024 }

    it('a flood of bombs exhausts the budget', async () => {
      const r = await placements(
        { a: 600 },
        ({ ref, doc }) => [
          { content: DRAW, images: { Im0: ref('a') } },
          { content: '', contentRef: bomb(doc) },
          { content: '', contentRef: bomb(doc) },
        ],
        { limits },
      )
      expect(placementOf(r)?.placement).toBe('assumed-full-page')
    })

    it('one damaged stream in an honest file leaves the rest measured', async () => {
      const r = await placements(
        { a: 600 },
        ({ ref, doc }) => [
          { content: '', contentRef: bomb(doc) },
          { content: DRAW, images: { Im0: ref('a') } },
        ],
        { limits },
      )
      expect(placementOf(r)?.placement).toBe('measured')
    })
  })

  it('stops promptly when the signal aborts inside the page loop', async () => {
    const controller = new AbortController()
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(100, 100))
    for (let i = 0; i < 3; i += 1) {
      const page = doc.addPage([100, 100])
      page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image.ref } }))
    }
    const reloaded = await PDFDocument.load(await doc.save())
    controller.abort()
    await expect(
      measurePlacements(reloaded, findImages(reloaded), { signal: controller.signal }),
    ).rejects.toThrow()
  })
})

/** A document whose page tree is `levels` Pages nodes over one leaf drawing the image; see `shape`. */
async function treeDocument(
  shape: 'dag' | 'chain' | 'cycle',
  levels: number,
): Promise<{ doc: PDFDocument; images: ReturnType<typeof findImages> }> {
  const doc = await PDFDocument.create()
  const image = await doc.embedJpg(await flat(600, 600))
  const leaf = doc.addPage([612, 792])
  leaf.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(DRAW)))
  leaf.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image.ref } }))
  let child: PDFRef = leaf.ref
  const nodes: PDFRef[] = []
  for (let i = 0; i < levels; i += 1) {
    const node = doc.context.obj({
      Type: 'Pages',
      Kids: [child, ...(shape === 'dag' ? [child] : [])],
    })
    child = doc.context.register(node)
    nodes.push(child)
  }
  if (shape === 'cycle') {
    const first = doc.context.lookup(nodes[0] as PDFRef, PDFDict)
    first.set(PDFName.of('Kids'), doc.context.obj([leaf.ref, child]))
  }
  doc.catalog.set(PDFName.of('Pages'), child)
  const reloaded = await PDFDocument.load(await doc.save())
  return { doc: reloaded, images: findImages(reloaded) }
}

describe('measurePlacements — the page tree is walked, not expanded', () => {
  it('returns at once for a shared-subtree page tree 25 levels deep, every image assumed', async () => {
    const { doc, images } = await treeDocument('dag', 25)
    const started = Date.now()
    const out = await measurePlacements(doc, images)
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(out.get(images[0]?.ref.tag ?? '')?.placement).toBe('assumed-full-page')
  })

  it('refuses a cyclic page tree', async () => {
    const { doc, images } = await treeDocument('cycle', 3)
    expect((await measurePlacements(doc, images)).get(images[0]?.ref.tag ?? '')?.placement).toBe(
      'assumed-full-page',
    )
  })

  it('refuses a tree deeper than the depth cap, and still measures one within it', async () => {
    const deep = await treeDocument('chain', 12)
    const tag = deep.images[0]?.ref.tag ?? ''
    expect(
      (await measurePlacements(deep.doc, deep.images, { limits: { maxTreeDepth: 5 } })).get(tag)
        ?.placement,
    ).toBe('assumed-full-page')
    expect((await measurePlacements(deep.doc, deep.images)).get(tag)).toEqual({
      ppi: 300,
      placement: 'measured',
    })
  })

  it('refuses a document over the page cap', async () => {
    const r = await placements(
      { a: 600 },
      ({ ref }) => Array.from({ length: 3 }, () => ({ content: DRAW, images: { Im0: ref('a') } })),
      { limits: { maxPages: 2 } },
    )
    expect(placementOf(r)?.placement).toBe('assumed-full-page')
  })

  it('refuses a node reached twice even when every cap is respected', async () => {
    const { doc, images } = await treeDocument('chain', 1)
    const root = doc.catalog.lookup(PDFName.of('Pages'), PDFDict)
    const kid = root.lookup(PDFName.of('Kids'), PDFArray).get(0)
    root.set(PDFName.of('Kids'), doc.context.obj([kid, kid]))
    expect((await measurePlacements(doc, images)).get(images[0]?.ref.tag ?? '')?.placement).toBe(
      'assumed-full-page',
    )
  })

  it('refuses a malformed node (a kid that is not a dictionary)', async () => {
    const { doc, images } = await treeDocument('chain', 1)
    const root = doc.catalog.lookup(PDFName.of('Pages'), PDFDict)
    root.set(PDFName.of('Kids'), doc.context.obj([42]))
    expect((await measurePlacements(doc, images)).get(images[0]?.ref.tag ?? '')).toEqual({
      ppi: 0,
      placement: 'assumed-full-page',
    })
  })

  it('measures a multi-level tree, inheriting /Resources and /MediaBox down the path', async () => {
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(600, 600))
    const leaf = doc.addPage()
    leaf.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(DRAW)))
    leaf.node.delete(PDFName.of('MediaBox'))
    leaf.node.delete(PDFName.of('Resources'))
    const middle = doc.context.register(
      doc.context.obj({
        Type: 'Pages',
        Kids: [leaf.ref],
        MediaBox: [0, 0, 144, 144],
        Resources: { XObject: { Im0: image.ref } },
      }),
    )
    const root = doc.context.register(doc.context.obj({ Type: 'Pages', Kids: [middle] }))
    doc.catalog.set(PDFName.of('Pages'), root)
    const reloaded = await PDFDocument.load(await doc.save())
    const images = findImages(reloaded)
    const tag = images[0]?.ref.tag ?? ''
    expect((await measurePlacements(reloaded, images)).get(tag)).toEqual({
      ppi: 300,
      placement: 'measured',
    })
    // the inherited 2 in MediaBox also drives the fallback for an undrawn image
    leaf.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('')))
    const undrawn = await PDFDocument.load(await reloaded.save())
    const found = findImages(undrawn)
    expect((await measurePlacements(undrawn, found)).get(found[0]?.ref.tag ?? '')?.placement).toBe(
      'measured',
    )
  })
})

describe('measurePlacements — edge figures', () => {
  it('records ppi 0 (not nothing) when chained cm overflow the drawn size', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      {
        content: `q ${BIG_CM} ${BIG_CM} ${BIG_CM} ${BIG_CM} ${BIG_CM} ${BIG_CM} /Im0 Do Q`, // 1e360 overflows
        images: { Im0: ref('a') },
      },
    ])
    expect(placementOf(r)).toEqual({ ppi: 0, placement: 'measured' })
  })

  it("uses the page's real geometry (its UserUnit) for a poisoned page, unit 1 only when UserUnit is bad", async () => {
    const poisoned = { Resources: { XObject: 5 } } // a wrong-typed /XObject: pdf-lib throws reading it
    const withUnit = await placements({ a: 1700 }, () => [
      { content: '', userUnit: 2, pageEntries: poisoned as never, resources: { XObject: 5 } },
    ])
    // 612x792 pt at unit 2 is 17 x 22 in: 1700 px / 22 in on the longer side is 77 ppi
    expect(ppi(withUnit.a)).toBe(77)
    const badUnit = await placements({ a: 1700 }, () => [
      { content: '', pageEntries: { UserUnit: 'x' }, resources: { XObject: 5 } },
    ])
    expect(ppi(badUnit.a)).toBe(155) // unit 1: 1700 / 11 in
  })

  it('takes the lowest full-page figure over several poisoned pages', async () => {
    const r = await placements({ a: 1000 }, () => [
      { content: '', size: [612, 792], resources: { XObject: 5 } },
      { content: '', size: [288, 1008], resources: { XObject: 5 } },
    ])
    expect(ppi(r.a)).toBe(71) // 1000 px over the 14 in side of the second page
  })

  /** A one-page document with an undrawn image whose page is edited in memory (pdf-lib cannot write 1e-323). */
  async function editedPage(edit: (page: PDFDict) => void): Promise<ImagePlacement | undefined> {
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(612, 612))
    const page = doc.addPage([612, 792])
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    edit(reloaded.getPages()[0]?.node as PDFDict)
    const found = findImages(reloaded)
    return (await measurePlacements(reloaded, found)).get(found[0]?.ref.tag ?? '')
  }

  it('treats a page box too small to invert as unreadable (the default page), never non-finite', async () => {
    const placement = await editedPage((node) =>
      node.set(PDFName.of('MediaBox'), PDFArray.withContext(node.context)),
    )
    expect(ppi(placement)).toBe(56) // unreadable box: the 612 x 792 default; 612 px over its 11 in side
    const tiny = await editedPage((node) => {
      const box = PDFArray.withContext(node.context)
      for (const n of [0, 0, 1e-323, 1e-323]) box.push(node.context.obj(n))
      node.set(PDFName.of('MediaBox'), box)
    })
    expect(ppi(tiny)).toBe(56)
  })

  it('never reports a non-finite full-page figure (a UserUnit that underflows the page)', async () => {
    const placement = await editedPage((node) =>
      node.set(PDFName.of('UserUnit'), node.context.obj(1e-320)),
    )
    expect(placement).toEqual({ ppi: 0, placement: 'assumed-full-page' })
  })
})

describe('measurePlacements — inflated output is metered and measurement yields', () => {
  it('hands control back while one stream holds few operators with long operand runs', async () => {
    // 400 operators, each after 4,000 numbers: seconds of tokenizing with too few operators for a count-based
    // pause. A clock check after every operator still yields several times.
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(100, 100))
    const page = doc.addPage([612, 792])
    const body = `${'1 '.repeat(4000)}n\n`.repeat(400)
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(
        doc.context.stream(deflateSync(Buffer.from(body)), { Filter: 'FlateDecode' }),
      ),
    )
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    const yields = vi.spyOn(globalThis, 'setImmediate')
    try {
      await measurePlacements(reloaded, findImages(reloaded))
      // One forced yield per page; the rest come from the clock check between operators.
      expect(yields.mock.calls.length).toBeGreaterThanOrEqual(3)
    } finally {
      yields.mockRestore()
    }
  })

  /** A stream of `length` spaces, deflated: tiny on disk, the cap when inflated. */
  const spaces = (length: number): Buffer => deflateSync(Buffer.alloc(length, 0x20), { level: 9 })

  it('charges inflated output it never scans, so rotating cap-sized streams exhaust the budget', async () => {
    const doc = await PDFDocument.create()
    const churned = await doc.embedJpg(await flat(100, 100))
    const drawn = await doc.embedJpg(await flat(200, 200))
    const z = spaces(MAX_CONTENT_BYTES - 16)
    const streams = Array.from({ length: 5 }, () =>
      doc.context.register(doc.context.stream(z, { Filter: 'FlateDecode' })),
    )
    for (let i = 0; i < 400; i += 1) {
      const page = doc.addPage([612, 792])
      // the second entry is not a stream: the array is refused after its first stream inflated
      page.node.set(PDFName.of('Contents'), doc.context.obj([streams[i % 5] as PDFRef, 0]))
      page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: churned.ref } }))
    }
    // A last, honest page draws a second image. Only an exhausted budget can leave it unmeasured: the
    // churned pages above reach only the first image.
    const last = doc.addPage([612, 792])
    last.node.set(
      PDFName.of('Contents'),
      doc.context.register(doc.context.stream('q 200 0 0 200 0 0 cm /Im1 Do Q')),
    )
    last.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im1: drawn.ref } }))
    const reloaded = await PDFDocument.load(await doc.save())
    const found = findImages(reloaded)
    const out = await measurePlacements(reloaded, found)
    const tagOf = (width: number): string => found.find((i) => i.width === width)?.ref.tag ?? ''
    expect(out.get(tagOf(100))?.placement).toBe('assumed-full-page')
    expect(out.get(tagOf(200))?.placement).toBe('assumed-full-page')
  })

  /** Many pages sharing one stream of operators, so a full measurement takes seconds. */
  async function longDocument(): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    const image = await doc.embedJpg(await flat(100, 100))
    const content = doc.context.register(
      doc.context.stream(deflateSync(Buffer.from('q Q\n'.repeat(1 << 20))), {
        Filter: 'FlateDecode',
      }),
    )
    for (let i = 0; i < 60; i += 1) {
      const page = doc.addPage([612, 792])
      page.node.set(PDFName.of('Contents'), content)
      page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Im0: image.ref } }))
    }
    return doc.save()
  }

  it('lets a timer-based signal fire in the middle of a long measurement', async () => {
    const reloaded = await PDFDocument.load(await longDocument())
    const started = Date.now()
    await expect(
      measurePlacements(reloaded, findImages(reloaded), { signal: AbortSignal.timeout(50) }),
    ).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('returns ABORTED from the adapter when --timeout fires during measurement', async () => {
    const started = Date.now()
    const result = await pdfAdapter.slim(await longDocument(), {
      plan: 'balanced',
      signal: AbortSignal.timeout(50),
    })
    expect(result.outcome.ok).toBe(false)
    if (!result.outcome.ok) expect(result.outcome.reason).toBe('ABORTED')
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('measurePlacements — forms nested past the depth cap poison the page', () => {
  it('never leaves an image drawn only beyond the cap measured at a higher ppi', async () => {
    const r = await placements({ a: 1200 }, ({ ref, form, doc }) => {
      let inner = form('q 576 0 0 576 0 0 cm /Im0 Do Q', {
        Resources: { XObject: { Im0: ref('a') } },
      })
      for (let i = 1; i < 9; i += 1) {
        inner = form('/F Do', { Resources: { XObject: { F: inner } } })
      }
      void doc
      return [
        { content: 'q 144 0 0 144 0 0 cm /Im0 Do Q', images: { Im0: ref('a') } }, // 600 ppi
        { content: '/F Do', forms: { F: inner } }, // 8 in wide, through 9 nested forms: 150 ppi
      ]
    })
    expect(r.a?.placement).toBe('assumed-full-page')
    expect(r.a?.ppi).toBeLessThanOrEqual(150)
  })
})

describe('measurePlacements — names with escapes', () => {
  it('makes a page unreadable for a megabyte of #41 escapes, quickly', async () => {
    const huge = `/${'#41'.repeat(1 << 20)}`
    const started = Date.now()
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: `q 144 0 0 144 0 0 cm ${huge} Do /Im0 Do Q`, images: { Im0: ref('a') } },
    ])
    expect(Date.now() - started).toBeLessThan(2000)
    expect(r.a?.placement).toBe('assumed-full-page')
  })
})

function contentsWithNull(doc: PDFDocument): PDFArray {
  const array = PDFArray.withContext(doc.context)
  array.push(doc.context.register(doc.context.stream(DRAW)))
  array.push(PDFNull)
  return array
}

describe('measurePlacements — null decode parameters', () => {
  it('reads a content stream with /DecodeParms null or [null] as having none', async () => {
    for (const parms of ['null', '[null]']) {
      const r = await placements({ a: 600 }, ({ ref, doc }) => {
        const content = doc.context.register(doc.context.stream(Buffer.from(DRAW), {}))
        const stream = doc.context.lookup(content) as PDFRawStream
        const value = PDFArray.withContext(doc.context)
        value.push(PDFNull)
        stream.dict.set(PDFName.of('DecodeParms'), parms === 'null' ? PDFNull : value)
        return [{ content: '', contentRef: content, images: { Im0: ref('a') } }]
      })
      expect(r.a, parms).toEqual({ ppi: 300, placement: 'measured' })
    }
  })

  it('skips null entries of a /Contents array', async () => {
    const r = await placements({ a: 600 }, ({ ref, doc }) => [
      {
        content: '',
        contentRef: doc.context.register(contentsWithNull(doc)),
        images: { Im0: ref('a') },
      },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
  })
})
