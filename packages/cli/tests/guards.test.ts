import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodePorts } from '../src/index'
import { REFUSE_ORIGINAL, fileOutputProblem, folderOutputProblem } from '../src/guards'

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'onadiet-guards-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('input guards on a real filesystem', () => {
  it('treats a child folder named like ..out as inside the input', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 't1')
      await mkdir(input)
      expect(await folderOutputProblem(nodePorts, input, join(input, '..out'))).toMatch(
        /not inside it/,
      )
      // control: a real sibling is fine
      expect(await folderOutputProblem(nodePorts, input, join(dir, 't1-out'))).toBeNull()
    })
  })

  it('treats a folder holding an input named like ..x as around the input', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, '..x')
      await mkdir(input)
      expect(await folderOutputProblem(nodePorts, input, dir)).toMatch(/not around it/)
    })
  })

  it('sees through a symlinked parent: an output inside the input is refused', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 't2')
      await mkdir(input)
      await writeFile(join(input, 'a.svg'), '<svg/>')
      await symlink(input, join(dir, 'lnk'))
      expect(await folderOutputProblem(nodePorts, input, join(dir, 'lnk', 'out'))).toMatch(
        /not inside it/,
      )
    })
  })

  it('sees through a symlinked parent: a folder around the input is refused', async () => {
    await withTempDir(async (dir) => {
      const input = join(dir, 'a', 'pics')
      await mkdir(join(input, 'pics'), { recursive: true })
      await symlink(dir, join(dir, 'L'))
      // `L/a` is not a symlink itself, but its parent is: it really is `a`, which holds the input
      expect(await folderOutputProblem(nodePorts, input, join(dir, 'L', 'a'))).toMatch(
        /not around it/,
      )
    })
  })

  it('sees through a symlinked parent for one file: -o naming the input, or a folder holding it', async () => {
    await withTempDir(async (dir) => {
      const folder = join(dir, 't3')
      await mkdir(folder)
      const input = join(folder, 'a.svg')
      await writeFile(input, '<svg/>')
      await symlink(folder, join(dir, 'lnk'))
      expect(await fileOutputProblem(nodePorts, input, join(dir, 'lnk', 'a.svg'))).toBe(
        REFUSE_ORIGINAL,
      )
      expect(await fileOutputProblem(nodePorts, input, join(dir, 'lnk'))).toMatch(
        /contains the input/,
      )
      // control: a new file beside the input, reached through the link, is fine
      expect(await fileOutputProblem(nodePorts, input, join(dir, 'lnk', 'b.svg'))).toBeNull()
    })
  })
})
