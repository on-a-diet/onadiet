import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, type PDFRawStream, type PDFRef } from 'pdf-lib'
import sharp from 'sharp'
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
/** A raw value for pdf-lib's `context.obj` (numbers, names via strings, arrays, dictionaries, refs). */
type Raw = Parameters<PDFDocument['context']['obj']>[0]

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
  readonly pageEntries?: Readonly<Record<string, Raw>>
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
    form: (content: Content, dict: Record<string, Raw>) => PDFRef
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
  const form = (content: Content, dict: Record<string, Raw>): PDFRef =>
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
    for (const [key, value] of Object.entries(spec.pageEntries ?? {})) {
      page.node.set(PDFName.of(key), doc.context.obj(value))
    }
    if (spec.cropBox !== undefined) page.setCropBox(...spec.cropBox)
    if (spec.userUnit !== undefined)
      page.node.set(PDFName.of('UserUnit'), doc.context.obj(spec.userUnit))
  }
  const reloaded = await PDFDocument.load(await doc.save())
  const found = findImages(reloaded)
  const byTag = measurePlacements(reloaded, found, options)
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
    broken: Record<string, Raw>,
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

  it('lets a lower unreadable-page figure beat a measured one, but not a higher one', () => {
    expect(resolvePlacement({ ...none, drawn: 300, unreadable: 72, found: true })).toEqual({
      ppi: 72,
      placement: 'assumed-full-page',
    })
    expect(resolvePlacement({ ...none, drawn: 60, unreadable: 72, found: true })).toEqual({
      ppi: 60,
      placement: 'measured',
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
    const p = measurePlacements(reloaded, found).get(found[0]?.ref.tag ?? '')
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
    expect(measurePlacements(reloaded, found).get(found[0]?.ref.tag ?? '')?.placement).toBe(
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
    expect(measurePlacements(reloaded, found).get(found[0]?.ref.tag ?? '')?.placement).toBe(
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
    expect(() => measurePlacements(reloaded, findImages(reloaded))).not.toThrow()
    expect((await reloaded.save()).length).toBe(before.length)
  })
})
