import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { run } from '../src/index'
import { formatWhen, numbered } from '../src/names'
import { fakeWorld } from './fake-ports'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const svg = enc(
  '<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
    '<metadata>m</metadata><rect x="10.0000" y="10.0000" width="80" height="80"/></svg>',
)
/** An SVG with nothing to remove: slimming keeps the original, so nothing is written. */
const tidySvg = enc('<svg xmlns="http://www.w3.org/2000/svg"/>')
const old = enc('an earlier output')

async function gradientPng(): Promise<Uint8Array> {
  const w = 240
  const raw = Buffer.alloc(w * w * 3)
  for (let y = 0; y < w; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3
      raw[i] = Math.round((x * 255) / (w - 1))
      raw[i + 1] = Math.round((y * 255) / (w - 1))
      raw[i + 2] = 128
    }
  }
  return sharp(raw, { raw: { width: w, height: w, channels: 3 } })
    .png()
    .toBuffer()
}

const ASK_FILE = 'Replace it, rename the new file, or cancel? [r/n/C] '
const existsLine = (name: string): RegExp =>
  new RegExp(
    `^${name.replace(/[.]/g, '\\.')} already exists \\(\\d+(\\.\\d+)? [KM]?B, today \\d\\d:\\d\\d\\)\\.\\n`,
  )

describe('default names carry the plan', () => {
  it('names the default plan too: logo.svg → logo-balanced-diet.svg beside the input', async () => {
    const { ports, world } = fakeWorld({ 'in/logo.svg': svg })
    const res = await run(['in/logo.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual(['in/logo-balanced-diet.svg'])
    expect(res.output).toContain('→ in/logo-balanced-diet.svg')
  })

  it('names the chosen plan: --plan keto → logo-keto-diet.svg, side by side with another plan', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    await run(['logo.svg', '--plan', 'keto'], ports)
    await run(['logo.svg', '--plan', 'cleanse'], ports)
    expect(world.writes).toEqual(['logo-keto-diet.svg', 'logo-cleanse-diet.svg'])
  })

  it('does not put --fast in the name', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    await run(['logo.svg', '--fast', '--plan', 'keto'], ports)
    expect(world.writes).toEqual(['logo-keto-diet.svg'])
  })

  it('an image that switches format keeps the extension that follows the bytes: a-keto-diet.webp', async () => {
    const { ports, world } = fakeWorld({ 'a.png': await gradientPng() })
    const res = await run(['a.png', '--plan', 'keto', '--format', 'webp'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual(['a-keto-diet.webp'])
  })

  it('a folder goes to <dir>-<plan>-diet beside it; files inside keep their names', async () => {
    const { ports, world } = fakeWorld({ 'pics/a.svg': svg, 'pics/n.txt': enc('hi') })
    const res = await run(['pics', '--plan', 'keto'], ports)
    expect(res.code).toBe(0)
    const out = `${resolve('pics')}-keto-diet`
    expect([...world.writes].sort()).toEqual([`${out}/a.svg`, `${out}/n.txt`])
  })

  it('--to-each is not in the folder name', async () => {
    const { ports, world } = fakeWorld({ 'pics/a.svg': svg })
    await run(['pics', '--to-each', '50kb'], ports)
    expect(world.writes).toEqual([`${resolve('pics')}-balanced-diet/a.svg`])
  })

  it('--out keeps the original name inside that folder', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    await run(['logo.svg', '--out', 'slim', '--plan', 'keto'], ports)
    expect(world.writes).toEqual(['slim/logo.svg'])
  })
})

describe('named destinations replace without asking', () => {
  it('-o names the output exactly', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    const res = await run(['logo.svg', '-o', 'small.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual(['small.svg'])
  })

  it('-o replaces an existing file silently, even with a person at the terminal', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg, 'small.svg': old }, { interactive: true })
    const res = await run(['logo.svg', '--output', 'small.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.files.get('small.svg')).not.toEqual(old)
  })

  it('--out replaces a same-named file silently', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'slim/logo.svg': old },
      { interactive: true },
    )
    const res = await run(['logo.svg', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.files.get('slim/logo.svg')).not.toEqual(old)
  })

  it('--if-exists does not apply to a named destination', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg, 'small.svg': old })
    const res = await run(['logo.svg', '-o', 'small.svg', '--if-exists', 'stop'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual(['small.svg'])
  })

  it('never writes over the input: -o naming the input is refused with exit 4', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    const res = await run(['logo.svg', '-o', 'logo.svg'], ports)
    expect(res.code).toBe(4)
    expect(res.output).toContain('refusing to overwrite the original')
    expect(world.writes).toEqual([])
  })

  it('never writes over the input: --out pointing at its own folder is refused with exit 4', async () => {
    const { ports, world } = fakeWorld({ 'in/logo.svg': svg })
    const res = await run(['in/logo.svg', '--out', 'in'], ports)
    expect(res.code).toBe(4)
    expect(world.writes).toEqual([])
  })

  it('-o on a folder is a usage error (exit 3); -o with --out is a usage error', async () => {
    const { ports, world } = fakeWorld({ 'pics/a.svg': svg })
    const folder = await run(['pics', '-o', 'x'], ports)
    expect(folder.code).toBe(3)
    expect(folder.output).toContain('-o names one output file')
    const both = await run(['pics/a.svg', '-o', 'x.svg', '--out', 'y'], ports)
    expect(both.code).toBe(3)
    expect(world.writes).toEqual([])
  })
})

describe('--if-exists on one file', () => {
  const world = (): ReturnType<typeof fakeWorld> =>
    fakeWorld({ 'logo.svg': svg, 'logo-balanced-diet.svg': old })

  it('replace overwrites the existing default output', async () => {
    const { ports, world: w } = world()
    const res = await run(['logo.svg', '--if-exists', 'replace'], ports)
    expect(res.code).toBe(0)
    expect(w.writes).toEqual(['logo-balanced-diet.svg'])
    expect(w.files.get('logo-balanced-diet.svg')).not.toEqual(old)
  })

  it('rename writes the first free -2, then -3 on the next run, and the receipt names the file written', async () => {
    const { ports, world: w } = world()
    const first = await run(['logo.svg', '--if-exists', 'rename', '--json'], ports)
    expect(JSON.parse(first.output)).toMatchObject({ ok: true, output: 'logo-balanced-diet-2.svg' })
    const second = await run(['logo.svg', '--if-exists', 'rename'], ports)
    expect(second.output).toContain('→ logo-balanced-diet-3.svg')
    expect(w.writes).toEqual(['logo-balanced-diet-2.svg', 'logo-balanced-diet-3.svg'])
    expect(w.files.get('logo-balanced-diet.svg')).toEqual(old)
  })

  it('stop writes nothing and exits 4', async () => {
    const { ports, world: w } = world()
    const res = await run(['logo.svg', '--if-exists', 'stop'], ports)
    expect(res.code).toBe(4)
    expect(res.output).toContain('logo-balanced-diet.svg already exists')
    expect(w.writes).toEqual([])
  })

  it('does not ask even at a terminal when --if-exists is given', async () => {
    const { ports, world: w } = fakeWorld(
      { 'logo.svg': svg, 'logo-balanced-diet.svg': old },
      { interactive: true },
    )
    await run(['logo.svg', '--if-exists', 'rename'], ports)
    expect(w.asked).toEqual([])
  })

  it('rejects an unknown --if-exists value (exit 3)', async () => {
    const { ports } = world()
    expect((await run(['logo.svg', '--if-exists', 'maybe'], ports)).code).toBe(3)
  })
})

describe('the question for one file', () => {
  const setup = (answers: ReadonlyArray<string | null>) =>
    fakeWorld({ 'logo.svg': svg, 'logo-balanced-diet.svg': old }, { interactive: true, answers })

  it('prints the name, size and time, then the three-way choice (exact text)', async () => {
    const { ports, world } = setup(['c'])
    await run(['logo.svg'], ports)
    expect(world.asked).toHaveLength(1)
    const question = world.asked[0]!
    expect(question).toMatch(existsLine('logo-balanced-diet.svg'))
    expect(question.endsWith(ASK_FILE)).toBe(true)
  })

  it('is asked after the slim: the new file is not written yet, and the old one is untouched until r', async () => {
    const { ports, world } = setup(['r'])
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.writesAtAsk).toEqual([0])
    expect(world.files.get('logo-balanced-diet.svg')).not.toEqual(old)
  })

  it('r replaces', async () => {
    const { ports, world } = setup(['r'])
    expect((await run(['logo.svg'], ports)).code).toBe(0)
    expect(world.writes).toEqual(['logo-balanced-diet.svg'])
  })

  it('n then Enter takes the suggested first free name', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'logo-balanced-diet.svg': old, 'logo-balanced-diet-2.svg': old },
      { interactive: true, answers: ['n', ''] },
    )
    const res = await run(['logo.svg'], ports)
    expect(world.asked[1]).toBe('New name [logo-balanced-diet-3.svg]: ')
    expect(world.writes).toEqual(['logo-balanced-diet-3.svg'])
    expect(res.output).toContain('→ logo-balanced-diet-3.svg')
    expect(world.files.get('logo-balanced-diet.svg')).toEqual(old)
  })

  it('n then a typed name writes it in the output folder, not the working folder', async () => {
    const { ports, world } = fakeWorld(
      { 'in/logo.svg': svg, 'in/logo-balanced-diet.svg': old },
      { interactive: true, answers: ['n', 'mine.svg'] },
    )
    await run(['in/logo.svg'], ports)
    expect(world.writes).toEqual(['in/mine.svg'])
  })

  it('a typed name that contains a path separator is used as typed', async () => {
    const { ports, world } = fakeWorld(
      { 'in/logo.svg': svg, 'in/logo-balanced-diet.svg': old },
      { interactive: true, answers: ['n', 'elsewhere/mine.svg'] },
    )
    await run(['in/logo.svg'], ports)
    expect(world.writes).toEqual(['elsewhere/mine.svg'])
  })

  it('a typed name that exists is asked again, then the next is taken', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'logo-balanced-diet.svg': old, 'taken.svg': old },
      { interactive: true, answers: ['n', 'taken.svg', 'free.svg'] },
    )
    await run(['logo.svg'], ports)
    expect(world.asked[2]).toBe(
      'taken.svg already exists; choose another name.\nNew name [logo-balanced-diet-2.svg]: ',
    )
    expect(world.writes).toEqual(['free.svg'])
    expect(world.files.get('taken.svg')).toEqual(old)
  })

  it('a typed name that is the input is asked again', async () => {
    const { ports, world } = setup(['n', 'logo.svg', ''])
    const input = world.files.get('logo.svg')
    await run(['logo.svg'], ports)
    expect(world.asked[2]).toMatch(/^logo\.svg is the input; choose another name\./)
    expect(world.writes).toEqual(['logo-balanced-diet-2.svg'])
    expect(world.files.get('logo.svg')).toBe(input)
  })

  it.each([['c'], [''], [null]])(
    '%j at the first question cancels: nothing written, exit 4',
    async (answer) => {
      const { ports, world } = setup([answer])
      const res = await run(['logo.svg'], ports)
      expect(res.code).toBe(4)
      expect(res.output).toContain('cancelled')
      expect(world.writes).toEqual([])
      expect(world.files.get('logo-balanced-diet.svg')).toEqual(old)
    },
  )

  it('end of input (or Ctrl-C) at the new-name question cancels', async () => {
    const { ports, world } = setup(['n', null])
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(4)
    expect(world.writes).toEqual([])
  })

  it('an unrecognized answer is asked again', async () => {
    const { ports, world } = setup(['what', 'r'])
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(0)
    expect(
      world.asked[1]!.startsWith('Please answer r (replace), n (rename) or c (cancel).\n'),
    ).toBe(true)
  })

  it('asks nothing and writes nothing when the slim keeps the original', async () => {
    const { ports, world } = fakeWorld(
      { 'tidy.svg': tidySvg, 'tidy-balanced-diet.svg': old },
      { interactive: true },
    )
    const res = await run(['tidy.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('asks nothing when the name is free', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg }, { interactive: true })
    await run(['logo.svg'], ports)
    expect(world.asked).toEqual([])
  })
})

describe('no one to ask', () => {
  const existing = { 'logo.svg': svg, 'logo-balanced-diet.svg': old }

  it('stops with the exact message and exit 4, writing nothing', async () => {
    const { ports, world } = fakeWorld(existing)
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(4)
    expect(res.output).toBe(
      'diet: logo-balanced-diet.svg already exists. Add --if-exists replace or --if-exists rename, or -o <file> to choose a name.\n',
    )
    expect(world.writes).toEqual([])
    expect(world.asked).toEqual([])
  })

  it('--json carries a typed reason and the path', async () => {
    const { ports } = fakeWorld(existing)
    const res = await run(['logo.svg', '--json'], ports)
    expect(res.code).toBe(4)
    expect(JSON.parse(res.output)).toEqual({
      ok: false,
      reason: 'OUTPUT_EXISTS',
      error:
        'logo-balanced-diet.svg already exists. Add --if-exists replace or --if-exists rename, or -o <file> to choose a name.',
      output: 'logo-balanced-diet.svg',
    })
  })

  it('--json refuses even at a terminal (a person with --json is not asked)', async () => {
    const { ports, world } = fakeWorld(existing, { interactive: true, answers: ['r'] })
    const res = await run(['logo.svg', '--json'], ports)
    expect(res.code).toBe(4)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })
})

describe('plan shows the name and never writes or asks', () => {
  it('shows the name it would write', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    const res = await run(['plan', 'logo.svg', '--plan', 'keto'], ports)
    expect(res.output).toContain('→ logo-keto-diet.svg\n')
    expect(res.output).not.toContain('exists')
    expect(world.writes).toEqual([])
  })

  it('says a real run would ask when the name exists and a person can answer', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'logo-balanced-diet.svg': old },
      { interactive: true },
    )
    const res = await run(['plan', 'logo.svg'], ports)
    expect(res.output).toContain('→ logo-balanced-diet.svg (exists; a real run would ask)')
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('says a real run would stop when no one can answer', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg, 'logo-balanced-diet.svg': old })
    const res = await run(['plan', 'logo.svg'], ports)
    expect(res.output).toContain('(exists; a real run would stop)')
  })

  it('shows the --if-exists outcome instead', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg, 'logo-balanced-diet.svg': old })
    const rename = await run(['plan', 'logo.svg', '--if-exists', 'rename'], ports)
    expect(rename.output).toContain('(exists; a real run would write logo-balanced-diet-2.svg)')
    const replace = await run(['plan', 'logo.svg', '--if-exists', 'replace'], ports)
    expect(replace.output).toContain('(exists; a real run would replace it)')
  })

  it('shows the destination --out would use', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg })
    const res = await run(['plan', 'logo.svg', '--out', 'slim'], ports)
    expect(res.output).toContain('→ slim/logo.svg')
  })

  it('--json adds destination and exists, and still reports output null', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg, 'logo-balanced-diet.svg': old })
    const res = await run(['plan', 'logo.svg', '--json'], ports)
    expect(JSON.parse(res.output)).toMatchObject({
      output: null,
      destination: 'logo-balanced-diet.svg',
      exists: true,
    })
  })

  it('a folder plan shows the folder it would write and whether it exists', async () => {
    const out = `${resolve('pics')}-keto-diet`
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, [`${out}/a.svg`]: old },
      { interactive: true },
    )
    const res = await run(['plan', 'pics', '--plan', 'keto'], ports)
    expect(res.output).toContain(`would write ${out}/ (exists; a real run would ask)`)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })
})

describe('an existing output folder', () => {
  const out = `${resolve('pics')}-keto-diet`
  const existing = (): Record<string, Uint8Array> => ({
    'pics/a.svg': svg,
    [`${out}/a.svg`]: old,
    [`${out}/keep.txt`]: old,
  })
  const ASK_DIR =
    'Write into it (replacing files with the same names), rename the new folder, or cancel? [r/n/C] '

  it('asks once, before slimming, with the file count (exact text)', async () => {
    const { ports, world } = fakeWorld(existing(), { interactive: true, answers: ['c'] })
    const res = await run(['pics', '--plan', 'keto'], ports)
    expect(res.code).toBe(4)
    expect(world.asked).toEqual([`${out}/ already exists (2 files).\n${ASK_DIR}`])
    expect(world.writes).toEqual([])
  })

  it('r writes into it: same-named files replaced, others left', async () => {
    const { ports, world } = fakeWorld(existing(), { interactive: true, answers: ['r'] })
    const res = await run(['pics', '--plan', 'keto'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toHaveLength(1)
    expect(world.writesAtAsk).toEqual([0])
    expect(world.files.get(`${out}/a.svg`)).not.toEqual(old)
    expect(world.files.get(`${out}/keep.txt`)).toEqual(old)
  })

  it('n then Enter writes the suggested -2 folder', async () => {
    const { ports, world } = fakeWorld(existing(), { interactive: true, answers: ['n', ''] })
    const res = await run(['pics', '--plan', 'keto'], ports)
    expect(res.code).toBe(0)
    expect(world.asked[1]).toBe('New name [pics-keto-diet-2]: ')
    expect(world.writes).toEqual([`${out}-2/a.svg`])
    expect(res.output).toContain(`${out}-2`)
  })

  it('n then a name inside the input is asked again', async () => {
    const { ports, world } = fakeWorld(existing(), {
      interactive: true,
      answers: ['n', 'pics/inside', 'other'],
    })
    await run(['pics', '--plan', 'keto'], ports)
    expect(world.asked[2]).toContain('is the input (or inside it); choose another name.')
    expect(world.writes).toEqual([`${resolve(out, '..')}/other/a.svg`])
  })

  it('--if-exists rename picks the first free -N', async () => {
    const files = { ...existing(), [`${out}-2/x.txt`]: old }
    const { ports, world } = fakeWorld(files)
    await run(['pics', '--plan', 'keto', '--if-exists', 'rename'], ports)
    expect(world.writes).toEqual([`${out}-3/a.svg`])
  })

  it('--if-exists replace writes into it', async () => {
    const { ports, world } = fakeWorld(existing())
    const res = await run(['pics', '--plan', 'keto', '--if-exists', 'replace'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual([`${out}/a.svg`])
    expect(world.files.get(`${out}/keep.txt`)).toEqual(old)
  })

  it('--if-exists stop writes nothing, exit 4', async () => {
    const { ports, world } = fakeWorld(existing())
    const res = await run(['pics', '--plan', 'keto', '--if-exists', 'stop'], ports)
    expect(res.code).toBe(4)
    expect(world.writes).toEqual([])
  })

  it('no one to ask: stops with the message (no -o part) and the typed JSON reason', async () => {
    const { ports, world } = fakeWorld(existing())
    const text = await run(['pics', '--plan', 'keto'], ports)
    expect(text.code).toBe(4)
    expect(text.output).toBe(
      `diet: ${out}/ already exists. Add --if-exists replace or --if-exists rename.\n`,
    )
    const json = await run(['pics', '--plan', 'keto', '--json'], ports)
    expect(JSON.parse(json.output)).toMatchObject({
      ok: false,
      reason: 'OUTPUT_EXISTS',
      output: out,
    })
    expect(world.writes).toEqual([])
  })

  it('--out into an existing folder writes into it without asking', async () => {
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, 'slim/a.svg': old },
      { interactive: true },
    )
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.files.get('slim/a.svg')).not.toEqual(old)
  })

  it('--to-total asks once, before its first sweep, and the sweeps do not write', async () => {
    const total = `${resolve('pics')}-total-diet`
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, [`${total}/a.svg`]: old },
      { interactive: true, answers: ['r'] },
    )
    const res = await run(['pics', '--to-total', '1mb'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toHaveLength(1)
    expect(world.writesAtAsk).toEqual([0])
    expect(world.writes).toEqual([`${total}/a.svg`])
  })
})

describe('naming helpers', () => {
  it('numbers a file before its extension and a folder at the end', () => {
    expect(numbered('a/report-keto-diet.pdf', 2, false)).toBe('a/report-keto-diet-2.pdf')
    expect(numbered('/p/photos-keto-diet', 3, true)).toBe('/p/photos-keto-diet-3')
  })

  it('formats today as a clock time and another day as a date', () => {
    const noon = new Date(2026, 11, 9, 12, 5).getTime()
    expect(formatWhen(new Date(2026, 11, 9, 9, 41).getTime(), noon)).toBe('today 09:41')
    expect(formatWhen(new Date(2026, 10, 30, 23, 59).getTime(), noon)).toBe('2026-11-30 23:59')
  })
})
