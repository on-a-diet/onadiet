/**
 * The compression engine, loaded on demand. The adapters pull in sharp, pdf-lib and svgo, which cost about
 * 0.3 s to load, so help, version, completion, checkup, usage errors and the stat-only commands (`check`,
 * folder `weigh`) never touch them: only a command that reads and slims a file calls {@link loadEngine}.
 */
import type { FormatAdapter } from '@onadiet/core'
import type { sniffImageFormat, extensionFor } from '@onadiet/image'

export interface Engine {
  /** First adapter whose sniff matches the input, or `null` if it is not a PDF, raster image or SVG. */
  readonly selectAdapter: (bytes: Uint8Array) => FormatAdapter | null
  readonly sniffImageFormat: typeof sniffImageFormat
  readonly extensionFor: typeof extensionFor
}

export async function loadEngine(): Promise<Engine> {
  const [{ pdfAdapter }, image, { svgAdapter }] = await Promise.all([
    import('@onadiet/pdf'),
    import('@onadiet/image'),
    import('@onadiet/svg'),
  ])
  const adapters: readonly FormatAdapter[] = [pdfAdapter, image.imageAdapter, svgAdapter]
  return {
    selectAdapter: (bytes) => adapters.find((adapter) => adapter.detect(bytes)) ?? null,
    sniffImageFormat: image.sniffImageFormat,
    extensionFor: image.extensionFor,
  }
}
