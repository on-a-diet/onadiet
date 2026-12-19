/**
 * The help screens, rendered from the spec (`spec.ts`): the grouped main screen and the one-command screen.
 * Pure: a command and a style in, text out. Nothing here names a verb, flag, alias, value or plan; it all
 * comes from the spec, so help cannot drift from the parser. See `packages/cli/README.md`.
 */
import {
  DOCS_URL,
  EXAMPLES,
  FLAGS,
  FLAG_GROUPS,
  PLANS_GENTLEST_FIRST,
  PLAN_HELP,
  TAGLINE,
  USAGE,
  VERBS,
  flagsFor,
  type FlagSpec,
  type FlagValue,
  type VerbCommand,
} from './spec'

export interface HelpStyle {
  /** Print section headings in bold (a terminal that wants colour). */
  readonly bold: boolean
}

/** The widest line any help screen prints. */
export const HELP_WIDTH = 80

const INDENT = '  '
const GAP = '  '

/** Help for one command, or the main screen when `command` is omitted. */
export function renderHelp(command: VerbCommand | undefined, style: HelpStyle): string {
  const lines = command === undefined ? mainScreen(style) : commandScreen(command, style)
  return `${lines.join('\n')}\n`
}

function mainScreen(style: HelpStyle): string[] {
  const heading = headingOf(style)
  const commands = VERBS.filter((verb) => verb.name !== 'slim').map((verb): Row => [
    join(verb.name, verb.args),
    verb.description,
  ])
  const planFlag = mustFind('--plan')
  const plans: Row[] = [
    [flagLabel(planFlag, false), planFlag.description],
    ...PLANS_GENTLEST_FIRST.map((plan): Row => [plan, PLAN_HELP[plan]]),
  ]
  const groups = FLAG_GROUPS.map((group) => ({
    title: group.title,
    rows: FLAGS.filter((flag) => flag.group === group.id).map((flag): Row => [
      flagLabel(flag, false),
      flag.description,
    ]),
  }))
  // Commands, plans and flags share one description column; usage and examples are wider, so they keep theirs.
  const width = widest([...commands, ...plans, ...groups.flatMap((group) => group.rows)])
  const general = FLAGS.filter((flag) => flag.group === 'general')
  const flagList = general.map((flag) => flagLabel(flag, false, true)).join(' · ')

  const lines = [TAGLINE, '', heading('Usage')]
  lines.push(...table(USAGE.map((u): Row => [u.synopsis, u.description])))
  lines.push('', heading('Commands'), ...table(commands, width))
  lines.push('', `${heading('Plans')}  (from least to most saving)`)
  lines.push(...table(plans, width))
  for (const group of groups) lines.push('', heading(group.title), ...table(group.rows, width))
  lines.push('', heading('Examples'))
  lines.push(...table(EXAMPLES.map((e): Row => [e.command, e.note ?? ''])))
  lines.push('', `${INDENT}${flagList} · diet <command> --help for one command`)
  lines.push(`${INDENT}Docs: ${DOCS_URL}`)
  return lines
}

function commandScreen(command: VerbCommand, style: HelpStyle): string[] {
  const heading = headingOf(style)
  const verb = VERBS.find((v) => v.name === command)
  if (verb === undefined) throw new Error(`no spec for the verb "${command}"`)
  const flags = flagsFor(command)
  const hasOptions = flags.some((flag) => flag.group !== 'general')
  const usage = join(
    `diet ${command}`,
    verb.args,
    verb.required ?? '',
    hasOptions ? '[options]' : '',
  )
  const lines = [`diet ${command} — ${verb.description}`, '', heading('Usage'), `${INDENT}${usage}`]
  lines.push('', heading('Options'))
  lines.push(...table(flags.map((flag): Row => [flagLabel(flag, true), flag.description])))
  lines.push('', heading('Example'), `${INDENT}${verb.example}`)
  return lines
}

function headingOf(style: HelpStyle): (title: string) => string {
  return (title) => (style.bold ? `\u001b[1m${title}\u001b[22m` : title)
}

function mustFind(name: string): FlagSpec {
  const flag = FLAGS.find((f) => f.names.includes(name))
  if (flag === undefined) throw new Error(`no spec for the flag "${name}"`)
  return flag
}

function join(...words: string[]): string {
  return words.filter((word) => word !== '').join(' ')
}

/**
 * A flag as help prints it: short names first (`-o, --output`), then the long name, then its value
 * (`<size>`). The main screen shows the first long name; a command's screen (`allNames`) shows every alias.
 * `bare` leaves the value off (the footer lists `-h, --help`).
 */
function flagLabel(flag: FlagSpec, allNames: boolean, bare = false): string {
  const short = flag.names.filter(isShort)
  const long = flag.names.filter((name) => !isShort(name))
  const shown = [...short, ...(allNames ? long : long.slice(0, 1))]
  return join(shown.join(', '), bare ? '' : valueName(flag.value))
}

function isShort(name: string): boolean {
  return !name.startsWith('--')
}

function valueName(value: FlagValue): string {
  switch (value.kind) {
    case 'none':
      return ''
    case 'size':
      return '<size>'
    case 'ms':
      return '<ms>'
    case 'count':
      return '<n>'
    case 'enum':
      return `<${value.name}>`
    case 'dir':
      return '<folder>'
    case 'file':
      return '<file>'
    case 'globs':
      return '<glob>'
  }
}

type Row = readonly [string, string]

function widest(rows: readonly Row[]): number {
  return Math.max(...rows.map((row) => row[0].length))
}

/**
 * Two aligned columns, indented; a row with an empty right side prints the left alone. A right side too long
 * for the line wraps onto continuation lines aligned under it.
 */
function table(rows: readonly Row[], width = widest(rows)): string[] {
  const room = HELP_WIDTH - INDENT.length - width - GAP.length
  return rows.flatMap(([left, right]) => {
    if (right === '') return [`${INDENT}${left}`]
    const [first = '', ...rest] = wrap(right, room)
    const gutter = `${INDENT}${' '.repeat(width)}${GAP}`
    return [
      `${INDENT}${left.padEnd(width)}${GAP}${first}`,
      ...rest.map((line) => `${gutter}${line}`),
    ]
  })
}

/** Break `text` at spaces into lines of at most `room` characters (a longer single word stays whole). */
function wrap(text: string, room: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > room) {
      lines.push(line)
      line = word
    } else {
      line = line === '' ? word : `${line} ${word}`
    }
  }
  return [...lines, line]
}
