/**
 * The compression engine, loaded on demand. The adapters pull in sharp, pdf-lib and svgo, which cost about
 * 0.3 s to load, so help, version, completion, usage errors and the stat-only commands (`check`, folder
 * `weigh`) never touch them: only a command that reads and slims a file calls {@link loadEngine}, and
 * `diet checkup` loads each engine package on purpose, to report whether it can.
 */
import type { FormatAdapter } from '@onadiet/core'
import type { sniffImageFormat, extensionFor } from '@onadiet/image'

export interface Engine {
  /** First adapter whose sniff matches the input, or `null` if it is not a PDF, raster image or SVG. */
  readonly selectAdapter: (bytes: Uint8Array) => FormatAdapter | null
  readonly sniffImageFormat: typeof sniffImageFormat
  readonly extensionFor: typeof extensionFor
}

/** The engine packages `diet checkup` tries to load. */
export type EnginePackage = '@onadiet/pdf' | '@onadiet/image' | '@onadiet/svg'

/** Loads one engine package; injected so a test can make one fail without touching `node_modules`. */
export type PackageLoader = (name: EnginePackage) => Promise<unknown>

export const importPackage: PackageLoader = (name) => {
  switch (name) {
    case '@onadiet/pdf':
      return import('@onadiet/pdf')
    case '@onadiet/image':
      return import('@onadiet/image')
    case '@onadiet/svg':
      return import('@onadiet/svg')
  }
}

/** What `diet checkup` reports per engine, with the codecs behind it. */
const ENGINE_LABELS: Readonly<Record<EnginePackage, string>> = {
  '@onadiet/pdf': 'pdf (pdf-lib + sharp/mozjpeg)',
  '@onadiet/image': 'image (sharp: jpeg/png/webp/avif)',
  '@onadiet/svg': 'svg (svgo)',
}

/** One engine's checkup result: `ready`, or `not available: <first line of why it failed to load>`. */
export interface EngineStatus {
  readonly label: string
  readonly ready: boolean
  readonly status: string
}

/** Try to load every engine package, each on its own, so one failure does not hide the others. */
export async function checkEngines(load: PackageLoader = importPackage): Promise<EngineStatus[]> {
  const names = Object.keys(ENGINE_LABELS) as EnginePackage[]
  return Promise.all(
    names.map(async (name): Promise<EngineStatus> => {
      const label = ENGINE_LABELS[name]
      try {
        await load(name)
        return { label, ready: true, status: 'ready' }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        const reason = why.split('\n')[0]?.trim() ?? ''
        return { label, ready: false, status: `not available: ${reason || 'could not load'}` }
      }
    }),
  )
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
