import type { CliPorts } from '../src/ports'

/** An in-memory filesystem plus a scripted person: what the output-name tests drive `run` against. */
export interface World {
  /** Every file by `/`-separated path, the input files first, then whatever the run writes. */
  readonly files: Map<string, Uint8Array>
  /** Every question asked, exactly as printed. */
  readonly asked: string[]
  /** Paths the run wrote, in order. */
  readonly writes: string[]
  /** How many files existed when each question was asked (proves "asked before any write"). */
  readonly writesAtAsk: number[]
}

export interface WorldOptions {
  readonly interactive?: boolean
  /** Standard output is a terminal (default: no, as when piped). */
  readonly stdoutIsTerminal?: boolean
  /** The environment the run sees (default: empty). */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Milliseconds a person takes to answer each question (default: none). */
  readonly answerDelayMs?: number
  /** The lines the person types, in order; `null` = end of input / Ctrl-C. Running dry reads as end of input. */
  readonly answers?: ReadonlyArray<string | null>
  readonly mtimeMs?: number
}

export function fakeWorld(
  initial: Record<string, Uint8Array>,
  opts: WorldOptions = {},
): { ports: CliPorts; world: World } {
  const files = new Map(Object.entries(initial))
  const asked: string[] = []
  const writes: string[] = []
  const writesAtAsk: number[] = []
  const answers = [...(opts.answers ?? [])]
  let stageSeq = 0
  const norm = (p: string): string => p.replace(/\/+$/, '')
  const hasDir = (p: string): boolean => [...files.keys()].some((k) => k.startsWith(`${norm(p)}/`))
  const ports: CliPorts = {
    interactive: opts.interactive ?? false,
    stdoutIsTerminal: opts.stdoutIsTerminal ?? false,
    env: opts.env ?? {},
    ask: async (question) => {
      asked.push(question)
      if (opts.answerDelayMs !== undefined) {
        await new Promise((done) => setTimeout(done, opts.answerDelayMs))
      }
      writesAtAsk.push(writes.length)
      return answers.length > 0 ? (answers.shift() ?? null) : null
    },
    stat: async (path) => {
      const file = files.get(norm(path))
      if (file !== undefined) {
        return { isDirectory: false, size: file.length, mtimeMs: opts.mtimeMs ?? Date.now() }
      }
      return hasDir(path)
        ? { isDirectory: true, size: 0, mtimeMs: opts.mtimeMs ?? Date.now() }
        : null
    },
    readFile: async (path) => {
      const found = files.get(norm(path))
      if (found === undefined) throw new Error(`ENOENT: ${path}`)
      return found
    },
    writeFileAtomic: async (path, bytes) => {
      files.set(norm(path), bytes)
      writes.push(path)
    },
    sameFile: async (a, b) => norm(a) === norm(b),
    isDirectory: async (path) => hasDir(path),
    size: async (path) => {
      const found = files.get(norm(path))
      if (found === undefined) throw new Error(`ENOENT: ${path}`)
      return found.length
    },
    isSymlink: async () => false,
    realPath: async (path) => norm(path),
    readDir: async (path) => {
      const prefix = `${norm(path)}/`
      const dirs = new Set<string>()
      const names = new Set<string>()
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash === -1) names.add(rest)
        else dirs.add(rest.slice(0, slash))
      }
      return [
        ...[...dirs].map((name) => ({
          name,
          isDirectory: true,
          isSymbolicLink: false,
          isFile: false,
        })),
        ...[...names].map((name) => ({
          name,
          isDirectory: false,
          isSymbolicLink: false,
          isFile: true,
        })),
      ]
    },
    mkdirp: async () => {},
    stageTemp: async (dir, bytes) => {
      stageSeq += 1
      const temp = `${norm(dir)}/.stage-${stageSeq}`
      files.set(temp, bytes)
      return temp
    },
    commitStaged: async (temp, dest) => {
      const bytes = files.get(temp)
      if (bytes === undefined) throw new Error('no staged temp')
      files.delete(temp)
      files.set(dest, bytes)
      writes.push(dest)
    },
    removeTemp: async (temp) => {
      files.delete(temp)
    },
  }
  return { ports, world: { files, asked, writes, writesAtAsk } }
}
