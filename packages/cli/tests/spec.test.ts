import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DIET_PLANS } from '@onadiet/core'
import { parseArgs } from '../src/index'
import { FLAGS, SHELLS, VERBS, VERB_COMMANDS, flagsFor, type FlagValue } from '../src/spec'

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Every flag the parser compares an argument against: a quoted `'--name'` or `'-x'` literal in args.ts. This
 * reads the parser's own source, so a flag added to the parser without a spec entry is caught. Limit: it sees
 * flags written as plain string literals, which is how the parser spells them.
 */
function flagsInParserSource(): string[] {
  const source = readFileSync(join(here, '../src/args.ts'), 'utf8')
  const found = new Set<string>()
  for (const match of source.matchAll(/(['"`])(--?[a-zA-Z0-9][a-zA-Z0-9-]*)\1/g)) {
    found.add(match[2] as string)
  }
  return [...found].sort()
}

function sampleValue(value: FlagValue): string[] {
  switch (value.kind) {
    case 'none':
      return []
    case 'size':
      return ['1mb']
    case 'ms':
      return ['1000']
    case 'count':
      return ['2']
    case 'enum':
      return [value.values[0] as string]
    case 'dir':
      return ['out']
    case 'file':
      return ['out.pdf']
    case 'globs':
      return ['*.jpg']
  }
}

const specNames = FLAGS.flatMap((flag) => flag.names).sort()

describe('cli spec vs parser (drift gate)', () => {
  it('finds the parser flags in its source (control: the scan is not empty)', () => {
    const found = flagsInParserSource()
    expect(found.length).toBeGreaterThan(15)
    expect(found).toContain('--to-each')
    expect(found).toContain('--help')
  })

  it('every flag in the spec is accepted by the parser', () => {
    const rejected = specNames.filter((name) => {
      const flag = FLAGS.find((f) => f.names.includes(name))!
      const parsed = parseArgs(['a.pdf', name, ...sampleValue(flag.value)])
      return parsed.kind === 'usage-error' && /unknown option/.test(parsed.message)
    })
    expect(rejected, `in the spec but unknown to the parser: ${rejected.join(', ')}`).toEqual([])
  })

  it('every spec flag, given its value kind, parses with the file left as the path', () => {
    const wrong = specNames.flatMap((name) => {
      const flag = FLAGS.find((f) => f.names.includes(name))!
      const values = flag.value.kind === 'enum' ? flag.value.values : [undefined]
      return values.flatMap((value) => {
        const sample = value === undefined ? sampleValue(flag.value) : [value]
        const only = flag.verbs.length === 1 && flag.verbs[0] === 'completion'
        const parsed = only
          ? parseArgs(['completion', name, ...sample, 'zsh'])
          : parseArgs([name, ...sample, 'a.pdf'])
        const ok =
          name === '--help' || name === '-h'
            ? parsed.kind === 'help'
            : name === '--version' || name === '-v'
              ? parsed.kind === 'version'
              : only
                ? parsed.kind === 'completion'
                : parsed.kind === 'run' && parsed.file === 'a.pdf'
        return ok ? [] : [`${name} ${sample.join(' ')}`.trim()]
      })
    })
    expect(wrong, `the parser rejects or misreads: ${wrong.join('; ')}`).toEqual([])
  })

  it('every flag the parser accepts is in the spec', () => {
    const missing = flagsInParserSource().filter((name) => !specNames.includes(name))
    expect(missing, `in the parser but missing from the spec: ${missing.join(', ')}`).toEqual([])
  })

  it('a made-up flag is unknown to the parser (control for the first check)', () => {
    const parsed = parseArgs(['a.pdf', '--not-a-flag'])
    expect(parsed).toMatchObject({ kind: 'usage-error' })
  })
})

describe('cli spec shape', () => {
  it('lists every verb once, slim first, matching VERB_COMMANDS', () => {
    expect(VERBS.map((verb) => verb.name)).toEqual(['slim', ...VERB_COMMANDS])
  })

  it('has no duplicate flag names', () => {
    expect(new Set(specNames).size).toBe(specNames.length)
  })

  it('derives the --plan values from the engine', () => {
    const plan = FLAGS.find((flag) => flag.names.includes('--plan'))
    expect(plan?.value).toEqual({ kind: 'enum', name: 'plan', values: DIET_PLANS })
  })

  it('offers --max only to check, and the output flags to slim and plan', () => {
    expect(flagsFor('check').some((f) => f.names.includes('--max'))).toBe(true)
    expect(flagsFor('weigh').some((f) => f.names.includes('--max'))).toBe(false)
    for (const name of ['--out', '--output']) {
      expect(flagsFor('slim').some((f) => f.names.includes(name))).toBe(true)
      expect(flagsFor('plan').some((f) => f.names.includes(name))).toBe(true)
      expect(flagsFor('weigh').some((f) => f.names.includes(name))).toBe(false)
    }
  })

  it('offers --timeout only where it is honoured, not to weigh', () => {
    expect(flagsFor('weigh').some((f) => f.names.includes('--timeout'))).toBe(false)
    expect(flagsFor('slim').some((f) => f.names.includes('--timeout'))).toBe(true)
    expect(flagsFor('plan').some((f) => f.names.includes('--timeout'))).toBe(true)
  })

  it('keeps every word a completion script prints to plain lowercase letters, digits and hyphens', () => {
    const words = [
      ...FLAGS.flatMap((flag) => [
        ...flag.names,
        ...(flag.value.kind === 'enum' ? flag.value.values : []),
      ]),
      ...VERBS.map((verb) => verb.name),
      ...SHELLS,
    ]
    for (const word of words) expect(word).toMatch(/^-{0,2}[a-z][a-z0-9-]*$/)
  })

  it('keeps descriptions to one short plain line', () => {
    // A flag line is 2 + 28 (the widest label) + 2 + the description, and must fit 80 columns.
    for (const flag of FLAGS) expect(flag.description.length).toBeLessThanOrEqual(46)
    for (const item of [...FLAGS, ...VERBS]) {
      expect(item.description.length).toBeLessThanOrEqual(70)
      expect(item.description).not.toMatch(/[\n']/)
    }
  })
})
