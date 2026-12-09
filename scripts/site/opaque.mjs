// Make a PNG opaque RGB. sharp is a dependency of packages/image, not of the repo root, so it is
// resolved from that package's own manifest.
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'

const require = createRequire(
  fileURLToPath(new URL('../../packages/image/package.json', import.meta.url)),
)

/** Load sharp from packages/image, with a clear message when dependencies are not installed. */
export function loadSharp() {
  try {
    return require('sharp')
  } catch (e) {
    if (e?.code !== 'MODULE_NOT_FOUND') throw e
    throw new Error('sharp not found — run pnpm install', { cause: e })
  }
}

/** Re-encode a PNG buffer as 8-bit RGB with no alpha channel (flattened onto `background`). */
export async function stripAlpha(png, background = '#131109') {
  const sharp = loadSharp()
  return sharp(png)
    .flatten({ background })
    .removeAlpha()
    .toColourspace('srgb')
    .png({ compressionLevel: 9 })
    .toBuffer()
}
