import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { completionScript } from '../src/completion'
import { parseArgs } from '../src/index'
import { run } from '../src/run'
import { FLAGS, SHELLS, VERBS, flagsFor } from '../src/spec'
import type { CliPorts } from '../src/ports'
import { findShell } from './shells'

const noPorts = {} as CliPorts

const ON_CI = process.env.CI !== undefined && process.env.CI !== ''
const BASH = findShell('bash', ['/bin/bash', '/usr/bin/bash', '/opt/homebrew/bin/bash'], ON_CI)
const ZSH = findShell('zsh', ['/bin/zsh', '/usr/bin/zsh'], ON_CI)

const dir = mkdtempSync(join(tmpdir(), 'diet-completion-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('diet completion (parse and run)', () => {
  it('parses a shell, and rejects a missing, unknown or surplus one with the valid shells named', () => {
    expect(parseArgs(['completion', 'zsh'])).toEqual({ kind: 'completion', shell: 'zsh' })
    expect(parseArgs(['completion', 'bash'])).toEqual({ kind: 'completion', shell: 'bash' })
    for (const argv of [['completion'], ['completion', 'fish']]) {
      const parsed = parseArgs(argv)
      expect(parsed).toMatchObject({ kind: 'usage-error' })
      if (parsed.kind === 'usage-error') expect(parsed.message).toContain('zsh or bash')
    }
    expect(parseArgs(['completion', 'zsh', 'extra']).kind).toBe('usage-error')
  })

  it('a path spelled ./completion still slims', () => {
    expect(parseArgs(['./completion'])).toMatchObject({ kind: 'run', command: 'slim' })
  })

  it('prints the script with exit 0, and exits 3 for a usage error', async () => {
    const ok = await run(['completion', 'bash'], noPorts)
    expect(ok.code).toBe(0)
    expect(ok.output).toBe(completionScript('bash'))
    const bad = await run(['completion'], noPorts)
    expect(bad.code).toBe(3)
    expect(bad.errorOutput).toContain('zsh or bash')
    expect(bad.output).toBe('')
  })
})

/** Run a zsh snippet in `zsh -f` with a throwaway HOME, so no dotfile of the user is read. */
function zshRun(snippet: string): { stdout: string; stderr: string; status: number | null } {
  const home = mkdtempSync(join(dir, 'zhome-'))
  const file = join(dir, '_diet')
  writeFileSync(file, completionScript('zsh'))
  const result = spawnSync(ZSH!, ['-f', '-c', snippet.replace('$SCRIPT', `'${file}'`)], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: home, ZDOTDIR: home },
  })
  return { stdout: result.stdout, stderr: result.stderr, status: result.status }
}

describe.skipIf(ZSH === undefined)('zsh script, loaded', () => {
  it('without compinit it says how to enable completion instead of failing on compdef', () => {
    const result = zshRun('source $SCRIPT')
    expect(result.stderr).toContain('autoload -Uz compinit && compinit')
    expect(result.stderr).not.toContain('command not found')
    expect(result.status).toBe(1)
  })

  it('with compinit it registers _diet for diet and onadiet (control)', () => {
    const result = zshRun(
      'autoload -Uz compinit && compinit -u -D && source $SCRIPT && print -r -- "$_comps[diet] $_comps[onadiet]"',
    )
    expect(result.stderr).toBe('')
    expect(result.stdout.trim()).toBe('_diet _diet')
  })
})

describe('generated scripts', () => {
  it('are deterministic', () => {
    for (const shell of SHELLS) expect(completionScript(shell)).toBe(completionScript(shell))
  })

  it('zsh has the compdef header, an _arguments spec per flag name, and quotes the descriptions', () => {
    const script = completionScript('zsh')
    expect(script.startsWith('#compdef diet onadiet\n')).toBe(true)
    expect(script).toContain('_arguments')
    for (const flag of FLAGS) {
      for (const name of flag.names) expect(script).toContain(`'${name}[${flag.description}]`)
    }
  })

  it('zsh lists help among the commands and completes the commands after it', () => {
    const script = completionScript('zsh')
    expect(script).toContain("'help:show help, or help for one command'")
    expect(script).toContain("'2:command:(weigh plan check checkup completion help)'")
  })

  it('zsh completes a file for -o and --output', () => {
    const script = completionScript('zsh')
    expect(script).toMatch(/'--output\[[^\]]*\]:file:_files'/)
    expect(script).toMatch(/'-o\[[^\]]*\]:file:_files'/)
    expect(script).not.toContain('if-exists')
  })

  it.skipIf(ZSH === undefined)('zsh script parses (zsh -n)', () => {
    const file = join(dir, '_diet')
    writeFileSync(file, completionScript('zsh'))
    const result = spawnSync(ZSH!, ['-f', '-n', file], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  it.skipIf(BASH === undefined)('bash script parses (bash -n)', () => {
    const file = join(dir, 'diet.bash')
    writeFileSync(file, completionScript('bash'))
    const result = spawnSync(BASH!, ['--norc', '-n', file], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})

/** Run the generated bash completion for `words` (cursor on the last) in a clean shell; returns the replies. */
function bashComplete(words: readonly string[], cwd: string = dir): string[] {
  const file = join(dir, 'diet.bash')
  writeFileSync(file, completionScript('bash'))
  const array = words.map((w) => `'${w}'`).join(' ')
  const driver = `source '${file}'; COMP_WORDS=(${array}); COMP_CWORD=${words.length - 1}; _diet; printf '%s\\n' "\${COMPREPLY[@]}"`
  const result = spawnSync(BASH!, ['--norc', '-c', driver], { encoding: 'utf8', cwd })
  expect(result.stderr).toBe('')
  return result.stdout.split('\n').filter((line) => line !== '')
}

describe.skipIf(BASH === undefined)('bash completion, driven', () => {
  it('completes verbs as the first word', () => {
    expect(bashComplete(['diet', 'w'])).toEqual(['weigh'])
    expect(bashComplete(['diet', 'c'])).toEqual(['check', 'checkup', 'completion'])
  })

  it('completes --plan and --format values', () => {
    expect(bashComplete(['diet', '--plan', 'k'])).toEqual(['keto'])
    expect(bashComplete(['diet', '--format', 'w'])).toEqual(['webp'])
    expect(bashComplete(['diet', 'plan', 'a.pdf', '--plan', 'c'])).toEqual(['cleanse', 'crash'])
  })

  it('offers exactly the spec flags of each verb', () => {
    for (const verb of VERBS) {
      const words = verb.name === 'slim' ? ['diet', '-'] : ['diet', verb.name, '-']
      const expected = flagsFor(verb.name).flatMap((f) => f.names)
      expect(bashComplete(words).sort(), verb.name).toEqual([...expected].sort())
    }
  })

  it('completes flags, narrowed to the verb', () => {
    expect(bashComplete(['diet', '--to-e'])).toEqual(['--to-each'])
    expect(bashComplete(['diet', 'check', '--max'])).toEqual(['--max', '--max-total'])
    expect(bashComplete(['diet', 'weigh', '--out'])).toEqual([])
    expect(bashComplete(['diet', 'check', '--ou'])).toEqual([])
  })

  it('completes files (not only directories) for -o', () => {
    const work = join(dir, 'outputs')
    mkdirSync(join(work, 'photos'), { recursive: true })
    writeFileSync(join(work, 'report.pdf'), '')
    expect(bashComplete(['diet', 'a.pdf', '-o', 'r'], work)).toEqual(['report.pdf'])
    expect(bashComplete(['diet', 'a.pdf', '--output', 'p'], work)).toEqual(['photos'])
    expect(bashComplete(['diet', 'a.pdf', '--out', 'r'], work)).toEqual([])
  })

  it('leaves sizes free', () => {
    mkdirSync(join(dir, 'sub'), { recursive: true })
    writeFileSync(join(dir, 'sub', 'big.pdf'), '')
    expect(bashComplete(['diet', '--to', 'b'], join(dir, 'sub'))).toEqual([])
  })

  it('completes paths for positionals and directories for --out', () => {
    const work = join(dir, 'paths')
    mkdirSync(join(work, 'photos'), { recursive: true })
    writeFileSync(join(work, 'report.pdf'), '')
    writeFileSync(join(work, 'p.pdf'), '')
    expect(bashComplete(['diet', 'weigh', 'r'], work)).toEqual(['report.pdf'])
    expect(bashComplete(['diet', 'r'], work)).toEqual(['report.pdf'])
    expect(bashComplete(['diet', '--out', 'p'], work)).toEqual(['photos'])
  })

  it('does not glob-expand file names that contain pattern characters', () => {
    const work = join(dir, 'globs')
    for (const sub of ['[ab]dir', 'adir']) mkdirSync(join(work, sub), { recursive: true })
    for (const file of ['[ab].png', 'a.png', 'star*.png', 'starX.png']) {
      writeFileSync(join(work, file), '')
    }
    expect(bashComplete(['diet', '['], work).sort()).toEqual(['[ab].png', '[ab]dir'])
    expect(bashComplete(['diet', '--out', '['], work)).toEqual(['[ab]dir'])
    expect(bashComplete(['diet', 'weigh', 'star'], work).sort()).toEqual(['star*.png', 'starX.png'])
  })

  it('offers help as a first word, and the commands after it', () => {
    expect(bashComplete(['diet', 'h'])).toEqual(['help'])
    expect(bashComplete(['diet', 'help', 'c'])).toEqual(['check', 'checkup', 'completion'])
    expect(bashComplete(['diet', 'help', 'check', ''])).toEqual([])
  })

  it('completes the shell after diet completion, and nothing after checkup', () => {
    expect(bashComplete(['diet', 'completion', ''])).toEqual(['zsh', 'bash'])
    expect(bashComplete(['diet', 'checkup', ''])).toEqual([])
  })
})
