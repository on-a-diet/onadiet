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
  diet <file> [options]    slim one file
  diet <folder> [options]  slim every file in a folder
  diet <command> <path>    weigh, plan or check without writing

Commands
  weigh <path>         what a file or folder weighs
  plan <path>          what a slim would do (writes nothing)
  check <path>         pass or fail a size budget, for CI
  checkup              which encoders are available
  completion <shell>   print tab completion for zsh or bash

Plans  (--plan, from least to most saving)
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
  -o, --output <file>  write to this file (one file only)
  --out <folder>       write into this folder
  --format <format>    images: keep, auto, jpeg, png, webp, avif
  --json               print a machine-readable receipt

Folders
  --include <glob>     only files matching these globs
  --exclude <glob>     skip files matching these globs
  --copy-unknown       copy files diet cannot slim (the default)
  --no-copy-unknown    leave out files diet cannot slim
  --concurrency <n>    files to slim at once, or auto

Safety and speed
  --force              allow a signed PDF and drop the quality floors
  --max-input <size>   skip files larger than this
  --timeout <ms>       stop a slim that takes longer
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
  return options.split('\n').flatMap((line) => {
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
