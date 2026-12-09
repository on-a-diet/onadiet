/**
 * Builds SizeSearch {@link ImageLever}s from a PDF's embedded images.
 *
 * Each JPEG image is decoded once; its lever's `evaluate` re-encodes at the given params and scores quality
 * as SSIM of the candidate — resampled back to the original dimensions — against the original raster (so the
 * perceptual cost of *both* quality reduction and downscaling shows up). Evaluations are memoized by
 * `quality:scale`; `recodeToJpeg` is not part of the key because the codec always emits JPEG, so recode
 * variants of the same operating point are identical.
 *
 * Each lever carries the image's effective resolution (from {@link measurePlacements}) so the search can
 * keep it above the plan's readability minimum. Only a measured placement gives a real figure; an assumed or
 * missing one gives `0` (unknown), which under a minimum allows full-size re-encoding only. The pixel size
 * that resolution rests on comes from the decoded raster, never from the image dictionary: an image whose
 * dictionary disagrees with its pixels is left untouched on every plan.
 *
 * Only {@link PdfImage.slimmable} images (single-filter DCTDecode, Device or ICC-based gray/RGB, no decode parameters,
 * mask, or decode remap) are handled —
 * others are skipped and left untouched (re-encoding them would risk silent corruption).
 */
import {
  throwIfAborted,
  type Candidate,
  type EncodeParams,
  type ImageCodec,
  type ImageLever,
  type QualityMetric,
  type RasterImage,
} from '@onadiet/core'
import type { PdfImage } from './pdf-images'
import type { ImagePlacement } from './placement'
import { resampleRaster } from './image-codec'

/** A search lever paired with the source image and its decoded original raster (kept for the apply step). */
export interface PdfImageLever {
  readonly image: PdfImage
  readonly raster: RasterImage
  readonly lever: ImageLever
  /** Where the image is drawn (its effective resolution); absent when the document has no pages. */
  readonly placement: ImagePlacement | undefined
}

export async function buildImageLevers(
  images: readonly PdfImage[],
  codec: ImageCodec,
  metric: QualityMetric,
  signal?: AbortSignal,
  placements: ReadonlyMap<string, ImagePlacement> = new Map(),
): Promise<PdfImageLever[]> {
  const levers: PdfImageLever[] = []
  for (const image of images) {
    if (!image.slimmable) continue // see PdfImage.slimmable for what qualifies
    throwIfAborted(signal) // decoding every embedded image is unbounded work on a big deck — stay cancellable
    let raster: RasterImage
    try {
      raster = await codec.decode(image.stream.contents)
    } catch {
      continue // unreadable (corrupt) — leave the image untouched
    }
    // The image keeps its /ColorSpace, so the JPEG must really have that many channels (a gray JPEG under an
    // RGB colorspace, or the reverse, is malformed — leave it untouched).
    if (raster.channels !== image.colorComponents) continue
    // The placement was measured from the dictionary's /Width and /Height; if the pixels disagree (or the
    // dictionary has none) the measured resolution cannot be trusted — leave the image untouched.
    if (raster.width !== image.width || raster.height !== image.height) continue

    const cache = new Map<string, Promise<Candidate>>()
    const evaluate = (params: EncodeParams): Promise<Candidate> => {
      const key = `${params.quality}:${params.scale}`
      let pending = cache.get(key)
      if (pending === undefined) {
        pending = evaluateOne(raster, params, codec, metric)
        cache.set(key, pending)
      }
      return pending
    }

    const placement = placements.get(image.ref.tag)
    levers.push({
      image,
      raster,
      placement,
      lever: {
        id: image.ref.tag,
        originalBytes: image.bytes,
        ppi: placement?.placement === 'measured' ? placement.ppi : 0, // 0: unknown, so never downscaled under a minimum
        evaluate,
      },
    })
  }
  return levers
}

async function evaluateOne(
  raster: RasterImage,
  params: EncodeParams,
  codec: ImageCodec,
  metric: QualityMetric,
): Promise<Candidate> {
  const encoded = await codec.encode(raster, params)
  const decoded = await codec.decode(encoded)
  const comparable =
    decoded.width === raster.width && decoded.height === raster.height
      ? decoded
      : await resampleRaster(decoded, raster.width, raster.height)
  return { params, bytes: encoded.length, quality: metric.measure(raster, comparable) }
}
