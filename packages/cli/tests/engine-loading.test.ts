import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeWorld } from './fake-ports'

/** Every codec package that gets evaluated, recorded as it loads (the factories run on first import). */
const loaded = vi.hoisted(() => [] as string[])

const PACKAGES = ['sharp', 'pdf-lib', 'svgo', '@onadiet/pdf', '@onadiet/image', '@onadiet/svg']

/** Register the recording mocks again (a factory runs only once per registration). */
function recordLoads(): void {
  for (const name of PACKAGES) {
    vi.doMock(name, async (original) => {
      loaded.push(name)
      return original()
    })
  }
}

const svg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><metadata>m</metadata><rect width="9" height="9"/></svg>',
)

/** A fresh copy of the CLI, so what it loads is counted from nothing. */
async function freshRun(argv: readonly string[], files: Record<string, Uint8Array> = {}) {
  loaded.length = 0
  vi.resetModules()
  recordLoads()
  const { run } = await import('../src/index')
  return run(argv, fakeWorld(files).ports)
}

afterEach(() => {
  loaded.length = 0
})

describe('the engine loads only for a command that slims or reads a file', () => {
  it.each([
    ['help', ['--help']],
    ['command help', ['check', '--help']],
    ['version', ['--version']],
    ['completion', ['completion', 'zsh']],
    ['a usage error', ['--nope']],
    ['check (stat only)', ['check', 'a.svg', '--max', '1mb']],
    ['folder weigh (stat only)', ['weigh', 'pics']],
  ])('%s loads no codec', async (_name, argv) => {
    await freshRun(argv, { 'a.svg': svg, 'pics/a.svg': svg })
    expect(loaded).toEqual([])
  })

  it('checkup loads each engine package, to report whether it can', async () => {
    const res = await freshRun(['checkup'])
    expect(res.code).toBe(0)
    expect(loaded).toEqual(
      expect.arrayContaining(['@onadiet/pdf', '@onadiet/image', '@onadiet/svg']),
    )
  })

  it('control: slimming a file loads the adapters and the codecs', async () => {
    const res = await freshRun(['a.svg'], { 'a.svg': svg })
    expect(res.code).toBe(0)
    expect(loaded).toEqual(
      expect.arrayContaining(['@onadiet/pdf', '@onadiet/image', '@onadiet/svg']),
    )
    expect(loaded).toEqual(expect.arrayContaining(['sharp', 'pdf-lib', 'svgo']))
  })

  it('control: weighing a file loads them too, and so does slimming a folder', async () => {
    await freshRun(['weigh', 'a.svg'], { 'a.svg': svg })
    expect(loaded).toContain('@onadiet/svg')
    await freshRun(['plan', 'pics'], { 'pics/a.svg': svg })
    expect(loaded).toContain('@onadiet/svg')
  })
})
