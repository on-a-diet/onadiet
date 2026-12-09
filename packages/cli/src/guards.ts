/**
 * The refusals that protect the input: an output may never be the input, sit inside an input folder, contain
 * the input, or be a symlink that could redirect writes. Each returns the message to print (exit 4), or
 * `null` when the destination is fine. Dry runs (`plan`) use the same checks, so `plan` refuses what the real
 * run would.
 */
import { isAbsolute, relative, resolve } from 'node:path'
import type { CliPorts } from './ports'

/** True when `child` is strictly below `parent` (both resolved). */
function isBelow(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export const REFUSE_ORIGINAL =
  'refusing to overwrite the original: onadiet never writes over its input (pick another -o or --out)'

/** Why a single-file output path is not allowed, or `null`. */
export async function fileOutputProblem(
  ports: CliPorts,
  input: string,
  outPath: string,
): Promise<string | null> {
  const inAbs = resolve(input)
  const outAbs = resolve(outPath)
  // String compare catches the obvious case; sameFile catches symlinks, a case-insensitive filesystem and
  // Unicode-normalization differences a string compare would miss.
  if (outAbs === inAbs || (await ports.sameFile(input, outPath))) return REFUSE_ORIGINAL
  if (isBelow(inAbs, outAbs)) {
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
  const inAbs = resolve(inputDir)
  const outAbs = resolve(outDir)
  // A pre-planted symlink at the output root would redirect every write outside the intended tree.
  if (await ports.isSymlink(outAbs)) {
    return `the output folder must not be a symlink ("${outDir}")`
  }
  // The output tree must live OUTSIDE the input tree, or the walk would re-ingest its own output / clobber
  // originals. `sameFile` (dev+inode) catches a case-insensitive or Unicode-normalized alias a string
  // compare would miss (e.g. `pics` vs `PICS` on macOS).
  if (outAbs === inAbs || isBelow(outAbs, inAbs) || (await ports.sameFile(inAbs, outAbs))) {
    return `the output folder must be separate from the input, not inside it ("${outDir}")`
  }
  // ...and must not be a folder the input lives in either: writing the mirrored tree there would land
  // on the input's own files (`diet pics --out .` with `pics/pics/` present).
  if (isBelow(inAbs, outAbs)) {
    return `the output folder must be separate from the input, not around it ("${outDir}")`
  }
  return null
}
