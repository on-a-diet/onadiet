import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, type PDFRawStream, type PDFRef } from 'pdf-lib'
import sharp from 'sharp'
import { findImages } from '../src/pdf-images'
import { MAX_CONTENT_BYTES, measurePlacements, type ImagePlacement } from '../src/placement'

/** A tiny flat JPEG of the given pixel size (placement only needs the dimensions). */
async function flat(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#888' } })
    .jpeg()
    .toBuffer()
}

type Content = string | Uint8Array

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
}

const bytesOf = (c: Content): Uint8Array => (typeof c === 'string' ? Buffer.from(c, 'latin1') : c)

/** Build a PDF through `build`, save and reload it, and return its placements by image pixel width. */
async function placements(
  images: Readonly<Record<string, number | [number, number]>>,
  build: (ctx: {
    doc: PDFDocument
    ref: (name: string) => PDFRef
    form: (content: Content, dict: Record<string, unknown>) => PDFRef
  }) => PageSpec[],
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
  const form = (content: Content, dict: Record<string, unknown>): PDFRef =>
    doc.context.register(
      doc.context.flateStream(bytesOf(content), {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 9999, 9999],
        ...dict,
      }),
    )
  for (const spec of build({ doc, ref, form })) {
    const page = doc.addPage(spec.size ?? [612, 792])
    const contents = Array.isArray(spec.content) ? spec.content : [spec.content as Content]
    page.node.set(
      PDFName.of('Contents'),
      doc.context.obj(contents.map((c) => doc.context.register(doc.context.stream(bytesOf(c))))),
    )
    const xobjects: Record<string, PDFRef> = { ...spec.images, ...spec.forms }
    page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: xobjects }))
    if (spec.cropBox !== undefined) page.setCropBox(...spec.cropBox)
    if (spec.userUnit !== undefined)
      page.node.set(PDFName.of('UserUnit'), doc.context.obj(spec.userUnit))
  }
  const reloaded = await PDFDocument.load(await doc.save())
  const found = findImages(reloaded)
  const byTag = measurePlacements(reloaded, found)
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

  it('ignores a cm without exactly six numbers and a zero-size drawing', async () => {
    const r = await placements({ a: 600, b: 300 }, ({ ref }) => [
      {
        content: 'q 144 0 0 144 0 cm 1 2 3 4 5 6 7 cm /A Do /B Do Q q 0 0 0 0 0 0 cm /B Do Q',
        images: { A: ref('a'), B: ref('b') },
      },
    ])
    // neither malformed cm changed the identity CTM, so each image is drawn 1 pt wide; the later
    // zero-size drawing of B is ignored rather than recorded as infinite resolution
    expect(r.a).toEqual({ ppi: 600 * 72, placement: 'measured' })
    expect(r.b).toEqual({ ppi: 300 * 72, placement: 'measured' })
  })

  it('concatenates a /Contents array with whitespace between streams', async () => {
    const r = await placements({ a: 600 }, ({ ref }) => [
      { content: ['q 144 0 0 144 0 0 cm', '/A Do Q'], images: { A: ref('a') } },
    ])
    expect(r.a).toEqual({ ppi: 300, placement: 'measured' })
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
  it('assumes the CropBox for an image reachable but never drawn', async () => {
    const r = await placements({ a: 306 }, ({ ref }) => [
      { content: '', images: { A: ref('a') }, cropBox: [0, 0, 306, 306] },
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
