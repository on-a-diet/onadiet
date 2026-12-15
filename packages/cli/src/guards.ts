/**
 * The refusals that protect the input: an output may never be the input, sit inside an input folder, contain
 * the input, or be a symlink that could redirect writes. Each returns the message to print (exit 4), or
 * `null` when the destination is fine. Dry runs (`plan`) use the same checks, so `plan` refuses what the real
 * run would.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { CliPorts } from './ports'

/** True when `child` is strictly below `parent` (both resolved). A child named like `..out` is below; only a
 * leading `..` path segment means outside. */
function isBelow(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** The input and output as typed (resolved) and where they really are (symlinks resolved). A guard refuses
 * when either view shows the problem. */
async function views(
  ports: CliPorts,
  input: string,
  output: string,
): Promise<ReadonlyArray<readonly [inAbs: string, outAbs: string]>> {
  const inAbs = resolve(input)
  const outAbs = resolve(output)
  const [inReal, outReal] = await Promise.all([ports.realPath(inAbs), ports.realPath(outAbs)])
  return [
    [inAbs, outAbs],
    [inReal, outReal],
  ]
}

export const REFUSE_ORIGINAL =
  'refusing to overwrite the original: onadiet never writes over its input (pick another -o or --out)'

/** Why a single-file output path is not allowed, or `null`. */
export async function fileOutputProblem(
  ports: CliPorts,
  input: string,
  outPath: string,
): Promise<string | null> {
  const both = await views(ports, input, outPath)
  // String compare catches the obvious case; sameFile catches symlinks, a case-insensitive filesystem and
  // Unicode-normalization differences a string compare would miss.
  if (both.some(([i, o]) => o === i) || (await ports.sameFile(input, outPath)))
    return REFUSE_ORIGINAL
  if (both.some(([i, o]) => isBelow(i, o))) {
    return `the output must be a file, not a folder that contains the input ("${outPath}")`
  }
  return null
}

/** Why an output folder is not allowed for the input folder `inputDir`, or `null`. */
export async function folderOutputProblem(
  ports: CliPorts,
  inputDir: string,
  outDir: string,
): Promise<string | null> {
  const outAbs = resolve(outDir)
  const both = await views(ports, inputDir, outDir)
  // A pre-planted symlink at the output root would redirect every write outside the intended tree.
  if (await ports.isSymlink(outAbs)) {
    return `the output folder must not be a symlink ("${outDir}")`
  }
  // The output tree must live OUTSIDE the input tree, or the walk would re-ingest its own output / clobber
  // originals. `sameFile` (dev+inode) catches a case-insensitive or Unicode-normalized alias a string
  // compare would miss (e.g. `pics` vs `PICS` on macOS).
  if (
    both.some(([i, o]) => o === i || isBelow(o, i)) ||
    (await ports.sameFile(resolve(inputDir), outAbs))
  ) {
    return `the output folder must be separate from the input, not inside it ("${outDir}")`
  }
  // ...and must not be a folder the input lives in either: writing the mirrored tree there would land
  // on the input's own files (`diet pics --out .` with `pics/pics/` present).
  if (both.some(([i, o]) => isBelow(i, o))) {
    return `the output folder must be separate from the input, not around it ("${outDir}")`
  }
  return null
}
