/**
 * The declarative `diet` command-line spec: the verbs, the shells we can complete for, and every flag the
 * parser accepts, each with its value kind, a one-line description and the verbs it applies to. Pure data, no
 * I/O. The completion scripts are generated from it (`completion.ts`), and a test keeps it and the parser
 * (`args.ts`) from drifting apart. See `packages/cli/README.md`.
 */
import { DIET_PLANS } from '@onadiet/core'
import type { FormatRequest } from '@onadiet/core'

/** The sub-commands (single source of truth; re-exported as `COMMANDS`). */
export const VERB_COMMANDS = ['weigh', 'plan', 'check', 'checkup', 'completion'] as const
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

/** The accepted values of `--if-exists`: what to do when the default output already exists. */
export const IF_EXISTS_VALUES = ['replace', 'rename', 'stop'] as const
export type IfExists = (typeof IF_EXISTS_VALUES)[number]

/** What follows a flag on the command line. */
export type FlagValue =
  | { readonly kind: 'none' }
  /** A byte size such as `5mb` or `500kb`; nothing to complete. */
  | { readonly kind: 'size' }
  /** A whole number of milliseconds; nothing to complete. */
  | { readonly kind: 'ms' }
  /** A whole number (or `auto`); nothing to complete. */
  | { readonly kind: 'count' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  /** A directory path. */
  | { readonly kind: 'dir' }
  /** A file path. */
  | { readonly kind: 'file' }
  /** Comma-separated glob patterns; nothing to complete. */
  | { readonly kind: 'globs' }

export interface FlagSpec {
  /** The flag as printed in help: the long name first, then aliases (`--under`, `-h`, …). */
  readonly names: readonly string[]
  readonly value: FlagValue
  /** One plain sentence for the user. */
  readonly description: string
  /** The verbs the flag does something for; completion offers it only there. */
  readonly verbs: readonly Verb[]
}

export interface VerbSpec {
  readonly name: Verb
  readonly description: string
}

const NONE: FlagValue = { kind: 'none' }
const SIZE: FlagValue = { kind: 'size' }

const SLIM_PLAN: readonly Verb[] = ['slim', 'plan']
const READERS: readonly Verb[] = ['slim', 'weigh', 'plan']
const EVERY_VERB: readonly Verb[] = ['slim', 'weigh', 'plan', 'check', 'checkup', 'completion']

/** The verbs in the order they are listed; `slim` is the bare path and is never typed. */
export const VERBS: readonly VerbSpec[] = [
  { name: 'slim', description: 'Slim a file or folder (the default: diet <path>)' },
  { name: 'weigh', description: 'See what a file or folder weighs, without writing' },
  { name: 'plan', description: 'Dry run: what slimming would do, without writing' },
  { name: 'check', description: 'CI check: pass or fail against a size budget' },
  { name: 'checkup', description: 'Show which engines are available' },
  { name: 'completion', description: 'Print a tab-completion script (zsh or bash)' },
]

export const FLAGS: readonly FlagSpec[] = [
  {
    names: ['--help', '-h'],
    value: NONE,
    description: 'Show usage',
    verbs: EVERY_VERB,
  },
  {
    names: ['--json'],
    value: NONE,
    description: 'Print machine-readable JSON',
    verbs: ['slim', 'weigh', 'plan', 'check', 'checkup'],
  },
  {
    names: ['--plan'],
    value: { kind: 'enum', values: DIET_PLANS },
    description: 'Diet plan, from gentlest to most aggressive',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--to', '--under', '--goal'],
    value: SIZE,
    description: 'Target size for one file, e.g. 2mb',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--to-each'],
    value: SIZE,
    description: 'Target size for every file in a folder',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--to-total'],
    value: SIZE,
    description: 'Size budget for a whole folder',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--max'],
    value: SIZE,
    description: 'Largest size a file may be',
    verbs: ['check'],
  },
  {
    names: ['--max-total'],
    value: SIZE,
    description: 'Largest size a whole folder may be',
    verbs: ['check'],
  },
  {
    names: ['--max-input'],
    value: SIZE,
    description: 'Skip input files larger than this',
    verbs: READERS,
  },
  {
    names: ['--timeout'],
    value: { kind: 'ms' },
    description: 'Stop after this many milliseconds',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--fast'],
    value: NONE,
    description: 'Encode once at the plan quality, skip the size search',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--force', '--allow-signed'],
    value: NONE,
    description: 'Slim a signed PDF anyway (breaks the signature)',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--output', '-o'],
    value: { kind: 'file' },
    description: 'File to write the slimmed output to (one file only)',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--out'],
    value: { kind: 'dir' },
    description: 'Directory to write the slimmed output to',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--if-exists'],
    value: { kind: 'enum', values: IF_EXISTS_VALUES },
    description: 'If the output exists: replace it, rename the new one, or stop',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--format'],
    value: { kind: 'enum', values: FORMAT_VALUES },
    description: 'Output format for images',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--include'],
    value: { kind: 'globs' },
    description: 'Only files matching these globs',
    verbs: ['slim', 'weigh', 'plan', 'check'],
  },
  {
    names: ['--exclude'],
    value: { kind: 'globs' },
    description: 'Skip files matching these globs',
    verbs: ['slim', 'weigh', 'plan', 'check'],
  },
  {
    names: ['--copy-unknown'],
    value: NONE,
    description: 'Copy files diet cannot slim into the output (default)',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--no-copy-unknown'],
    value: NONE,
    description: 'Leave files diet cannot slim out of the output',
    verbs: SLIM_PLAN,
  },
  {
    names: ['--concurrency', '--jobs'],
    value: { kind: 'count' },
    description: 'Files to slim in parallel, or auto',
    verbs: SLIM_PLAN,
  },
]

/** The flags that apply to a verb, in spec order. */
export function flagsFor(verb: Verb): readonly FlagSpec[] {
  return FLAGS.filter((flag) => flag.verbs.includes(verb))
}
