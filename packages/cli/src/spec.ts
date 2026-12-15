/**
 * The declarative `diet` command-line spec: the verbs, the shells we can complete for, and every flag the
 * parser accepts, each with its value kind, a one-line description, the help group it is listed under and the
 * verbs it applies to; plus the texts the help screen needs (plan meanings, usage lines, examples). Pure data,
 * no I/O. The completion scripts (`completion.ts`) and the help screens (`help.ts`) are generated from it, and
 * a test keeps it and the parser (`args.ts`) from drifting apart. See `packages/cli/README.md`.
 */
import { DIET_PLANS, provisionalFloor, resolvePlan } from '@onadiet/core'
import type { DietPlan, FormatRequest } from '@onadiet/core'

/** The sub-commands (single source of truth; re-exported as `COMMANDS`). */
export const VERB_COMMANDS = ['weigh', 'plan', 'check', 'checkup', 'completion', 'help'] as const
export type VerbCommand = (typeof VERB_COMMANDS)[number]

/** A verb as the user types it, or `slim` for the bare path (`diet <path>`). */
export type Verb = 'slim' | VerbCommand

/** The shells `diet completion` can print a script for. */
export const SHELLS = ['zsh', 'bash'] as const
export type Shell = (typeof SHELLS)[number]

/** The accepted values of `--format` (images only). */
export const FORMAT_VALUES: readonly FormatRequest[] = [
  'keep',
  'auto',
  'jpeg',
  'png',
  'webp',
  'avif',
]

/** What follows a flag on the command line. */
export type FlagValue =
  | { readonly kind: 'none' }
  /** A byte size such as `5mb` or `500kb`; nothing to complete. */
  | { readonly kind: 'size' }
  /** A whole number of milliseconds; nothing to complete. */
  | { readonly kind: 'ms' }
  /** A whole number (or `auto`); nothing to complete. */
  | { readonly kind: 'count' }
  /** One of a fixed list; `name` is the placeholder help prints (`<plan>`). */
  | { readonly kind: 'enum'; readonly name: string; readonly values: readonly string[] }
  /** A directory path. */
  | { readonly kind: 'dir' }
  /** A file path. */
  | { readonly kind: 'file' }
  /** Comma-separated glob patterns; nothing to complete. */
  | { readonly kind: 'globs' }

/** The headings the help screen groups flags under, in the order they are printed. */
export const FLAG_GROUPS = [
  { id: 'targets', title: 'Targets' },
  { id: 'checks', title: 'Budgets  (diet check)' },
  { id: 'output', title: 'Output' },
  { id: 'folders', title: 'Folders' },
  { id: 'safety', title: 'Safety and speed' },
] as const

/** Where a flag is listed: a {@link FLAG_GROUPS} id, `plan` (the Plans section) or `general` (the footer). */
export type FlagGroup = (typeof FLAG_GROUPS)[number]['id'] | 'plan' | 'general'

export interface FlagSpec {
  /** The flag as printed in help: the long name first, then aliases (`--under`, `-h`, …). */
  readonly names: readonly string[]
  readonly value: FlagValue
  /** One plain line (120 characters at most, no apostrophes) shared by completion and help; help wraps it. */
  readonly description: string
  /** The verbs the flag does something for; completion offers it only there. */
  readonly verbs: readonly Verb[]
  /** The help section that lists the flag on the main screen. */
  readonly group: FlagGroup
}

export interface VerbSpec {
  readonly name: Verb
  /** One plain line, lowercase, shared by completion and help. */
  readonly description: string
  /** What follows the verb on the command line, as help prints it (`<path>`); empty when nothing. */
  readonly args: string
  /** What the verb cannot run without, shown in its own usage line only (`check` needs a budget). */
  readonly required?: string
  /** One command that shows the verb in use; `diet <verb> --help` prints it. */
  readonly example: string
}

/** The plan used when `--plan` is not given. */
export const DEFAULT_PLAN: DietPlan = 'balanced'

const NONE: FlagValue = { kind: 'none' }
const SIZE: FlagValue = { kind: 'size' }

const SLIM_PLAN: readonly Verb[] = ['slim', 'plan']
const READERS: readonly Verb[] = ['slim', 'weigh', 'plan']
const EVERY_VERB: readonly Verb[] = [
  'slim',
  'weigh',
  'plan',
  'check',
  'checkup',
  'completion',
  'help',
]

/** The verbs in the order they are listed; `slim` is the bare path and is never typed. */
export const VERBS: readonly VerbSpec[] = [
  {
    name: 'slim',
    description: 'slim a file or folder (the default: diet <path>)',
    args: '<path>',
    example: 'diet report.pdf',
  },
  {
    name: 'weigh',
    description: 'what a file or folder weighs',
    args: '<path>',
    example: 'diet weigh ./photos',
  },
  {
    name: 'plan',
    description: 'what a slim would do (writes nothing)',
    args: '<path>',
    example: 'diet plan deck.pdf --plan keto',
  },
  {
    name: 'check',
    description: 'pass or fail a size budget, for CI',
    args: '<path>',
    required: '(--max <size> | --max-total <size>)',
    example: 'diet check report.pdf --max 5mb',
  },
  {
    name: 'checkup',
    description: 'which encoders are available',
    args: '',
    example: 'diet checkup',
  },
  {
    name: 'completion',
    description: `print tab completion for ${SHELLS.join(' or ')}`,
    args: '<shell>',
    example: 'diet completion zsh',
  },
  {
    name: 'help',
    description: 'show help, or help for one command',
    args: '[command]',
    example: 'diet help check',
  },
]

export const FLAGS: readonly FlagSpec[] = [
  {
    names: ['--plan'],
    value: { kind: 'enum', name: 'plan', values: DIET_PLANS },
    description: `which plan to use; the default is ${DEFAULT_PLAN}`,
    verbs: SLIM_PLAN,
    group: 'plan',
  },
  {
    names: ['--to', '--under', '--goal'],
    value: SIZE,
    description: 'one file under a size, e.g. 5mb',
    verbs: SLIM_PLAN,
    group: 'targets',
  },
  {
    names: ['--to-each'],
    value: SIZE,
    description: 'every file in a folder under a size',
    verbs: SLIM_PLAN,
    group: 'targets',
  },
  {
    names: ['--to-total'],
    value: SIZE,
    description: 'the whole folder under a size',
    verbs: SLIM_PLAN,
    group: 'targets',
  },
  {
    names: ['--max'],
    value: SIZE,
    description: 'fail if a file is larger than this',
    verbs: ['check'],
    group: 'checks',
  },
  {
    names: ['--max-total'],
    value: SIZE,
    description: 'fail if the whole folder is larger',
    verbs: ['check'],
    group: 'checks',
  },
  {
    names: ['--output', '-o'],
    value: { kind: 'file' },
    description: 'write to this file, replacing it if it exists (never the input); one file only',
    verbs: SLIM_PLAN,
    group: 'output',
  },
  {
    names: ['--out'],
    value: { kind: 'dir' },
    description: 'write into this folder',
    verbs: SLIM_PLAN,
    group: 'output',
  },
  {
    names: ['--format'],
    value: { kind: 'enum', name: 'format', values: FORMAT_VALUES },
    description:
      'images: keep (default) keeps the format, except for keto and crash; auto tries webp and avif; or jpeg, png, webp, avif',
    verbs: SLIM_PLAN,
    group: 'output',
  },
  {
    names: ['--json'],
    value: NONE,
    description: 'print a machine-readable receipt',
    verbs: ['slim', 'weigh', 'plan', 'check', 'checkup'],
    group: 'output',
  },
  {
    names: ['--include'],
    value: { kind: 'globs' },
    description: 'only files matching these globs; separate several with commas',
    verbs: ['slim', 'weigh', 'plan', 'check'],
    group: 'folders',
  },
  {
    names: ['--exclude'],
    value: { kind: 'globs' },
    description: 'skip files matching these globs; separate several with commas',
    verbs: ['slim', 'weigh', 'plan', 'check'],
    group: 'folders',
  },
  {
    names: ['--copy-unknown'],
    value: NONE,
    description: 'copy files of other types into the output (the default)',
    verbs: SLIM_PLAN,
    group: 'folders',
  },
  {
    names: ['--no-copy-unknown'],
    value: NONE,
    description: 'leave out files of other types',
    verbs: SLIM_PLAN,
    group: 'folders',
  },
  {
    names: ['--concurrency', '--jobs'],
    value: { kind: 'count' },
    description: 'files to slim at once, or auto',
    verbs: SLIM_PLAN,
    group: 'folders',
  },
  {
    names: ['--force', '--allow-signed'],
    value: NONE,
    description:
      'allow a signed PDF (slimming it breaks its signature) and drop the quality floors',
    verbs: SLIM_PLAN,
    group: 'safety',
  },
  {
    names: ['--max-input'],
    value: SIZE,
    description: 'slimming a folder skips a larger file; a larger file given alone is refused',
    verbs: READERS,
    group: 'safety',
  },
  {
    names: ['--timeout'],
    value: { kind: 'ms' },
    description: 'stop after this long: one limit for the whole run, not per file',
    verbs: SLIM_PLAN,
    group: 'safety',
  },
  {
    names: ['--fast'],
    value: NONE,
    description: 'one encode at the plan quality, no size search',
    verbs: SLIM_PLAN,
    group: 'safety',
  },
  {
    names: ['--help', '-h'],
    value: NONE,
    description: 'show help',
    verbs: EVERY_VERB,
    group: 'general',
  },
  {
    names: ['--version', '-v'],
    value: NONE,
    description: 'print the version',
    verbs: EVERY_VERB,
    group: 'general',
  },
]

/** The flags that apply to a verb, in spec order. */
export function flagsFor(verb: Verb): readonly FlagSpec[] {
  return FLAGS.filter((flag) => flag.verbs.includes(verb))
}

/**
 * Every plan, gentlest first: highest quality floor first (`cleanse`, `lowcarb`, `balanced`, `keto`, `crash`).
 * Derived from the floors rather than from `DIET_PLANS`, whose order lists the default second, so the budget
 * sweep's "first plan that fits is the gentlest" and the help screen's order can't drift from the plans.
 */
export const PLANS_GENTLEST_FIRST: readonly DietPlan[] = [...DIET_PLANS].sort(
  (a, b) => provisionalFloor(resolvePlan(b)) - provisionalFloor(resolvePlan(a)),
)

/** What each plan means, in one line; typed over every plan, so a new plan cannot ship without one. */
export const PLAN_HELP: Readonly<Record<DietPlan, string>> = {
  cleanse: 'lossless: removes only junk',
  lowcarb: 'looks the same: the strictest quality floor',
  balanced: 'the default: real savings, low surprise',
  keto: 'cuts hard',
  crash: 'smallest: visible loss accepted',
}

/** The first line of the main help screen. */
export const TAGLINE =
  'diet — put your files on a diet. Shrinks PDFs, images and SVGs on your machine.'

/** The ways to call `diet`, for the Usage section of the main help screen. */
export const USAGE: readonly { readonly synopsis: string; readonly description: string }[] = [
  { synopsis: 'diet <file> [options]', description: 'slim one file' },
  { synopsis: 'diet <folder> [options]', description: 'slim every file in a folder' },
  { synopsis: 'diet weigh|plan|check <path>', description: 'weigh, plan or check without writing' },
]

/** Worked commands for the main help screen; `note` is what the command produces, when worth saying. */
export const EXAMPLES: readonly { readonly command: string; readonly note?: string }[] = [
  { command: 'diet report.pdf', note: '→ report-balanced-diet.pdf' },
  { command: 'diet scan.pdf --to 2mb --plan lowcarb' },
  { command: 'diet ./photos --to-each 500kb --out ./slim' },
  { command: 'diet plan deck.pdf --plan keto' },
]

export const DOCS_URL = 'https://github.com/on-a-diet/onadiet'
