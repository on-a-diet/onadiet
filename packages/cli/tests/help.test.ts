import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HELP_WIDTH, renderHelp } from '../src/help'
import { parseArgs } from '../src/index'
import { defaultFilePath } from '../src/names'
import { run } from '../src/run'
import { EXAMPLES, FLAGS, VERBS, VERB_COMMANDS, flagsFor } from '../src/spec'
import { fakeWorld } from './fake-ports'

const here = dirname(fileURLToPath(import.meta.url))
const plain = { bold: false }
const ESC = String.fromCharCode(27)
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g')

const MAIN = `diet — put your files on a diet. Shrinks PDFs, images and SVGs on your machine.

Usage
  diet <file> [options]         slim one file
  diet <folder> [options]       slim every file in a folder
  diet weigh|plan|check <path>  weigh, plan or check without writing

Commands
  weigh <path>         what a file or folder weighs
  plan <path>          what a slim would do (writes nothing)
  check <path>         pass or fail a size budget, for CI
  checkup              which encoders are available
  completion <shell>   print tab completion for zsh or bash
  help [command]       show help, or help for one command

Plans  (from least to most saving)
  --plan <plan>        which plan to use; the default is balanced
  cleanse              lossless: removes only junk
  lowcarb              looks the same: the strictest quality floor
  balanced             the default: real savings, low surprise
  keto                 cuts hard
  crash                smallest: visible loss accepted

Targets
  --to <size>          one file under a size, e.g. 5mb
  --to-each <size>     every file in a folder under a size
  --to-total <size>    the whole folder under a size

Budgets  (diet check)
  --max <size>         fail if a file is larger than this
  --max-total <size>   fail if the whole folder is larger

Output
  -o, --output <file>  write to this file, replacing it if it exists (never the
                       input); one file only
  --out <folder>       write into this folder
  --format <format>    images: keep (default) keeps the format, except for keto
                       and crash; auto tries webp and avif; or jpeg, png, webp,
                       avif
  --json               print a machine-readable receipt

Folders
  --include <glob>     only files matching these globs; separate several with
                       commas
  --exclude <glob>     skip files matching these globs; separate several with
                       commas
  --copy-unknown       copy files of other types into the output (the default)
  --no-copy-unknown    leave out files of other types
  --concurrency <n>    files to slim at once, or auto

Safety and speed
  --force              allow a signed PDF (slimming it breaks its signature) and
                       drop the quality floors
  --max-input <size>   slimming a folder skips a larger file; a larger file
                       given alone is refused
  --timeout <ms>       stop after this long: one limit for the whole run, not
                       per file
  --fast               one encode at the plan quality, no size search

Examples
  diet report.pdf                             → report-balanced-diet.pdf
  diet scan.pdf --to 2mb --plan lowcarb
  diet ./photos --to-each 500kb --out ./slim
  diet plan deck.pdf --plan keto

  -h, --help · -v, --version · diet <command> --help for one command
  Docs: https://github.com/on-a-diet/onadiet
`

/** The flag names a command screen lists: every word starting with a dash at the start of an option line. */
function listedFlags(screen: string): string[] {
  const options = screen.split('\nOptions\n')[1]?.split('\n\n')[0] ?? ''
  // A wrapped description continues on a deeper-indented line that is not a flag line.
  return options
    .split('\n')
    .filter((line) => /^ {2}-/.test(line))
    .flatMap((line) => {
      const label = line.trim().split(/ {2,}/)[0] ?? ''
      return label.split(', ').map((name) => name.split(' ')[0] as string)
    })
}

describe('help screens', () => {
  it('prints the main screen exactly (a wording change must be deliberate)', () => {
    expect(renderHelp(undefined, plain)).toBe(MAIN)
  })

  it('keeps every line of every screen within 80 columns', () => {
    for (const command of [undefined, ...VERB_COMMANDS]) {
      for (const line of renderHelp(command, plain).split('\n')) {
        expect([...line].length, line).toBeLessThanOrEqual(HELP_WIDTH)
      }
    }
  })

  it('lists every verb and every flag of the spec on the main screen, each flag on its own line', () => {
    const screen = renderHelp(undefined, plain)
    const lines = screen.split('\n')
    for (const verb of VERBS.filter((v) => v.name !== 'slim')) {
      expect(screen, verb.name).toMatch(new RegExp(`^ {2}${verb.name}\\b`, 'm'))
    }
    for (const flag of FLAGS.filter((f) => f.group !== 'plan' && f.group !== 'general')) {
      const own = lines.filter(
        (line) => line.includes(`${flag.names[0]} `) || line.includes(`${flag.names[0]}  `),
      )
      expect(own.length, flag.names[0]).toBeGreaterThanOrEqual(1)
    }
    expect(screen).toContain('--plan')
    expect(screen).toContain('-h, --help · -v, --version')
  })

  it.each(VERB_COMMANDS)('the %s screen lists exactly the flags that apply to it', (command) => {
    const expected = flagsFor(command)
      .flatMap((flag) => flag.names)
      .sort()
    expect(listedFlags(renderHelp(command, plain)).sort()).toEqual(expected)
    expect(renderHelp(command, plain)).toContain(`diet ${command}`)
    expect(renderHelp(command, plain)).toContain(VERBS.find((v) => v.name === command)!.example)
  })

  it('shows the flags that do not apply nowhere on a command screen (weigh has no --plan, check has --max)', () => {
    expect(renderHelp('weigh', plain)).not.toContain('--plan')
    expect(renderHelp('weigh', plain)).not.toContain('--max ')
    expect(renderHelp('check', plain)).toContain('--max ')
  })

  it('shows every alias on a command screen', () => {
    const plan = renderHelp('plan', plain)
    for (const alias of ['--under', '--goal', '--jobs', '--allow-signed', '-o']) {
      expect(plan).toContain(alias)
    }
  })

  it('has examples that parse, and notes that match the naming rule', () => {
    for (const { command } of EXAMPLES) {
      expect(parseArgs(command.split(' ').slice(1)).kind, command).not.toBe('usage-error')
    }
    for (const verb of VERBS) {
      expect(parseArgs(verb.example.split(' ').slice(1)).kind, verb.example).not.toBe('usage-error')
    }
    expect(EXAMPLES[0]?.note).toBe(`→ ${defaultFilePath('report.pdf', 'balanced', '.pdf')}`)
  })

  it('wraps a long description under its own text, aligned, never past 80 columns', () => {
    const lines = renderHelp(undefined, plain).split('\n')
    const column = (lines.find((line) => line.startsWith('  --out <folder>')) ?? '').indexOf(
      'write',
    )
    expect(column).toBeGreaterThan(0)
    for (const flag of FLAGS.filter((f) => f.group !== 'plan' && f.group !== 'general')) {
      const at = lines.findIndex(
        (line) =>
          line.startsWith(`  ${flag.names[0]} `) || line.startsWith(`  -o, ${flag.names[0]} `),
      )
      expect(at, flag.names[0]).toBeGreaterThanOrEqual(0)
      const parts = [(lines[at] as string).slice(column)]
      for (let next = at + 1; (lines[next] ?? '').startsWith(' '.repeat(column)); next += 1) {
        parts.push((lines[next] as string).slice(column))
      }
      expect(parts.join(' '), flag.names[0]).toBe(flag.description)
    }
    // Control: some description really wrapped.
    expect(lines.filter((line) => line.startsWith(' '.repeat(column))).length).toBeGreaterThan(3)
  })

  it('says what is destructive or easy to get wrong, in the words of the flag', () => {
    const screen = renderHelp(undefined, plain).replace(/\n\s+/g, ' ')
    expect(screen).toContain('replacing it if it exists (never the input)')
    expect(screen).toContain('slimming it breaks its signature) and drop the quality floors')
    expect(screen).toContain('one limit for the whole run, not per file')
    expect(screen).toContain(
      'slimming a folder skips a larger file; a larger file given alone is refused',
    )
    expect(screen).toContain('keep (default) keeps the format, except for keto and crash')
    expect(screen).toContain('auto tries webp and avif')
    expect(screen).toContain('only files matching these globs; separate several with commas')
    expect(screen).toContain('skip files matching these globs; separate several with commas')
  })

  it('gives --plan its own line with the default named, above the plans it chooses from', () => {
    const lines = renderHelp(undefined, plain).split('\n')
    const at = lines.findIndex((line) => line.startsWith('  --plan <plan>'))
    expect(lines[at]).toContain('the default is balanced')
    expect(lines[at - 1]).toMatch(/^Plans/)
    expect(lines[at + 1]).toMatch(/^ {2}cleanse /)
  })

  it('shows on the check screen that a budget is required, and offers no path to checkup or completion', () => {
    expect(renderHelp('check', plain)).toContain(
      'diet check <path> (--max <size> | --max-total <size>) [options]',
    )
    expect(renderHelp('checkup', plain)).toContain('\n  diet checkup [options]\n')
    expect(renderHelp('completion', plain)).toContain('\n  diet completion <shell>\n')
    expect(renderHelp(undefined, plain)).not.toContain('diet <command> <path>')
  })

  it('is routed: bare diet, -h and --help print the main screen; <file> --help too', async () => {
    const { ports } = fakeWorld({})
    for (const argv of [[], ['-h'], ['--help'], ['a.pdf', '--help'], ['--to', '--help']]) {
      const res = await run(argv, ports)
      expect(res, argv.join(' ')).toEqual({ code: 0, output: MAIN, errorOutput: '' })
    }
  })

  it('is routed: <command> --help prints that command, wherever the flag sits', async () => {
    const { ports } = fakeWorld({})
    for (const command of VERB_COMMANDS) {
      const expected = renderHelp(command, plain)
      for (const argv of [
        [command, '--help'],
        [command, '-h'],
        ['--help', command],
      ]) {
        expect((await run(argv, ports)).output, argv.join(' ')).toBe(expected)
      }
    }
    // A flag's value is not mistaken for the command.
    expect((await run(['plan', '--out', 'check', '--help'], ports)).output).toBe(
      renderHelp('plan', plain),
    )
  })

  it('is routed: diet help and diet help <command> print the same screens as --help', async () => {
    const { ports } = fakeWorld({})
    expect(await run(['help'], ports)).toEqual({ code: 0, output: MAIN, errorOutput: '' })
    for (const command of VERB_COMMANDS) {
      expect((await run(['help', command], ports)).output, command).toBe(
        (await run([command, '--help'], ports)).output,
      )
    }
    expect((await run(['help', 'check', '--help'], ports)).output).toBe(renderHelp('check', plain))
  })

  it('refuses help for a word that is not a command, naming the way out', async () => {
    const { ports } = fakeWorld({})
    const res = await run(['help', 'nope'], ports)
    expect(res.code).toBe(3)
    expect(res.output).toBe('')
    expect(res.errorOutput).toContain('no command "nope"')
    expect((await run(['help', 'check', 'weigh'], ports)).code).toBe(3)
  })

  it('treats a file literally named help as a path only when it is written ./help', async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><metadata>m</metadata><rect width="9" height="9"/></svg>',
    )
    const { ports, world } = fakeWorld({ help: svg })
    expect((await run(['help'], ports)).output).toBe(MAIN)
    expect(world.writes).toEqual([])
    const res = await run(['./help'], fakeWorld({ './help': svg }).ports)
    expect(res.code).toBe(0)
    expect(parseArgs(['./help'])).toMatchObject({ kind: 'run', command: 'slim', file: './help' })
  })

  it('wins over a usage error elsewhere on the line', async () => {
    const { ports } = fakeWorld({})
    expect((await run(['check', '--bogus', '--help'], ports)).code).toBe(0)
  })
})

describe('bold headings', () => {
  const bold = '\u001b[1m'
  const terminal = { stdoutIsTerminal: true }

  it('are bold only at a terminal with NO_COLOR unset or empty', async () => {
    const at = async (opts: Parameters<typeof fakeWorld>[1]): Promise<string> =>
      (await run(['--help'], fakeWorld({}, opts).ports)).output
    expect(await at(terminal)).toContain(`${bold}Usage`)
    expect(await at({ ...terminal, env: { NO_COLOR: '' } })).toContain(`${bold}Usage`)
    expect(await at({ ...terminal, env: { NO_COLOR: '1' } })).toBe(MAIN)
    expect(await at({ stdoutIsTerminal: false })).toBe(MAIN)
    expect(await at({})).toBe(MAIN)
  })

  it('bold the headings of a command screen too, and nothing else', async () => {
    const res = await run(['check', '--help'], fakeWorld({}, terminal).ports)
    expect(res.output.replace(ANSI, '')).toBe(renderHelp('check', plain))
    expect(res.output).toContain(`${bold}Options`)
  })

  it('never reads the process: run.ts takes the terminal and NO_COLOR from the ports', () => {
    const source = readFileSync(join(here, '../src/run.ts'), 'utf8')
    expect(source).not.toMatch(/process\./)
  })
})

describe('--version', () => {
  const version = (
    JSON.parse(readFileSync(join(here, '../package.json'), 'utf8')) as { version: string }
  ).version

  it('prints the package version and exits 0, as -v and --version, anywhere on the line', async () => {
    const { ports } = fakeWorld({})
    for (const argv of [['--version'], ['-v'], ['weigh', 'a.pdf', '--version']]) {
      expect(await run(argv, ports), argv.join(' ')).toEqual({
        code: 0,
        output: `${version}\n`,
        errorOutput: '',
      })
    }
  })

  it('yields to --help when both are given', async () => {
    const res = await run(['--version', '--help'], fakeWorld({}).ports)
    expect(res.output).toBe(MAIN)
  })
})
