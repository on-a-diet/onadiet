// Renders scripts/site/banner/banner.html to the two committed PNGs with the locally installed
// Chrome (headless, exact window size, device scale 1), then strips any alpha channel.
//   site/assets/og-banner.png        1200x630  (the og:image / twitter:image of every page)
//   site/assets/social-preview.png   1280x640  (GitHub: repository Settings -> Social preview)
//
// Usage: node scripts/site/render-banner.mjs
// CHROME_BIN overrides the Chrome path; the default is the macOS app.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripAlpha } from './opaque.mjs'
import { inspectPng } from './png.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
export const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
export const TARGETS = [
  { file: 'site/assets/og-banner.png', width: 1200, height: 630 },
  { file: 'site/assets/social-preview.png', width: 1280, height: 640 },
]

/** The Chrome argument list for one screenshot. Pure, so it is unit-tested. */
export function chromeArgs({ width, height, out, url }) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--default-background-color=131109ff',
    `--window-size=${width},${height}`,
    `--screenshot=${out}`,
    url,
  ]
}

/** Throw unless `png` is a whole, opaque PNG of exactly width x height. */
export function assertBanner(png, { width, height }, label = 'banner') {
  const r = inspectPng(png)
  if (!r.ok) throw new Error(`${label}: output is not a whole PNG (${r.error})`)
  if (r.hasAlpha) throw new Error(`${label}: output still has an alpha channel`)
  if (r.width !== width || r.height !== height) {
    throw new Error(`${label}: output is ${r.width}x${r.height}, expected ${width}x${height}`)
  }
}

export async function renderAll({ chrome = process.env.CHROME_BIN || DEFAULT_CHROME } = {}) {
  const url = pathToFileURL(path.join(HERE, 'banner/banner.html')).href
  const tmp = mkdtempSync(path.join(tmpdir(), 'onadiet-banner-'))
  try {
    for (const t of TARGETS) {
      const raw = path.join(tmp, 'raw.png')
      rmSync(raw, { force: true })
      const profile = path.join(tmp, 'profile')
      execFileSync(chrome, [`--user-data-dir=${profile}`, ...chromeArgs({ ...t, out: raw, url })], {
        stdio: 'ignore',
        timeout: 60_000,
      })
      const png = await stripAlpha(readFileSync(raw))
      assertBanner(png, t, t.file)
      writeFileSync(path.join(ROOT, t.file), png)
      console.log(`wrote ${t.file} (${t.width}x${t.height})`)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await renderAll()
}
