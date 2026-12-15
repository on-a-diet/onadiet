import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodePorts, run } from '../src/index'

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- note --><rect width="10" height="10" fill="red"/></svg>'

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'onadiet-out-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('--out for one file, on a real filesystem', () => {
  it('creates a folder that does not exist yet, nested ones too', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 'a.svg')
      await writeFile(input, SVG)
      const out = join(dir, 'new', 'nested')
      const res = await run([input, '--out', out], nodePorts)
      expect(res).toMatchObject({ code: 0, errorOutput: '' })
      expect(await readdir(out)).toEqual(['a.svg'])
      expect(await readFile(input, 'utf8')).toBe(SVG)
    })
  })

  it('plan creates nothing', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 'a.svg')
      await writeFile(input, SVG)
      expect((await run(['plan', input, '--out', join(dir, 'new')], nodePorts)).code).toBe(0)
      expect(await readdir(dir)).toEqual(['a.svg'])
    })
  })

  it('still reports a folder it cannot create', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 'a.svg')
      await writeFile(input, SVG)
      await writeFile(join(dir, 'file'), 'not a folder')
      const res = await run([input, '--out', join(dir, 'file', 'sub')], nodePorts)
      expect(res.code).toBe(2)
      expect(res.errorOutput).toContain('cannot write')
    })
  })
})
