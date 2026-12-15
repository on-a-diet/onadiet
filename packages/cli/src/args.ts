/**
 * Pure argv parser — turns tokens into a typed {@link Parsed} command (or a usage error). No I/O, so it's
 * trivially testable; `run` executes the parsed result against injected ports.
 */
import { DIET_PLANS, OnadietError, parseSize, resolvePlan } from '@onadiet/core'
import type { DietPlan, FormatRequest } from '@onadiet/core'
import {
  DEFAULT_PLAN,
  FLAGS,
  FORMAT_VALUES,
  PLANS_GENTLEST_FIRST,
  SHELLS,
  VERB_COMMANDS,
  type Shell,
  type VerbCommand,
} from './spec'

/** The verbs that operate on a file (the bare path defaults to `slim`). */
export type RunCommand = 'slim' | 'weigh' | 'plan' | 'check'

export interface Options {
  readonly plan: DietPlan
  readonly json: boolean
  /** Proceed on a signed PDF (invalidates the signature). Maps to `--force` / `--allow-signed`. */
  readonly force: boolean
  /** Byte target for slim/plan (`--to` / `--under` / `--goal`). On a folder this is a usage error. */
  readonly targetBytes?: number
  /** Folder mode: per-file byte target for slim/plan (`--to-each`) — caps every recognized file. */
  readonly toEach?: number
  /** Folder mode: whole-tree byte budget for slim/plan (`--to-total`) — the uniform-quality folder budget. */
  readonly toTotal?: number
  /** Budget for `check` (`--max`) — per-file. */
  readonly maxBytes?: number
  /** Folder mode: whole-tree budget for `check` (`--max-total`). */
  readonly maxTotal?: number
  /** Skip (with a reason) any input file larger than this — a fail-fast memory guard (`--max-input`). */
  readonly maxInputBytes?: number
  /** Abort a slim that runs longer than this many milliseconds (`--timeout`) — a deadline for slow files. */
  readonly timeoutMs?: number
  /** Fixed-quality fast path (`--fast`): encode once at the plan's nominal quality, skip the size search.
   * Mutually exclusive with a byte target. */
  readonly fast?: boolean
  /** Output directory (`--out`); default writes `<name>-<plan>-diet.<ext>` (file) or `<dir>-<plan>-diet/`
   * (folder). A same-named file already in it is asked about, like the default output. */
  readonly out?: string
  /** Output file (`-o` / `--output`), single file only; named exactly, so an existing file is replaced. */
  readonly output?: string
  /** Output format for images (`--format`): keep|auto|jpeg|png|webp|avif. Ignored for PDFs. */
  readonly format?: FormatRequest
  /** Folder mode: only slim files matching these globs (`--include`). Empty = all. */
  readonly include?: readonly string[]
  /** Folder mode: skip files matching these globs (`--exclude`). */
  readonly exclude?: readonly string[]
  /** Folder mode: copy non-recognized files into the output tree (`--copy-unknown`, default on). */
  readonly copyUnknown: boolean
  /** Folder mode: max files slimmed in parallel (`--concurrency`/`--jobs`). Omitted = a CPU-based default. */
  readonly concurrency?: number
}

export type Parsed =
  /** `--help`: the main screen, or one command's screen when a command was named. */
  | { readonly kind: 'help'; readonly command?: VerbCommand }
  | { readonly kind: 'version' }
  | { readonly kind: 'checkup'; readonly json: boolean }
  | { readonly kind: 'completion'; readonly shell: Shell }
  | {
      readonly kind: 'usage-error'
      readonly message: string
      /** The command the user typed, so the error can point at its help. */
      readonly command?: VerbCommand
      /** `--json` was given: the error is reported as a JSON object. */
      readonly json: boolean
    }
  | {
      readonly kind: 'run'
      readonly command: RunCommand
      readonly file: string
      readonly options: Options
    }

const RUN_COMMANDS: ReadonlySet<string> = new Set<RunCommand>(['weigh', 'plan', 'check'])
const SIZE_FLAGS = new Set(['--to', '--under', '--goal'])

export function parseArgs(argv: readonly string[]): Parsed {
  const command = commandNamed(argv)
  if (argv.length === 0 || hasFlag(argv, '--help')) {
    return { kind: 'help', ...(command !== undefined ? { command } : {}) }
  }
  if (hasFlag(argv, '--version')) return { kind: 'version' }
  const parsed = parseCommandLine(argv)
  if (parsed.kind !== 'usage-error') return parsed
  return {
    ...parsed,
    json: argv.includes('--json'),
    ...(command !== undefined ? { command } : {}),
  }
}

/** True when `argv` holds the flag under any of its spec names (`--help` or `-h`). */
function hasFlag(argv: readonly string[], name: string): boolean {
  const names = FLAGS.find((flag) => flag.names.includes(name))?.names ?? []
  return argv.some((arg) => names.includes(arg))
}

/** The words of the line that are not flags or a flag's value, in order. */
function wordsOf(argv: readonly string[]): string[] {
  const words: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string
    const flag = FLAGS.find((f) => f.names.includes(arg))
    if (flag !== undefined) {
      if (flag.value.kind !== 'none') i += 1 // skip the value
    } else if (!arg.startsWith('-')) {
      words.push(arg)
    }
  }
  return words
}

function isCommand(word: string | undefined): word is VerbCommand {
  return word !== undefined && (VERB_COMMANDS as readonly string[]).includes(word)
}

/**
 * The sub-command the user typed: the first word that is not a flag or a flag's value. After `help`, the
 * command it names (`diet help check`), so a `--help` anywhere on that line shows the same screen.
 */
function commandNamed(argv: readonly string[]): VerbCommand | undefined {
  const [first, second] = wordsOf(argv)
  if (first === 'help' && isCommand(second)) return second
  return isCommand(first) ? first : undefined
}

function parseCommandLine(argv: readonly string[]): Parsed {
  const positionals: string[] = []
  let plan: DietPlan = DEFAULT_PLAN
  let planSet = false // was --plan given explicitly? (distinct from the 'balanced' default)
  let json = false
  let force = false
  let targetBytes: number | undefined
  let toEach: number | undefined
  let toTotal: number | undefined
  let maxBytes: number | undefined
  let maxTotal: number | undefined
  let maxInputBytes: number | undefined
  let timeoutMs: number | undefined
  let out: string | undefined
  let output: string | undefined
  let format: FormatRequest | undefined
  const include: string[] = []
  const exclude: string[] = []
  let copyUnknown = true
  let concurrency: number | undefined
  let fast = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === '--json') json = true
    else if (arg === '--fast') fast = true
    else if (arg === '--force' || arg === '--allow-signed') force = true
    else if (SIZE_FLAGS.has(arg)) {
      const size = parseSizeArg(argv[++i])
      if (size === null) return usageError(`${arg} needs a size (e.g. 5mb, 500kb).`)
      targetBytes = size
    } else if (arg === '--max') {
      const size = parseSizeArg(argv[++i])
      if (size === null) return usageError('--max needs a size (e.g. 5mb, 500kb).')
      maxBytes = size
    } else if (arg === '--to-each') {
      const size = parseSizeArg(argv[++i])
      if (size === null) return usageError('--to-each needs a size (e.g. 500kb, 2mb).')
      toEach = size
    } else if (arg === '--max-total') {
      const size = parseSizeArg(argv[++i])
      if (size === null) return usageError('--max-total needs a size (e.g. 25mb).')
      maxTotal = size
    } else if (arg === '--max-input') {
      const size = parseSizeArg(argv[++i])
      if (size === null || size <= 0)
        return usageError('--max-input needs a positive size (e.g. 50mb).')
      maxInputBytes = size
    } else if (arg === '--timeout') {
      const value = argv[++i]
      const ms = value !== undefined ? Number(value) : NaN
      if (!Number.isInteger(ms) || ms <= 0) {
        return usageError('--timeout needs a positive whole number of milliseconds (e.g. 5000).')
      }
      timeoutMs = ms
    } else if (arg === '--to-total') {
      const size = parseSizeArg(argv[++i])
      if (size === null) return usageError('--to-total needs a size (e.g. 25mb).')
      toTotal = size
    } else if (arg === '--include' || arg === '--exclude') {
      const value = argv[++i]
      if (value === undefined || value.startsWith('-')) {
        return usageError(`${arg} needs a glob (e.g. "*.jpg,**/vendor/**").`)
      }
      const globs = value
        .split(',')
        .map((g) => g.trim())
        .filter((g) => g !== '')
      ;(arg === '--include' ? include : exclude).push(...globs)
    } else if (arg === '--copy-unknown') {
      copyUnknown = true
    } else if (arg === '--no-copy-unknown') {
      copyUnknown = false
    } else if (arg === '--concurrency' || arg === '--jobs') {
      const value = argv[++i]
      if (value === undefined) return usageError(`${arg} needs a number (e.g. 4) or "auto".`)
      if (value !== 'auto') {
        const n = Number(value)
        if (!Number.isInteger(n) || n < 0) {
          return usageError(`${arg} must be a non-negative integer or "auto".`)
        }
        if (n > 0) concurrency = n // 0 / "auto" → leave a CPU-based default
      }
    } else if (arg === '--plan') {
      const value = argv[++i]
      if (value === undefined || value.startsWith('-')) {
        return usageError(`--plan needs a value: ${PLANS_GENTLEST_FIRST.join(', ')}.`)
      }
      if (!isPlan(value)) {
        return usageError(`--plan must be one of: ${PLANS_GENTLEST_FIRST.join(', ')}.`)
      }
      plan = resolvePlan(value).plan
      planSet = true
    } else if (arg === '--out') {
      const value = argv[++i]
      if (value === undefined || value.startsWith('-')) return usageError('--out needs a folder.')
      out = value
    } else if (arg === '--output' || arg === '-o') {
      const value = argv[++i]
      if (value === undefined || value === '' || value.startsWith('-'))
        return usageError(`${arg} needs a file name.`)
      output = value
    } else if (arg === '--format') {
      const value = argv[++i]
      if (value === undefined || !isFormat(value)) {
        return usageError(`--format must be one of: ${FORMAT_VALUES.join(', ')}.`)
      }
      format = value
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option "${arg}"`)
    } else {
      positionals.push(arg)
    }
  }

  const head = positionals[0]
  if (head === 'checkup') {
    if (positionals.length > 1) return usageError(`unexpected argument "${positionals[1]}"`)
    return { kind: 'checkup', json }
  }

  if (head === 'completion') {
    const shell = positionals[1]
    if (shell === undefined || !(SHELLS as readonly string[]).includes(shell)) {
      return usageError(`completion needs a shell: ${SHELLS.join(' or ')}.`)
    }
    if (positionals.length > 2) return usageError(`unexpected argument "${positionals[2]}"`)
    return { kind: 'completion', shell: shell as Shell }
  }

  if (head === 'help') {
    const named = positionals[1]
    if (positionals.length > 2) return usageError(`unexpected argument "${positionals[2]}"`)
    if (named === undefined) return { kind: 'help' }
    if (!isCommand(named)) return usageError(`help: no command "${named}".`)
    return { kind: 'help', command: named }
  }

  const command: RunCommand =
    head !== undefined && RUN_COMMANDS.has(head) ? (head as RunCommand) : 'slim'
  const fileIndex = command === 'slim' ? 0 : 1
  const file = positionals[fileIndex]
  if (file === undefined) {
    return usageError(command === 'slim' ? 'no file given.' : `${command} needs a file.`)
  }
  // Surplus positionals usually mean a mistyped verb (`diet weugh a.pdf` → slim of "weugh") or a stray arg.
  if (positionals.length > fileIndex + 1) {
    return usageError(`unexpected argument "${positionals[fileIndex + 1]}"`)
  }
  if (command === 'check' && maxBytes === undefined && maxTotal === undefined) {
    return usageError(
      'check needs a budget: --max <size> (per file) or --max-total <size> (a folder)',
    )
  }
  if (toEach !== undefined && toTotal !== undefined) {
    return usageError('use --to-each (per file) OR --to-total (whole tree), not both')
  }
  // --to-total sweeps the plans itself to fit the budget, so an explicit --plan would be silently ignored.
  // Reject it rather than drop it (fail fast > a surprising no-op).
  if (toTotal !== undefined && planSet) {
    return usageError(
      '--to-total chooses the plan to fit the budget — drop --plan (or use --to-each)',
    )
  }
  // -o names the one output file and --out a folder to put it in: giving both is ambiguous.
  if (output !== undefined && out !== undefined) {
    return usageError('use -o <file> OR --out <folder>, not both')
  }
  // --fast means "don't search for a size", so it's contradictory with any byte target.
  if (fast && (targetBytes !== undefined || toEach !== undefined || toTotal !== undefined)) {
    return usageError(
      '--fast skips the size search, so it cannot be combined with --to/--to-each/--to-total',
    )
  }

  const options: Options = {
    plan,
    json,
    force,
    copyUnknown,
    ...(targetBytes !== undefined ? { targetBytes } : {}),
    ...(toEach !== undefined ? { toEach } : {}),
    ...(toTotal !== undefined ? { toTotal } : {}),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(maxTotal !== undefined ? { maxTotal } : {}),
    ...(maxInputBytes !== undefined ? { maxInputBytes } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(fast ? { fast: true } : {}),
    ...(out !== undefined ? { out } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(include.length > 0 ? { include } : {}),
    ...(exclude.length > 0 ? { exclude } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
  }
  return { kind: 'run', command, file, options }
}

function parseSizeArg(value: string | undefined): number | null {
  if (value === undefined || value.startsWith('-')) return null
  try {
    return parseSize(value)
  } catch (error) {
    if (error instanceof OnadietError) return null
    throw error
  }
}

function isPlan(value: string): value is DietPlan {
  return (DIET_PLANS as readonly string[]).includes(value)
}

function isFormat(value: string): value is FormatRequest {
  return (FORMAT_VALUES as readonly string[]).includes(value)
}

function usageError(message: string): Parsed {
  return { kind: 'usage-error', message, json: false }
}
