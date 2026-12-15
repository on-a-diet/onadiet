import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { run } from '../src/index'
import { fakeWorld } from './fake-ports'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const svg = enc(
  '<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
    '<metadata>m</metadata><rect x="10.0000" y="10.0000" width="80" height="80"/></svg>',
)
const old = enc('an earlier output')

/** Where each kind of message goes: standard output carries results, standard error carries why not. */
describe('standard output and standard error', () => {
  it('a usage error is the message and one pointer line on standard error', async () => {
    const res = await run(['a.pdf', '--nope'], fakeWorld({}).ports)
    expect(res).toEqual({
      code: 3,
      output: '',
      errorOutput: 'diet: unknown option "--nope"\nRun diet --help to see the options.\n',
    })
  })

  it('points at the help of the command typed', async () => {
    const res = await run(['check', 'a.pdf'], fakeWorld({}).ports)
    expect(res.output).toBe('')
    expect(res.errorOutput).toMatch(
      /^diet: check needs a budget[^\n]*\nRun diet check --help to see/,
    )
    expect(res.errorOutput.split('\n')).toHaveLength(3) // two lines and the final newline
  })

  it('a usage error found while running (a folder-only flag on a file) is short too', async () => {
    const res = await run(['a.svg', '--to-each', '1kb'], fakeWorld({ 'a.svg': svg }).ports)
    expect(res.code).toBe(3)
    expect(res.output).toBe('')
    expect(res.errorOutput).toMatch(
      /--to-each is for folders[^\n]*\nRun diet --help to see the options\.\n$/,
    )
  })

  it('a usage error with --json is the JSON object on standard output', async () => {
    const res = await run(['a.pdf', '--nope', '--json'], fakeWorld({}).ports)
    expect(res.code).toBe(3)
    expect(res.errorOutput).toBe('')
    expect(JSON.parse(res.output)).toEqual({ ok: false, error: 'unknown option "--nope"' })
  })

  it('`diet completion fish` exits 3 with nothing on standard output', async () => {
    const res = await run(['completion', 'fish'], fakeWorld({}).ports)
    expect(res.code).toBe(3)
    expect(res.output).toBe('')
    expect(res.errorOutput).toContain('zsh or bash')
  })

  it('a processing error goes to standard error, or with --json to standard output', async () => {
    const { ports } = fakeWorld({ 'notes.txt': enc('hello') })
    const text = await run(['notes.txt'], ports)
    expect(text.code).toBe(2)
    expect(text.output).toBe('')
    expect(text.errorOutput).toMatch(/^diet: "notes.txt" isn't a supported file/)
    const json = await run(['notes.txt', '--json'], ports)
    expect(json.errorOutput).toBe('')
    expect(JSON.parse(json.output)).toMatchObject({ ok: false })
  })

  it('a refusal of one file (the engine said no) goes to standard error', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    const { ports } = fakeWorld({ 'a.pdf': await doc.save() })
    const res = await run(['a.pdf', '--to', '1b'], ports)
    expect(res.code).toBe(1)
    expect(res.output).toBe('')
    expect(res.errorOutput).toContain('a.pdf')
    const json = await run(['a.pdf', '--to', '1b', '--json'], ports)
    expect(json.errorOutput).toBe('')
    expect(JSON.parse(json.output)).toMatchObject({ ok: false, file: 'a.pdf' })
  })

  const stopMessage = (name: string): RegExp =>
    new RegExp(`^diet: ${name} already exists\\. Run diet at a terminal to choose`)

  it('the already-exists stop goes to standard error, or with --json to standard output', async () => {
    const { ports, world } = fakeWorld({
      'logo.svg': svg,
      'logo-balanced-diet.svg': old,
    })
    const text = await run(['logo.svg'], ports)
    expect(text.code).toBe(4)
    expect(text.output).toBe('')
    expect(text.errorOutput).toMatch(stopMessage('logo-balanced-diet.svg'))
    const json = await run(['logo.svg', '--json'], ports)
    expect(json.code).toBe(4)
    expect(json.errorOutput).toBe('')
    expect(JSON.parse(json.output)).toMatchObject({ ok: false, reason: 'OUTPUT_EXISTS' })
    expect(world.writes).toEqual([])
  })

  it('cancelling at the question goes to standard error', async () => {
    const { ports } = fakeWorld(
      { 'logo.svg': svg, 'logo-balanced-diet.svg': old },
      { interactive: true, answers: ['c'] },
    )
    const res = await run(['logo.svg'], ports)
    expect(res.code).toBe(4)
    expect(res.output).toBe('')
    expect(res.errorOutput).toMatch(/^diet: cancelled; nothing written/)
  })

  it('a receipt and a failing check verdict stay on standard output', async () => {
    const { ports } = fakeWorld({ 'logo.svg': svg })
    const slim = await run(['logo.svg'], ports)
    expect(slim.errorOutput).toBe('')
    expect(slim.output).toContain('slimmed logo.svg')
    const check = await run(['check', 'logo.svg', '--max', '1b'], ports)
    expect(check.code).toBe(1)
    expect(check.errorOutput).toBe('')
    expect(check.output).toContain('FAIL')
  })
})
