/**
 * What to do when a run's output already exists. The default output (a name the tool chose) never replaces a
 * file or folder silently: `--if-exists` answers up front, a person at a terminal is asked, and anyone else
 * gets a stop. A destination the user named (`-o`, `--out`) is replaced without asking. All I/O goes through
 * the injected ports, so every path below is a unit test with fakes.
 *
 *   resolveOutput(path)
 *     ├── nothing there ───────────────► write
 *     ├── you named it ────────────────► write (replace)
 *     ├── --if-exists replace ─────────► write (replace)
 *     ├── --if-exists rename ──────────► write the first free  name-2, name-3, …
 *     ├── --if-exists stop ────────────► stop
 *     ├── a person can answer ─────────► ask: r replace │ n new name │ c / Enter / Ctrl-C cancel
 *     └── no one to ask ───────────────► stop
 */
import { resolve, sep, dirname, join, basename } from 'node:path'
import { formatBytes } from '@onadiet/core'
import { listFiles } from './folder'
import { formatWhen, numbered } from './names'
import type { CliPorts, PathStat } from './ports'
import type { IfExists } from './spec'

export type Resolution =
  /** Write to `path` (replacing what is there when it exists). */
  | { readonly kind: 'write'; readonly path: string }
  /** Nothing was written: the output exists and nothing allowed replacing or renaming it. */
  | { readonly kind: 'stop'; readonly path: string; readonly message: string }
  /** The person cancelled the question. */
  | { readonly kind: 'cancel'; readonly path: string }

export interface OutputRequest {
  readonly ports: CliPorts
  /** The input file or folder: never a valid output. */
  readonly input: string
  /** The planned output path. */
  readonly path: string
  readonly folder: boolean
  /** The user named this destination (`-o` or `--out`), so an existing file is replaced without asking. */
  readonly explicit: boolean
  readonly ifExists: IfExists | undefined
  /** A person can answer: the ports are interactive and `--json` is off. */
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

/** The message printed (and sent as `error` in JSON) when an existing output stops the run. */
export function existsMessage(path: string, folder: boolean, ifExists?: IfExists): string {
  const name = folder ? `${path}/` : path
  if (ifExists === 'stop') return `${name} already exists (--if-exists stop); nothing written.`
  return folder
    ? `${name} already exists. Add --if-exists replace or --if-exists rename.`
    : `${name} already exists. Add --if-exists replace or --if-exists rename, or -o <file> to choose a name.`
}

export async function resolveOutput(req: OutputRequest): Promise<Resolution> {
  const { ports, path, folder } = req
  const existing = await ports.stat(path)
  if (existing === null || req.explicit) return { kind: 'write', path }
  switch (req.ifExists) {
    case 'replace':
      return { kind: 'write', path }
    case 'rename':
      return { kind: 'write', path: await firstFree(ports, path, folder) }
    case 'stop':
      return { kind: 'stop', path, message: existsMessage(path, folder, 'stop') }
    case undefined:
      break
  }
  if (!req.canAsk) return { kind: 'stop', path, message: existsMessage(path, folder) }
  return askAboutExisting(req, existing)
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

async function askAboutExisting(req: OutputRequest, existing: PathStat): Promise<Resolution> {
  const { ports, path, folder } = req
  const now = req.now ?? Date.now()
  const head = folder
    ? `${path}/ already exists${await folderCount(ports, path)}.`
    : `${path} already exists (${formatBytes(existing.size)}, ${formatWhen(existing.mtimeMs, now)}).`
  const choice = folder
    ? 'Write into it (replacing files with the same names), rename the new folder, or cancel? [r/n/C] '
    : 'Replace it, rename the new file, or cancel? [r/n/C] '

  let prefix = ''
  for (;;) {
    const line = await ports.ask(`${prefix}${head}\n${choice}`)
    if (line === null) return { kind: 'cancel', path }
    const answer = parseAnswer(line)
    if (answer === 'replace') return { kind: 'write', path }
    if (answer === 'cancel') return { kind: 'cancel', path }
    if (answer === 'rename') {
      const chosen = await askNewName(req, await firstFree(ports, path, folder))
      return chosen === null ? { kind: 'cancel', path } : { kind: 'write', path: chosen }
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
 * unless it contains a path separator. Asks again when the name exists or is the input. `null` = cancelled
 * (end of input or Ctrl-C).
 */
async function askNewName(req: OutputRequest, suggestion: string): Promise<string | null> {
  const { ports, path, folder } = req
  const inputAbs = resolve(req.input)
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
    const abs = resolve(candidate)
    if (abs === inputAbs || (folder && abs.startsWith(inputAbs + sep))) {
      prefix = `${typed} is the input${folder ? ' (or inside it)' : ''}; choose another name.\n`
    } else if ((await ports.stat(candidate)) !== null) {
      prefix = `${typed} already exists; choose another name.\n`
    } else {
      return candidate
    }
  }
}

/**
 * What a real run would do about an existing output, for `plan`: `null` when nothing exists, else the phrase
 * in `(exists; a real run would …)`. Writes nothing and asks nothing.
 */
export async function wouldDo(req: OutputRequest): Promise<string | null> {
  const { ports, path, folder } = req
  if ((await ports.stat(path)) === null) return null
  if (req.explicit || req.ifExists === 'replace') {
    return folder ? 'write into it' : 'replace it'
  }
  if (req.ifExists === 'rename') return `write ${basename(await firstFree(ports, path, folder))}`
  if (req.ifExists === 'stop' || !req.canAsk) return 'stop'
  return 'ask'
}
