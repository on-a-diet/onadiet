/**
 * The question before replacing an output, at a REAL terminal: the built CLI runs on a pseudo-terminal
 * (python3's `pty` module, a standard-library module on macOS and Ubuntu), keystrokes go in, and the
 * test reads what the terminal showed, the exit code and the files left behind. The unit tests drive every
 * branch with fake ports; this proves the real readline wiring (question on standard error, Enter, Ctrl-C).
 *
 * Without python3 the test skips locally and fails on CI, like the completion tests' shells.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findShell } from '../shells'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = join(here, '../..')
const ON_CI = process.env.CI !== undefined && process.env.CI !== ''
const PYTHON = findShell(
  'python3',
  ['/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'],
  ON_CI,
)

const work = mkdtempSync(join(tmpdir(), 'diet-pty-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const SVG =
  '<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
  '<metadata>m</metadata><rect x="10.0000" y="10.0000" width="80" height="80"/></svg>'
const OLD = 'an earlier output'
const QUESTION = 'Replace it, rename the new file, or cancel? [r/n/C]'

beforeAll(() => {
  // The bin runs the built bundle; build it when this suite runs before any build (as on CI).
  if (PYTHON !== undefined && !existsSync(join(pkg, 'dist/index.js'))) {
    execFileSync('pnpm', ['exec', 'tsup'], { cwd: pkg, stdio: 'ignore' })
  }
}, 120_000)

interface Step {
  readonly expect: string
  readonly send: string
}

/** The environment the CLI sees: this process's, with `CI` removed (a build server never gets the question)
 * unless the case sets it. */
function terminalEnv(ci: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.CI
  if (ci !== undefined) env.CI = ci
  return env
}

interface TerminalRun {
  dir: string
  output: string
  status: number
  timedOut: boolean
}

/**
 * A fresh folder holding `logo.svg`, an existing `logo-balanced-diet.svg`, and a folder `pics/` (one SVG) whose
 * default output `pics-balanced-diet/` already holds a file; runs `diet <target>` on a pty, with `CI` unset
 * unless `ci` is given.
 */
function dietOnTerminal(steps: readonly Step[], target = 'logo.svg', ci?: string): TerminalRun {
  const dir = mkdtempSync(join(work, 'case-'))
  writeFileSync(join(dir, 'logo.svg'), SVG)
  writeFileSync(join(dir, 'logo-balanced-diet.svg'), OLD)
  mkdirSync(join(dir, 'pics'))
  writeFileSync(join(dir, 'pics', 'a.svg'), SVG)
  mkdirSync(join(dir, 'pics-balanced-diet'))
  writeFileSync(join(dir, 'pics-balanced-diet', 'a.svg'), OLD)
  const result = spawnSync(
    PYTHON!,
    [
      '-I',
      join(here, 'pty-driver.py'),
      dir,
      JSON.stringify(steps),
      process.execPath,
      join(pkg, 'bin/diet.js'),
      target,
    ],
    { encoding: 'utf8', timeout: 90_000, env: terminalEnv(ci) },
  )
  expect(result.stderr).toBe('')
  const parsed = JSON.parse(result.stdout) as { output: string; status: number; timedOut: boolean }
  return { dir, ...parsed }
}

const read = (dir: string, name: string): string => readFileSync(join(dir, name), 'utf8')

describe.skipIf(PYTHON === undefined)('the question at a real terminal', () => {
  it('prints the question, and r replaces the existing file', () => {
    const run = dietOnTerminal([{ expect: QUESTION, send: 'r\r' }])
    expect(run.timedOut).toBe(false)
    expect(run.output).toMatch(
      /logo-balanced-diet\.svg already exists \(\d+ B, today \d\d:\d\d\)\./,
    )
    expect(run.output).toContain(QUESTION)
    expect(run.status).toBe(0)
    expect(read(run.dir, 'logo-balanced-diet.svg')).not.toBe(OLD)
  })

  it('n then Enter writes the suggested -2 name and keeps the old file', () => {
    const run = dietOnTerminal([
      { expect: QUESTION, send: 'n\r' },
      { expect: 'New name [logo-balanced-diet-2.svg]: ', send: '\r' },
    ])
    expect(run.timedOut).toBe(false)
    expect(run.status).toBe(0)
    expect(run.output).toContain('→ logo-balanced-diet-2.svg')
    expect(read(run.dir, 'logo-balanced-diet.svg')).toBe(OLD)
    expect(read(run.dir, 'logo-balanced-diet-2.svg')).not.toBe(OLD)
  })

  it('c cancels: exit 4, nothing written', () => {
    const run = dietOnTerminal([{ expect: QUESTION, send: 'c\r' }])
    expect(run.timedOut).toBe(false)
    expect(run.status).toBe(4)
    expect(run.output).toContain('cancelled; nothing written (logo-balanced-diet.svg was kept)')
    expect(read(run.dir, 'logo-balanced-diet.svg')).toBe(OLD)
    expect(existsSync(join(run.dir, 'logo-balanced-diet-2.svg'))).toBe(false)
  })

  it('Ctrl-C cancels the same way', () => {
    const run = dietOnTerminal([{ expect: QUESTION, send: '\x03' }])
    expect(run.timedOut).toBe(false)
    expect(run.status).toBe(4)
    expect(read(run.dir, 'logo-balanced-diet.svg')).toBe(OLD)
  })

  it('asks about an existing output folder, once: r writes into it', () => {
    const run = dietOnTerminal(
      [{ expect: 'rename the new folder, or cancel? [r/n/C]', send: 'r\r' }],
      'pics',
    )
    expect(run.timedOut).toBe(false)
    expect(run.output).toMatch(/pics-balanced-diet\/ already exists \(1 file\)\./)
    expect(run.status).toBe(0)
    expect(read(run.dir, 'pics-balanced-diet/a.svg')).not.toBe(OLD)
  })

  it('does not ask when CI is set, even at a terminal: it stops (exit 4) and does not wait', () => {
    const run = dietOnTerminal([], 'logo.svg', 'true')
    expect(run.timedOut).toBe(false)
    expect(run.status).toBe(4)
    expect(run.output).not.toContain('[r/n/C]')
    expect(run.output).toContain('already exists. Run diet at a terminal to choose')
    expect(read(run.dir, 'logo-balanced-diet.svg')).toBe(OLD)
  })
})
