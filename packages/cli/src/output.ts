/**
 * What to do when a run's output already exists. A name the tool chose (the default, or a file inside `--out`)
 * is never replaced silently: a person at a terminal is asked, anyone else (a script, an agent, `--json`, a
 * build server with `CI` set) gets a stop and a message naming what to do. Only `-o <file>` replaces without
 * asking, because the user typed that exact file. All I/O goes through the injected ports, so every branch is
 * a unit test with fakes.
 *
 *   resolveOutput(request)
 *     ├── nothing clashes ─────────────► write
 *     ├── no one can answer ───────────► stop  (exit 4)
 *     └── a person can answer ─────────► ask: r replace │ n new name │ c / Enter / Ctrl-C cancel
 *
 *   what clashes:  file ............... the output file exists
 *                  default folder ..... the output folder exists (written into on `r`)
 *                  --out folder ....... files with the same relative path as ones diet would write
 */
import { join, sep, dirname, basename } from 'node:path'
import { formatBytes, includeExclude } from '@onadiet/core'
import { fileOutputProblem, folderOutputProblem } from './guards'
import { listFiles } from './folder'
import { formatWhen, numbered } from './names'
import type { CliPorts } from './ports'

/** The `reason` carried by `--json` when an existing output stops (or cancels) the run. */
export const OUTPUT_EXISTS = 'OUTPUT_EXISTS' as const

/** What a real run would do about the destination, for `plan` (the phrase is rendered in format.ts). */
export type DestinationOutcome =
  /** Nothing there yet. */
  | 'new'
  /** `-o` names a file that exists: replaced without asking. */
  | 'replace'
  /** `--out` names a folder that exists, with no same-named file in the way: written into. */
  | 'write-into'
  /** Something is in the way and a person could be asked. */
  | 'ask'
  /** Something is in the way and no one can be asked. */
  | 'stop'

/** Where a dry run says a real run would write, and what it would do about what is there. */
export interface Destination {
  readonly path: string
  readonly outcome: DestinationOutcome
}

export type Resolution =
  /** Write to `path`; `replaceExisting` is true when the person agreed to replace same-named files in it. */
  | { readonly kind: 'write'; readonly path: string; readonly replaceExisting: boolean }
  /** Nothing was written: the output exists and no one could be asked. */
  | { readonly kind: 'stop'; readonly path: string; readonly message: string }
  /** The person cancelled the question. */
  | { readonly kind: 'cancel' }

/** The kind of output, which decides what counts as a clash. */
export type OutputTarget =
  | { readonly kind: 'file' }
  | { readonly kind: 'folder' }
  /** A folder the user named (`--out`); `clashes` are the relative paths already there (see {@link findClashes}). */
  | { readonly kind: 'named-folder'; readonly clashes: readonly string[] }

export interface OutputRequest {
  readonly ports: CliPorts
  /** The input file or folder: never a valid output. */
  readonly input: string
  /** The planned output path. */
  readonly path: string
  readonly target: OutputTarget
  /** A person can answer: an interactive terminal, `--json` off, `CI` unset. */
  readonly canAsk: boolean
  /** The time the question reports against; injectable for tests. */
  readonly now?: number
}

/** The first of `name-2`, `name-3`, … that does not exist yet. */
export async function firstFree(ports: CliPorts, path: string, folder: boolean): Promise<string> {
  for (let n = 2; ; n += 1) {
    const candidate = numbered(path, n, folder)
    if ((await ports.stat(candidate)) === null) return candidate
  }
}

/**
 * The files diet would write into `outDir` (same relative path as an input file that passes the filters) that
 * already exist there. Predicted from the input names before slimming; a format switch that lands on another
 * existing name is handled at write time.
 */
export async function findClashes(
  ports: CliPorts,
  inputDir: string,
  outDir: string,
  include: readonly string[] | undefined,
  exclude: readonly string[] | undefined,
): Promise<readonly string[]> {
  if ((await ports.stat(outDir)) === null) return []
  const clashes: string[] = []
  for (const rel of await listFiles(ports, inputDir)) {
    if (!includeExclude(rel, include, exclude)) continue
    if ((await ports.stat(join(outDir, rel))) !== null) clashes.push(rel)
  }
  return clashes
}

const SHOWN_NAMES = 3

/** `a.svg, b.svg, c.svg and 2 more` */
function nameList(names: readonly string[]): string {
  const shown = names.slice(0, SHOWN_NAMES).join(', ')
  const more = names.length - SHOWN_NAMES
  return more > 0 ? `${shown} and ${more} more` : shown
}

/** The message printed (and sent as `error` in JSON) when an existing output stops the run. */
export function stopMessage(req: OutputRequest): string {
  const { path, target } = req
  switch (target.kind) {
    case 'file':
      return `${path} already exists. Run diet at a terminal to choose, or pass -o <file> to name the output.`
    case 'folder':
      return `${path}/ already exists. Remove it, or choose another folder with --out.`
    case 'named-folder': {
      const n = target.clashes.length
      return (
        `${path} already has ${n} ${n === 1 ? 'file' : 'files'} with the same ${n === 1 ? 'name' : 'names'} as ` +
        `${n === 1 ? 'a file' : 'files'} diet would write (${nameList(target.clashes)}). ` +
        'Remove them, or choose another folder with --out.'
      )
    }
  }
}

/** True when something is in the way of this output. */
async function inTheWay(req: OutputRequest): Promise<boolean> {
  if (req.target.kind === 'named-folder') return req.target.clashes.length > 0
  return (await req.ports.stat(req.path)) !== null
}

export async function resolveOutput(req: OutputRequest): Promise<Resolution> {
  if (!(await inTheWay(req))) return { kind: 'write', path: req.path, replaceExisting: false }
  if (!req.canAsk) return { kind: 'stop', path: req.path, message: stopMessage(req) }
  return askAboutExisting(req)
}

/** What a real run would do about the destination, for `plan`. Writes nothing, asks nothing. */
export async function outcomeFor(req: OutputRequest): Promise<DestinationOutcome> {
  if ((await req.ports.stat(req.path)) === null) return 'new'
  if (!(await inTheWay(req))) return 'write-into'
  return req.canAsk ? 'ask' : 'stop'
}

/** What `-o <file>` does: it replaces an existing file without asking. */
export async function namedFileOutcome(ports: CliPorts, path: string): Promise<DestinationOutcome> {
  return (await ports.stat(path)) === null ? 'new' : 'replace'
}

type Answer = 'replace' | 'rename' | 'cancel'

/** r / replace, n / rename, c / cancel / Enter; anything else is asked again. */
function parseAnswer(line: string): Answer | null {
  switch (line.trim().toLowerCase()) {
    case 'r':
    case 'replace':
      return 'replace'
    case 'n':
    case 'rename':
      return 'rename'
    case '':
    case 'c':
    case 'cancel':
      return 'cancel'
    default:
      return null
  }
}

async function askAboutExisting(req: OutputRequest): Promise<Resolution> {
  const { ports, path, target } = req
  const now = req.now ?? Date.now()
  const folder = target.kind !== 'file'
  let question: string
  switch (target.kind) {
    case 'file': {
      const existing = await ports.stat(path)
      const what =
        existing === null
          ? ''
          : ` (${formatBytes(existing.size)}, ${formatWhen(existing.mtimeMs, now)})`
      question = `${path} already exists${what}.\nReplace it, rename the new file, or cancel? [r/n/C] `
      break
    }
    case 'folder':
      question =
        `${path}/ already exists${await folderCount(ports, path)}.\n` +
        'Write into it (replacing files with the same names), rename the new folder, or cancel? [r/n/C] '
      break
    case 'named-folder': {
      const n = target.clashes.length
      question =
        `${path} already has ${n} ${n === 1 ? 'file' : 'files'} with the same ${n === 1 ? 'name' : 'names'} as ` +
        `${n === 1 ? 'a file' : 'files'} diet would write (${nameList(target.clashes)}). ` +
        'Replace them, write to a new folder, or cancel? [r/n/C] '
      break
    }
  }

  let prefix = ''
  for (;;) {
    const line = await ports.ask(`${prefix}${question}`)
    if (line === null) return { kind: 'cancel' }
    const answer = parseAnswer(line)
    if (answer === 'replace') return { kind: 'write', path, replaceExisting: true }
    if (answer === 'cancel') return { kind: 'cancel' }
    if (answer === 'rename') {
      const chosen = await askNewName(req, await firstFree(ports, path, folder))
      return chosen === null
        ? { kind: 'cancel' }
        : { kind: 'write', path: chosen, replaceExisting: false }
    }
    prefix = 'Please answer r (replace), n (rename) or c (cancel).\n'
  }
}

/** ` (212 files)`, or nothing when the folder cannot be listed. */
async function folderCount(ports: CliPorts, path: string): Promise<string> {
  try {
    const n = (await listFiles(ports, path)).length
    return ` (${n} file${n === 1 ? '' : 's'})`
  } catch {
    return ''
  }
}

/**
 * `New name [<suggestion>]:` — Enter takes the suggestion; a typed name is relative to the output's folder
 * unless it contains a path separator. Asks again when the name exists or the input would be at risk. `null`
 * = cancelled (end of input or Ctrl-C).
 */
async function askNewName(req: OutputRequest, suggestion: string): Promise<string | null> {
  const { ports, path, input } = req
  const folder = req.target.kind !== 'file'
  let prefix = ''
  for (;;) {
    const line = await ports.ask(`${prefix}New name [${basename(suggestion)}]: `)
    if (line === null) return null
    const typed = line.trim()
    const candidate =
      typed === ''
        ? suggestion
        : typed.includes('/') || typed.includes(sep)
          ? typed
          : join(dirname(path), typed)
    const problem = folder
      ? await folderOutputProblem(ports, input, candidate)
      : await fileOutputProblem(ports, input, candidate)
    if (problem !== null) {
      prefix = `${problem}. Choose another name.\n`
    } else if ((await ports.stat(candidate)) !== null) {
      prefix = `${typed} already exists; choose another name.\n`
    } else {
      return candidate
    }
  }
}
