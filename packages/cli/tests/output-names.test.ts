import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { run } from '../src/index'
import { createDeadline } from '../src/deadline'
import { formatWhen, numbered } from '../src/names'
import { runsOnCi } from '../src/ports'
import { fakeWorld } from './fake-ports'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const svg = enc(
  '<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
    '<metadata>m</metadata><rect x="10.0000" y="10.0000" width="80" height="80"/></svg>',
)
/** An SVG with nothing to remove: slimming keeps the original, so nothing is written. */
const tidySvg = enc('<svg xmlns="http://www.w3.org/2000/svg"/>')
const old = enc('an earlier output')

async function gradientPng(w = 240): Promise<Uint8Array> {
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
const STOP_FILE_TAIL = 'Run diet at a terminal to choose, or pass -o <file> to name the output.'
const existsLine = (name: string): RegExp =>
  new RegExp(
    `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} already exists \\(\\d+(\\.\\d+)? [KM]?B, today \\d\\d:\\d\\d\\)\\.\\n`,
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

describe('-o replaces without asking; --out asks like the default', () => {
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

  it('--if-exists no longer exists (usage error, exit 3)', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    const res = await run(['logo.svg', '--if-exists', 'replace'], ports)
    expect(res.code).toBe(3)
    expect(world.writes).toEqual([])
  })

  it('never writes over the input: -o naming the input (any spelling) is refused with exit 4', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg })
    for (const spelling of ['logo.svg', './logo.svg']) {
      const res = await run(['logo.svg', '-o', spelling], ports)
      expect(res.code).toBe(4)
      expect(res.errorOutput).toContain('refusing to overwrite the original')
    }
    expect(world.writes).toEqual([])
  })

  it('never writes into a folder that holds the input: -o pics for pics/a.svg is refused with exit 4', async () => {
    const { ports, world } = fakeWorld({ 'pics/a.svg': svg })
    const res = await run(['pics/a.svg', '-o', 'pics'], ports)
    expect(res.code).toBe(4)
    expect(res.errorOutput).toContain('not a folder that contains the input')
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
    expect(folder.errorOutput).toContain('-o names one output file')
    const both = await run(['pics/a.svg', '-o', 'x.svg', '--out', 'y'], ports)
    expect(both.code).toBe(3)
    expect(world.writes).toEqual([])
  })
})

describe('--out for one file', () => {
  it('keeps the original name inside the folder when nothing is there', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg }, { interactive: true })
    await run(['logo.svg', '--out', 'slim'], ports)
    expect(world.writes).toEqual(['slim/logo.svg'])
    expect(world.asked).toEqual([])
  })

  it('asks when slim/logo.svg exists: r replaces it', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'slim/logo.svg': old },
      { interactive: true, answers: ['r'] },
    )
    const res = await run(['logo.svg', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toHaveLength(1)
    expect(world.asked[0]).toMatch(existsLine('slim/logo.svg'))
    expect(world.asked[0]!.endsWith(ASK_FILE)).toBe(true)
    expect(world.files.get('slim/logo.svg')).not.toEqual(old)
  })

  it('n then Enter suggests logo-2.svg in that folder and keeps the old file', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'slim/logo.svg': old },
      { interactive: true, answers: ['n', ''] },
    )
    await run(['logo.svg', '--out', 'slim'], ports)
    expect(world.asked[1]).toBe('New name [logo-2.svg]: ')
    expect(world.writes).toEqual(['slim/logo-2.svg'])
    expect(world.files.get('slim/logo.svg')).toEqual(old)
  })

  it('c cancels with nothing written', async () => {
    const { ports, world } = fakeWorld(
      { 'logo.svg': svg, 'slim/logo.svg': old },
      { interactive: true, answers: ['c'] },
    )
    const res = await run(['logo.svg', '--out', 'slim'], ports)
    expect(res.code).toBe(4)
    expect(world.writes).toEqual([])
  })

  it('no one to ask: stops with the file message and OUTPUT_EXISTS', async () => {
    const { ports, world } = fakeWorld({ 'logo.svg': svg, 'slim/logo.svg': old })
    const res = await run(['logo.svg', '--out', 'slim', '--json'], ports)
    expect(res.code).toBe(4)
    expect(JSON.parse(res.output)).toEqual({
      ok: false,
      reason: 'OUTPUT_EXISTS',
      error: `slim/logo.svg already exists. ${STOP_FILE_TAIL}`,
      output: 'slim/logo.svg',
    })
    expect(world.writes).toEqual([])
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
    expect(world.asked[2]).toMatch(
      /^refusing to overwrite the original.*\. Choose another name\.\n/,
    )
    expect(world.writes).toEqual(['logo-balanced-diet-2.svg'])
    expect(world.files.get('logo.svg')).toBe(input)
  })

  it.each([['c'], [''], [null]])(
    '%j at the first question cancels: nothing written, exit 4',
    async (answer) => {
      const { ports, world } = setup([answer])
      const res = await run(['logo.svg'], ports)
      expect(res.code).toBe(4)
      expect(res.errorOutput).toContain('cancelled')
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
  const message = `logo-balanced-diet.svg already exists. ${STOP_FILE_TAIL}`

  it('stops with the exact message and exit 4, writing nothing', async () => {
    const { ports, world } = fakeWorld(existing)
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(4)
    expect(res.errorOutput).toBe(`diet: ${message}\n`)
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
      error: message,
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

  it.each([['true'], ['1'], ['yes'], ['TRUE']])(
    'CI=%s at a terminal is not asked: it stops',
    async (ci) => {
      const { ports, world } = fakeWorld(existing, {
        interactive: true,
        answers: ['r'],
        env: { CI: ci },
      })
      const res = await run(['logo.svg'], ports)
      expect(res.code).toBe(4)
      expect(res.errorOutput).toBe(`diet: ${message}\n`)
      expect(world.asked).toEqual([])
      expect(world.writes).toEqual([])
    },
  )

  it.each([[undefined], [''], ['false'], ['0'], ['False']])(
    'CI=%j at a terminal does not count as a build server: the person is asked',
    async (ci) => {
      const { ports, world } = fakeWorld(existing, {
        interactive: true,
        answers: ['r'],
        env: { CI: ci },
      })
      const res = await run(['logo.svg'], ports)
      expect(res.code).toBe(0)
      expect(world.asked).toHaveLength(1)
    },
  )

  it('CI also stops a folder question and a --out clash', async () => {
    const out = `${resolve('pics')}-balanced-diet`
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, [`${out}/a.svg`]: old, 'slim/a.svg': old },
      { interactive: true, env: { CI: 'true' } },
    )
    expect((await run(['pics'], ports)).code).toBe(4)
    expect((await run(['pics', '--out', 'slim'], ports)).code).toBe(4)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('runsOnCi: set and not false/0 means a build server', () => {
    expect(runsOnCi({ CI: 'true' })).toBe(true)
    expect(runsOnCi({ CI: ' 1 ' })).toBe(true)
    expect(runsOnCi({})).toBe(false)
    expect(runsOnCi({ CI: '' })).toBe(false)
    expect(runsOnCi({ CI: 'false' })).toBe(false)
    expect(runsOnCi({ CI: '0' })).toBe(false)
  })
})

describe('plan shows the name, never writes or asks, and refuses what a real run refuses', () => {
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

  it('says a real run would stop when no one can answer (and under CI)', async () => {
    const files = { 'logo.svg': svg, 'logo-balanced-diet.svg': old }
    const robot = await run(['plan', 'logo.svg'], fakeWorld(files).ports)
    expect(robot.output).toContain('(exists; a real run would stop)')
    const ci = await run(
      ['plan', 'logo.svg'],
      fakeWorld(files, { interactive: true, env: { CI: 'true' } }).ports,
    )
    expect(ci.output).toContain('(exists; a real run would stop)')
  })

  it('-o: says it would replace the file; --out asks like the default', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg, 'small.svg': old, 'slim/logo.svg': old })
    const named = await run(['plan', 'logo.svg', '-o', 'small.svg'], ports)
    expect(named.output).toContain('→ small.svg (exists; a real run would replace it)')
    const out = await run(['plan', 'logo.svg', '--out', 'slim'], ports)
    expect(out.output).toContain('→ slim/logo.svg (exists; a real run would stop)')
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

  it('refuses -o naming the input, like the real run (exit 4, not "would replace")', async () => {
    const { ports, world } = fakeWorld({ 'a.svg': svg })
    const res = await run(['plan', 'a.svg', '-o', 'a.svg'], ports)
    expect(res.code).toBe(4)
    expect(res.errorOutput).toContain('refusing to overwrite the original')
    expect(res.output).not.toContain('would replace')
    expect(world.writes).toEqual([])
  })

  it('refuses a folder --out inside the input, like the real run', async () => {
    const { ports } = fakeWorld({ 'pics/a.svg': svg })
    const plan = await run(['plan', 'pics', '--out', 'pics/sub'], ports)
    expect(plan.code).toBe(4)
    expect(plan.errorOutput).toContain('not inside it')
    expect((await run(['pics', '--out', 'pics/sub'], ports)).code).toBe(4)
  })

  it('refuses a folder --out around the input, like the real run', async () => {
    const { ports } = fakeWorld({ 'pics/a.svg': svg, 'pics/pics/a.svg': svg })
    const plan = await run(['plan', 'pics', '--out', '.'], ports)
    expect(plan.code).toBe(4)
    expect(plan.errorOutput).toContain('not around it')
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

  it('a folder plan with --out says write into it, ask or stop by what is in the way', async () => {
    const quiet = fakeWorld({ 'pics/a.svg': svg, 'slim/other.txt': old })
    expect((await run(['plan', 'pics', '--out', 'slim'], quiet.ports)).output).toContain(
      'would write slim/ (exists; a real run would write into it)',
    )
    const clash = fakeWorld({ 'pics/a.svg': svg, 'slim/a.svg': old })
    expect((await run(['plan', 'pics', '--out', 'slim'], clash.ports)).output).toContain(
      'would write slim/ (exists; a real run would stop)',
    )
  })
})

describe('an existing default output folder', () => {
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
    expect(res.errorOutput).toContain(`cancelled; nothing written (${out}/ was kept)`)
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

  it('n then a name inside the input, or around it, is asked again', async () => {
    const { ports, world } = fakeWorld(existing(), {
      interactive: true,
      answers: ['n', 'pics/inside', '/', 'other'],
    })
    await run(['pics', '--plan', 'keto'], ports)
    expect(world.asked[2]).toContain('not inside it ("pics/inside"). Choose another name.')
    expect(world.asked[3]).toContain('not around it ("/"). Choose another name.')
    expect(world.writes).toEqual([`${resolve(out, '..')}/other/a.svg`])
  })

  it('no one to ask: stops with the message and the typed JSON reason', async () => {
    const { ports, world } = fakeWorld(existing())
    const text = await run(['pics', '--plan', 'keto'], ports)
    expect(text.code).toBe(4)
    expect(text.errorOutput).toBe(
      `diet: ${out}/ already exists. Remove it, or choose another folder with --out.\n`,
    )
    const json = await run(['pics', '--plan', 'keto', '--json'], ports)
    expect(JSON.parse(json.output)).toMatchObject({
      ok: false,
      reason: 'OUTPUT_EXISTS',
      output: out,
    })
    expect(world.writes).toEqual([])
  })
})

describe('--out into a folder that has same-named files', () => {
  const ASK_OUT = 'Replace them, write to a new folder, or cancel? [r/n/C] '
  const clash = (): Record<string, Uint8Array> => ({
    'pics/a.svg': svg,
    'pics/b.svg': svg,
    'pics/c.svg': svg,
    'pics/d.svg': svg,
    'pics/new.svg': svg,
    'slim/a.svg': old,
    'slim/b.svg': old,
    'slim/c.svg': old,
    'slim/d.svg': old,
    'slim/keep.txt': old,
  })

  it('asks once, before slimming, naming the folder, the count and the first few (exact text)', async () => {
    const { ports, world } = fakeWorld(clash(), { interactive: true, answers: ['c'] })
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(4)
    expect(world.asked).toEqual([
      `slim already has 4 files with the same names as files diet would write (a.svg, b.svg, c.svg and 1 more). ${ASK_OUT}`,
    ])
    expect(world.writes).toEqual([])
  })

  it('one clash reads in the singular', async () => {
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, 'slim/a.svg': old },
      { interactive: true, answers: ['c'] },
    )
    await run(['pics', '--out', 'slim'], ports)
    expect(world.asked[0]).toBe(
      `slim already has 1 file with the same name as a file diet would write (a.svg). ${ASK_OUT}`,
    )
  })

  it('r replaces the same-named files and leaves the others', async () => {
    const { ports, world } = fakeWorld(clash(), { interactive: true, answers: ['r'] })
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.writesAtAsk).toEqual([0])
    expect(world.files.get('slim/a.svg')).not.toEqual(old)
    expect(world.files.get('slim/keep.txt')).toEqual(old)
  })

  it('n then Enter suggests <dir>-2 and writes there, leaving slim alone', async () => {
    const { ports, world } = fakeWorld(clash(), { interactive: true, answers: ['n', ''] })
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.asked[1]).toBe('New name [slim-2]: ')
    expect([...world.writes].sort()).toEqual(
      ['a', 'b', 'c', 'd', 'new'].map((n) => `slim-2/${n}.svg`),
    )
    expect(world.files.get('slim/a.svg')).toEqual(old)
  })

  it('no one to ask: stops, naming what to do (exact text, JSON reason)', async () => {
    const { ports, world } = fakeWorld(clash())
    const message =
      'slim already has 4 files with the same names as files diet would write (a.svg, b.svg, c.svg and 1 more). ' +
      'Remove them, or choose another folder with --out.'
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(4)
    expect(res.errorOutput).toBe(`diet: ${message}\n`)
    const json = await run(['pics', '--out', 'slim', '--json'], ports)
    expect(JSON.parse(json.output)).toEqual({
      ok: false,
      reason: 'OUTPUT_EXISTS',
      error: message,
      output: 'slim',
    })
    expect(world.writes).toEqual([])
  })

  it('an existing folder with no same-named file is written into without a question', async () => {
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, 'slim/other.txt': old },
      { interactive: true },
    )
    const res = await run(['pics', '--out', 'slim'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual(['slim/a.svg'])
  })

  it('files the filters leave out are not clashes', async () => {
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, 'pics/b.svg': svg, 'slim/b.svg': old },
      { interactive: true },
    )
    const res = await run(['pics', '--out', 'slim', '--exclude', 'b.svg'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toEqual([])
    expect(world.files.get('slim/b.svg')).toEqual(old)
  })

  it('a format switch that lands on an existing file is skipped, never replaced silently', async () => {
    const png = await gradientPng()
    const { ports, world } = fakeWorld(
      { 'pics/a.png': png, 'slim/a.webp': old },
      { interactive: true },
    )
    const res = await run(['pics', '--out', 'slim', '--format', 'webp', '--json'], ports)
    expect(world.asked).toEqual([])
    expect(world.files.get('slim/a.webp')).toEqual(old)
    expect(world.writes).toEqual([])
    const parsed = JSON.parse(res.output) as {
      files: Array<{ path: string; action: string; reason?: string }>
    }
    expect(parsed.files[0]).toMatchObject({
      path: 'a.png',
      action: 'skipped',
      reason: 'already exists (not replaced)',
    })
  })

  it('...unless the up-front answer was replace', async () => {
    const png = await gradientPng()
    const { ports, world } = fakeWorld(
      { 'pics/a.png': png, 'slim/a.png': old, 'slim/a.webp': old },
      { interactive: true, answers: ['r'] },
    )
    await run(['pics', '--out', 'slim', '--format', 'webp'], ports)
    expect(world.files.get('slim/a.webp')).not.toEqual(old)
  })
})

describe('--to-total names the folder after the plan that won', () => {
  /** One 64-pixel gradient: balanced leaves ~1.7 KB, keto ~130 B, crash ~76 B. */
  const budgetWorld = async (
    extra: Record<string, Uint8Array> = {},
    opts: Parameters<typeof fakeWorld>[1] = {},
  ): Promise<ReturnType<typeof fakeWorld>> =>
    fakeWorld({ 'pics/a.png': await gradientPng(64), ...extra }, opts)
  const dirs = (writes: readonly string[]): string[] => [
    ...new Set(writes.map((w) => w.slice(0, w.lastIndexOf('/')))),
  ]

  it('is named <dir>-<winning plan>-diet, not -total-', async () => {
    const { ports, world } = await budgetWorld()
    const res = await run(['pics', '--to-total', '2000'], ports)
    expect(res.code).toBe(0)
    expect(dirs(world.writes)).toEqual([`${resolve('pics')}-balanced-diet`])
    expect(res.output).toContain('at plan balanced')
  })

  it('two budgets that choose different plans write different folders', async () => {
    const { ports, world } = await budgetWorld()
    await run(['pics', '--to-total', '2000'], ports)
    await run(['pics', '--to-total', '500'], ports)
    expect(dirs(world.writes)).toEqual([
      `${resolve('pics')}-balanced-diet`,
      `${resolve('pics')}-keto-diet`,
    ])
  })

  it('plan --to-total shows the chosen name', async () => {
    const { ports, world } = await budgetWorld()
    const res = await run(['plan', 'pics', '--to-total', '500'], ports)
    expect(res.output).toContain(`would write ${resolve('pics')}-keto-diet/`)
    expect(world.writes).toEqual([])
  })

  it('asks once, after the sweep, naming the chosen folder; nothing is written before the answer', async () => {
    const chosen = `${resolve('pics')}-balanced-diet`
    const { ports, world } = await budgetWorld(
      { [`${chosen}/a.png`]: old },
      { interactive: true, answers: ['r'] },
    )
    const res = await run(['pics', '--to-total', '2000'], ports)
    expect(res.code).toBe(0)
    expect(world.asked).toHaveLength(1)
    expect(world.asked[0]).toContain(`${chosen}/ already exists (1 file).`)
    expect(world.writesAtAsk).toEqual([0])
    expect(world.writes).toEqual([`${chosen}/a.png`])
  })

  it('a stop under no one to ask writes nothing and names the chosen folder', async () => {
    const chosen = `${resolve('pics')}-keto-diet`
    const { ports, world } = await budgetWorld({ [`${chosen}/a.png`]: old })
    const res = await run(['pics', '--to-total', '500'], ports)
    expect(res.code).toBe(4)
    expect(res.errorOutput).toContain(`${chosen}/ already exists. Remove it`)
    expect(world.writes).toEqual([])
  })

  it('an infeasible budget asks nothing and writes nothing, even when a folder exists', async () => {
    const stale = `${resolve('pics')}-crash-diet`
    const { ports, world } = await budgetWorld(
      { [`${stale}/a.png`]: old },
      { interactive: true, answers: ['r'] },
    )
    const res = await run(['pics', '--to-total', '10'], ports)
    expect(res.code).toBe(1)
    expect(world.asked).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('a renamed folder is checked again: a name around the input is asked again', async () => {
    const chosen = `${resolve('pics')}-balanced-diet`
    const { ports, world } = await budgetWorld(
      { [`${chosen}/a.png`]: old },
      { interactive: true, answers: ['n', '/', ''] },
    )
    await run(['pics', '--to-total', '2000'], ports)
    expect(world.asked[2]).toContain('not around it ("/")')
    expect(dirs(world.writes)).toEqual([`${chosen}-2`])
  })
})

describe('--timeout measures work, not the wait for a person', () => {
  it('a slow answer to the folder question does not abort the files', async () => {
    const out = `${resolve('pics')}-balanced-diet`
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, 'pics/b.svg': svg, [`${out}/a.svg`]: old },
      { interactive: true, answers: ['r'], answerDelayMs: 1500 },
    )
    const res = await run(['pics', '--timeout', '1000'], ports)
    expect(res.code).toBe(0)
    expect(res.output).not.toContain('aborted')
    expect(world.writes).toHaveLength(2)
  })

  it('the --to-total write pass gets the budget left, not a spent one', async () => {
    const chosen = `${resolve('pics')}-cleanse-diet`
    const { ports, world } = fakeWorld(
      { 'pics/a.svg': svg, [`${chosen}/a.svg`]: old },
      { interactive: true, answers: ['r'], answerDelayMs: 1500 },
    )
    const res = await run(['pics', '--to-total', '1mb', '--timeout', '1000'], ports)
    expect(res.code).toBe(0)
    expect(world.writes).toEqual([`${chosen}/a.svg`])
  })
})

describe('createDeadline', () => {
  it('fires after the budget of running time, and only then', async () => {
    let clock = 0
    const deadline = createDeadline(50, () => clock)
    expect(deadline.signal?.aborted).toBe(false)
    deadline.pause()
    clock += 10_000 // a long wait for a person
    deadline.resume()
    await new Promise((done) => setTimeout(done, 20))
    expect(deadline.signal?.aborted).toBe(false)
    await new Promise((done) => setTimeout(done, 100))
    expect(deadline.signal?.aborted).toBe(true)
  })

  it('has no signal without a timeout', () => {
    expect(createDeadline(undefined).signal).toBeUndefined()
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
