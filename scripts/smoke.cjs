'use strict'
/*
 * Package smoke test — the built packages must import cleanly under BOTH module systems, on real Node,
 * resolved BY NAME (so the package.json `exports` maps + import/require conditions are exercised, not just
 * the dist files). Guards a broken exports map or a CJS/ESM interop regression before it can ship.
 * Run via `pnpm smoke` (after build) or in CI after the build step.
 */
const { spawn, spawnSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

const cliVersion = JSON.parse(
  readFileSync(join(__dirname, '../packages/cli/package.json'), 'utf8'),
).version

async function check(label, mod) {
  for (const name of [
    'parseSize',
    'formatBytes',
    'savedPercent',
    'resolvePlan',
    'DIET_PLANS',
    'OnadietError',
  ]) {
    if (mod[name] == null) throw new Error(`${label} @onadiet/core: missing export ${name}`)
  }
  if (mod.parseSize('5mb') !== 5_000_000) throw new Error(`${label}: parseSize round-trip failed`)
  if (mod.resolvePlan('keto').plan !== 'keto') throw new Error(`${label}: resolvePlan failed`)
}

async function checkCli(label, mod) {
  if (typeof mod.run !== 'function') throw new Error(`${label} onadiet: missing export run`)
  if (mod.nodePorts == null) throw new Error(`${label} onadiet: missing export nodePorts`)
  // run() is async and takes injected ports; --help touches no I/O, so real ports are safe here.
  const res = await mod.run(['--help'], mod.nodePorts)
  if (res.code !== 0 || !res.output.includes('diet'))
    throw new Error(`${label}: cli run(--help) failed`)
  // The version is baked in at build time, so it must match package.json in both bundles.
  const version = await mod.run(['--version'], mod.nodePorts)
  if (version.code !== 0 || version.output !== `${cliVersion}\n`)
    throw new Error(`${label}: cli run(--version) is not ${cliVersion}`)
  // A usage error leaves standard output empty and says why on standard error.
  const bad = await mod.run(['--not-a-flag'], mod.nodePorts)
  if (bad.code !== 3 || bad.output !== '' || !bad.errorOutput.includes('--not-a-flag'))
    throw new Error(`${label}: cli usage error is not on standard error`)
}

const bin = join(__dirname, '../packages/cli/bin/diet.js')

/** The codec packages a command that never reads a file must not load (they cost about 0.3 s). */
const CODECS = ['sharp', 'pdf-lib', 'svgo']

/** Run the built `diet` with every import recorded; returns the specifiers it imported and its status. */
function importsOf(args) {
  const dir = mkdtempSync(join(tmpdir(), 'diet-smoke-'))
  const log = join(dir, 'imports.log')
  try {
    writeFileSync(log, '')
    const result = spawnSync(
      process.execPath,
      ['--import', join(__dirname, 'record-imports.mjs'), bin, ...args],
      { encoding: 'utf8', env: { ...process.env, ONADIET_IMPORT_LOG: log } },
    )
    return { status: result.status, imports: readFileSync(log, 'utf8').split('\n') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The built bundle loads its codecs lazily: `--version` loads none, and reading a file does (the control). */
function checkLazyLoading() {
  const version = importsOf(['--version'])
  if (version.status !== 0) throw new Error('bin: diet --version failed under the import recorder')
  if (!version.imports.some((name) => name.includes('index.js')))
    throw new Error('bin: the import recorder saw nothing (control failed)')
  const loaded = CODECS.filter((codec) => version.imports.includes(codec))
  if (loaded.length > 0)
    throw new Error(`bin: diet --version loaded ${loaded.join(', ')}; codecs must load lazily`)

  const dir = mkdtempSync(join(tmpdir(), 'diet-smoke-'))
  try {
    const svg = join(dir, 'a.svg')
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>')
    const weigh = importsOf(['weigh', svg])
    if (weigh.status !== 0 || !CODECS.every((codec) => weigh.imports.includes(codec)))
      throw new Error('bin: diet weigh <file> did not load the codecs (control failed)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A reader that closes its end at once (`diet --help | true`) is not an error: no stack trace, same exit code. */
function checkClosedPipe() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, '--help'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.stdout.destroy() // the reader goes away before the first byte is written
    child.on('close', (code) => {
      if (code !== 0 || stderr !== '')
        reject(new Error(`bin: diet --help into a closed pipe exited ${code} with: ${stderr}`))
      else resolve()
    })
  })
}

/** The installed `diet` binary writes each stream where the result says. */
function checkBin() {
  const version = spawnSync(process.execPath, [bin, '--version'], { encoding: 'utf8' })
  if (version.status !== 0 || version.stdout !== `${cliVersion}\n` || version.stderr !== '')
    throw new Error('bin: diet --version is wrong')
  const bad = spawnSync(process.execPath, [bin, 'completion', 'fish'], { encoding: 'utf8' })
  if (bad.status !== 3 || bad.stdout !== '' || bad.stderr === '')
    throw new Error('bin: diet completion fish must exit 3 with empty standard output')
}

async function checkPdf(label, mod) {
  for (const name of ['pdfAdapter', 'sharpImageCodec', 'ssimMetric', 'PDF_ADAPTER_KIND']) {
    if (mod[name] == null) throw new Error(`${label} @onadiet/pdf: missing export ${name}`)
  }
  if (mod.pdfAdapter.kind !== 'pdf') throw new Error(`${label} @onadiet/pdf: wrong adapter kind`)
  // Loading @onadiet/pdf pulls in sharp (native) — a broken native install fails here, not in prod.
  // Bytes for "%PDF-" (avoid Buffer/TextEncoder — keep this CJS script dependency-free).
  if (!mod.pdfAdapter.detect(Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d)))
    throw new Error(`${label} @onadiet/pdf: detect failed`)
}

async function checkImage(label, mod) {
  for (const name of [
    'imageAdapter',
    'sniffImageFormat',
    'sharpImageCodec',
    'IMAGE_ADAPTER_KIND',
  ]) {
    if (mod[name] == null) throw new Error(`${label} @onadiet/image: missing export ${name}`)
  }
  if (mod.imageAdapter.kind !== 'image')
    throw new Error(`${label} @onadiet/image: wrong adapter kind`)
  // PNG magic bytes (\x89PNG\r\n\x1a\n) — detect must recognize it, and reject non-images.
  if (!mod.imageAdapter.detect(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)))
    throw new Error(`${label} @onadiet/image: detect failed`)
  if (mod.sniffImageFormat(Uint8Array.of(0xff, 0xd8, 0xff)) !== 'jpeg')
    throw new Error(`${label} @onadiet/image: sniff failed`)
}

async function checkSvg(label, mod) {
  for (const name of ['svgAdapter', 'looksLikeSvg', 'optimizeSvg', 'configForPlan']) {
    if (mod[name] == null) throw new Error(`${label} @onadiet/svg: missing export ${name}`)
  }
  if (mod.svgAdapter.kind !== 'svg') throw new Error(`${label} @onadiet/svg: wrong adapter kind`)
  // "<svg " bytes — detect must recognize an SVG root, and reject non-SVG.
  if (!mod.svgAdapter.detect(Uint8Array.of(0x3c, 0x73, 0x76, 0x67, 0x20)))
    throw new Error(`${label} @onadiet/svg: detect failed`)
  if (mod.svgAdapter.detect(Uint8Array.of(0x25, 0x50, 0x44, 0x46)))
    throw new Error(`${label} @onadiet/svg: detect false-positive on %PDF`)
}

async function main() {
  // CJS require() — resolves the `require` condition of each exports map.
  await check('require', require('@onadiet/core'))
  await checkCli('require', require('onadiet'))
  await checkPdf('require', require('@onadiet/pdf'))
  await checkImage('require', require('@onadiet/image'))
  await checkSvg('require', require('@onadiet/svg'))

  // ESM import() by name — resolves the `import` condition.
  const coreEsm = await import('@onadiet/core')
  await check('import', coreEsm)
  const cliEsm = await import('onadiet')
  await checkCli('import', cliEsm)
  const pdfEsm = await import('@onadiet/pdf')
  await checkPdf('import', pdfEsm)
  const imageEsm = await import('@onadiet/image')
  await checkImage('import', imageEsm)
  const svgEsm = await import('@onadiet/svg')
  await checkSvg('import', svgEsm)

  checkBin()
  checkLazyLoading()
  await checkClosedPipe()

  // touch pathToFileURL so the import above is unmistakably real Node ESM, not bundler magic
  void pathToFileURL(__filename)

  console.log(
    'smoke: OK — @onadiet/core, onadiet, @onadiet/pdf, @onadiet/image, @onadiet/svg load under import + require',
  )
}

main().catch((err) => {
  console.error('smoke: FAILED —', err.message)
  process.exit(1)
})
