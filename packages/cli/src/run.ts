/**
 * `run(argv, ports)` — parse, dispatch to the engine, write output, pick an exit code. All filesystem
 * contact goes through injected {@link CliPorts}, so this is fully testable with in-memory fakes; the bin
 * supplies {@link nodePorts}. The exit codes are the ones listed in docs/guide/cli.md.
 */
import { availableParallelism } from 'node:os'
import { dirname, extname, join } from 'node:path'
import {
  OnadietError,
  checkFolder,
  includeExclude,
  weighFolder,
  type DietPlan,
  type FolderManifest,
  type OnadietErrorCode,
  type SlimRequest,
} from '@onadiet/core'
import { completionScript } from './completion'
import { checkEngines, loadEngine, type Engine, type PackageLoader } from './engine'
import { renderHelp } from './help'
import { parseArgs, type Options, type RunCommand } from './args'
import { createDeadline, type Deadline } from './deadline'
import { fileOutputProblem, folderOutputProblem } from './guards'
import { defaultFilePath, defaultFolderPath, inFolderPath } from './names'
import {
  OUTPUT_EXISTS,
  findClashes,
  namedFileOutcome,
  outcomeFor,
  resolveOutput,
  type Destination,
  type OutputRequest,
  type OutputTarget,
} from './output'
import { runsOnCi, type CliPorts } from './ports'
import { PLANS_GENTLEST_FIRST, type Verb } from './spec'
import { VERSION } from './version'
import { runFolder, listFiles, type DecideFile, type FolderOptions } from './folder'
import {
  formatCheck,
  formatCheckup,
  formatFolder,
  formatFolderBudget,
  formatFolderCheck,
  formatFolderWeigh,
  formatSlim,
  formatWeigh,
} from './format'

/**
 * What a run produced. `output` is for standard output (the receipt, a report, help, a completion script) and
 * `errorOutput` for standard error (why nothing was done). With `--json` an error is the JSON object on
 * `output`, since that is the machine-readable result, and `errorOutput` stays empty.
 */
export interface RunResult {
  readonly code: number
  readonly output: string
  readonly errorOutput: string
}

export async function run(
  argv: readonly string[],
  ports: CliPorts,
  /** How `diet checkup` loads each engine package; the default imports the real one. */
  loadPackage?: PackageLoader,
): Promise<RunResult> {
  const parsed = parseArgs(argv)
  try {
    switch (parsed.kind) {
      case 'help':
        return done(0, renderHelp(parsed.command, { bold: wantsBold(ports) }))
      case 'version':
        return done(0, `${VERSION}\n`)
      case 'completion':
        return done(0, completionScript(parsed.shell))
      case 'usage-error':
        return usageFail(parsed.message, parsed.json, parsed.command)
      case 'checkup': {
        const engines = await checkEngines(loadPackage)
        const ok = engines.every((engine) => engine.ready)
        const report = {
          ...Object.fromEntries(engines.map((engine) => [engine.label, engine.status])),
          'ghostscript (optional, aggressive plans)': 'not used yet',
        }
        return done(ok ? 0 : 2, formatCheckup(report, ok, parsed.json))
      }
      case 'run':
        return await runCommand(parsed.command, parsed.file, parsed.options, ports)
    }
  } catch (error) {
    // run() must always resolve to a RunResult, never reject (the bin awaits it at top level).
    return fail(2, messageOf(error), argv.includes('--json'))
  }
}

/** Headings are bold only on a terminal that has not asked for plain text (`NO_COLOR` set and not empty). */
function wantsBold(ports: CliPorts): boolean {
  return ports.stdoutIsTerminal && (ports.env.NO_COLOR ?? '') === ''
}

async function runCommand(
  command: RunCommand,
  file: string,
  options: Options,
  livePorts: CliPorts,
): Promise<RunResult> {
  // One deadline for the whole run (`--timeout`), shared across every file/pass so it is a real clock, not a
  // per-file reset. It measures work: the clock is paused while a question waits for a person.
  const deadline = createDeadline(options.timeoutMs)
  const signal = deadline.signal
  const ports = pausingWhileAsking(livePorts, deadline)

  // Folder mode: a directory input fans the per-file adapters out over a mirrored output tree (v0.3).
  if (await ports.isDirectory(file)) {
    return runFolderMode(command, file, options, ports, signal)
  }

  // `--to-each` / `--to-total` are folder-only; on a single file they're a usage error (use `--to`) rather
  // than silently-ignored flags.
  if (options.toEach !== undefined || options.toTotal !== undefined) {
    const flag = options.toEach !== undefined ? '--to-each' : '--to-total'
    return usageFail(`${flag} is for folders — use --to on a single file`, options.json, command)
  }

  if (command === 'check') {
    // `check` is a pure byte-size gate, so it works on ANY file (no recognized type required) and is measured
    // by STAT — it never reads the file body, so it's memory-safe on any size and `--max-input` is moot here
    // (folder `check` is stat-only too). --max-total also works as a single file's budget; when BOTH are given
    // the file must satisfy each, i.e. the binding (smaller) budget, so it can't disagree with the folder path.
    const budget = Math.min(options.maxBytes ?? Infinity, options.maxTotal ?? Infinity)
    if (!Number.isFinite(budget)) {
      return usageFail('check needs a budget: --max <size>', options.json, 'check')
    }
    let sized: number
    try {
      sized = await ports.size(file)
    } catch {
      return fail(2, `cannot read "${file}"`, options.json)
    }
    const pass = sized <= budget
    return done(
      pass ? 0 : 1,
      formatCheck(
        file,
        sized,
        {
          ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
          ...(options.maxTotal !== undefined ? { maxTotal: options.maxTotal } : {}),
        },
        options.json,
      ),
    )
  }

  // Fail-fast memory guard for the commands that READ + DECODE the file (weigh/slim/plan): reject an oversized
  // file by STAT, before it's ever read into memory. (`check` above is stat-only and already returned.)
  if (options.maxInputBytes !== undefined) {
    let sized: number
    try {
      sized = await ports.size(file)
    } catch {
      return fail(2, `cannot read "${file}"`, options.json)
    }
    if (sized > options.maxInputBytes) {
      return fail(
        2,
        `"${file}" is ${sized} bytes — over the --max-input limit (${options.maxInputBytes})`,
        options.json,
      )
    }
  }

  let bytes: Uint8Array
  try {
    bytes = await ports.readFile(file)
  } catch {
    return fail(2, `cannot read "${file}"`, options.json)
  }

  const engine = await loadEngine()
  const adapter = engine.selectAdapter(bytes)
  if (adapter === null) {
    return fail(
      2,
      `"${file}" isn't a supported file (PDF, image: JPEG/PNG/WebP/AVIF, or SVG)`,
      options.json,
    )
  }

  if (command === 'weigh') {
    try {
      return done(0, formatWeigh(file, await adapter.weigh(bytes), options.json))
    } catch (error) {
      return fail(exitFor(error), messageOf(error), options.json)
    }
  }

  // slim or plan (plan = dry-run: same computation, no write). Shares `requestFor` with folder mode so the
  // --force ("chase the number": proceed on a signed PDF AND drop the quality floor) + --format wiring has a
  // single source of truth. Adapters ignore what doesn't apply.
  const request = requestFor(options.plan, options, options.targetBytes, signal)
  const result = await adapter.slim(bytes, request)
  const dryRun = command === 'plan'

  if (!result.outcome.ok) {
    // A refusal is an error message (standard error); with --json it is the object on standard output.
    const refusal = formatSlim(file, result, null, { json: options.json, dryRun })
    const code = exitForCode(result.outcome.reason)
    return options.json ? done(code, refusal) : errorText(code, refusal)
  }
  if (result.output === null) {
    // A kept-original success has nothing to write (and so nothing to name or ask about).
    return done(0, formatSlim(file, result, null, { json: options.json, dryRun }))
  }

  // The output extension follows the ACTUAL output bytes — a format-switch (png → webp) changes it.
  const ext = outputExtension(engine, file, result.output)
  const named = options.output !== undefined // `-o`: the user typed this exact file, so it is replaced
  const planned =
    options.output ??
    (options.out !== undefined
      ? inFolderPath(file, options.out, ext)
      : defaultFilePath(file, options.plan, ext))
  // Never write over the original, or into a folder that holds it. Dry runs refuse the same way.
  const problem = await fileOutputProblem(ports, file, planned)
  if (problem !== null) return refused(problem, options.json)
  const outputRequest: OutputRequest = {
    ports,
    input: file,
    path: planned,
    target: { kind: 'file' },
    canAsk: canAsk(ports, options),
  }
  if (dryRun) {
    // plan never writes or asks: it shows the name a real run would use, and what it would do if it exists.
    const outcome = named ? await namedFileOutcome(ports, planned) : await outcomeFor(outputRequest)
    const destination: Destination = { path: planned, outcome }
    return done(0, formatSlim(file, result, null, { json: options.json, dryRun, destination }))
  }
  let outPath = planned
  if (!named) {
    const settled = await settle(outputRequest, `${planned} was kept`, options.json)
    if (settled.kind === 'refused') return settled.result
    outPath = settled.path
    if (outPath !== planned) {
      const renamedProblem = await fileOutputProblem(ports, file, outPath)
      if (renamedProblem !== null) return refused(renamedProblem, options.json)
    }
  }
  try {
    // `--out` may name a folder that does not exist yet: create it, as a folder run does.
    if (options.out !== undefined) await ports.mkdirp(dirname(outPath))
    await ports.writeFileAtomic(outPath, result.output)
  } catch {
    return fail(2, `cannot write "${outPath}"`, options.json)
  }
  return done(0, formatSlim(file, result, outPath, { json: options.json, dryRun: false }))
}

/** A refusal to write (exit 4: an unsafe or unanswered output). */
function refused(message: string, json: boolean): RunResult {
  return fail(4, message, json)
}

/** Resolve an existing output; a stop or a cancel becomes the finished result (exit 4, nothing written). */
async function settle(
  req: OutputRequest,
  kept: string,
  json: boolean,
): Promise<
  | { readonly kind: 'write'; readonly path: string; readonly replaceExisting: boolean }
  | { readonly kind: 'refused'; readonly result: RunResult }
> {
  const resolution = await resolveOutput(req)
  switch (resolution.kind) {
    case 'write':
      return resolution
    case 'cancel':
      return { kind: 'refused', result: refused(`cancelled; nothing written (${kept})`, json) }
    case 'stop':
      return {
        kind: 'refused',
        result: fail(4, resolution.message, json, {
          reason: OUTPUT_EXISTS,
          output: resolution.path,
        }),
      }
  }
}

/** The ports with `ask` pausing the deadline, so the time a person takes to answer is not work. */
function pausingWhileAsking(ports: CliPorts, deadline: Deadline): CliPorts {
  return {
    ...ports,
    ask: async (question) => {
      deadline.pause()
      try {
        return await ports.ask(question)
      } finally {
        deadline.resume()
      }
    },
  }
}

/** A person can answer a question: an interactive terminal, no `--json`, and no `CI` in the environment. */
function canAsk(ports: CliPorts, options: Options): boolean {
  return ports.interactive && !options.json && !runsOnCi(ports.env)
}

/**
 * Folder mode (v0.3) — dispatch a directory input: `weigh`/`check` are read-only budgets; `slim`/`plan`
 * (plan = dry-run) mirror the tree into an output dir. Each file goes through the SAME per-file adapters;
 * unknown files copy through, refused (e.g. signed PDF) files copy untouched. `--to-each` sets a per-file cap.
 */
async function runFolderMode(
  command: RunCommand,
  dir: string,
  options: Options,
  ports: CliPorts,
  signal?: AbortSignal,
): Promise<RunResult> {
  if (command === 'weigh') return runFolderWeigh(dir, options, ports)
  if (command === 'check') return runFolderCheck(dir, options, ports)

  // A bare `--to` byte target on a folder is ambiguous (per-file vs whole-tree), so it's a usage error that
  // points at the two folder targets — never silently dropped. `--to-each` = per-file cap; `--to-total` = the
  // whole-tree budget (both below).
  if (options.targetBytes !== undefined) {
    return usageFail(
      'a folder needs --to-each (per file) or --to-total (whole tree), not --to',
      options.json,
      command,
    )
  }

  // `-o` names one file, so on a folder it is a usage error that points at `--out`.
  if (options.output !== undefined) {
    return usageFail(
      '-o names one output file — a folder needs --out <folder>',
      options.json,
      command,
    )
  }

  const engine = await loadEngine()
  const dryRun = command === 'plan'
  // Where the output goes (and what to do if something is there) is settled by `settleFolder`: at once for a
  // per-file run, but only after the plan sweep for `--to-total`, whose folder is named after the chosen plan.
  const settleFor = (plan: DietPlan): Promise<FolderSettled> =>
    settleFolder(dir, plan, options, ports, dryRun)

  // Shared runFolder config for this run (the plan/target vary; the walk + write config doesn't).
  const baseFolderOpts = {
    inputDir: dir,
    copyUnknown: options.copyUnknown,
    concurrency: options.concurrency ?? defaultConcurrency(),
    ...(options.include !== undefined ? { include: options.include } : {}),
    ...(options.exclude !== undefined ? { exclude: options.exclude } : {}),
    ...(options.maxInputBytes !== undefined ? { maxInputBytes: options.maxInputBytes } : {}),
    ...(signal !== undefined ? { signal } : {}),
  }

  // --to-total: the whole-folder budget (uniform quality) — sweep plans for the gentlest that fits.
  if (options.toTotal !== undefined) {
    // A named folder that can never be used fails before the sweeps; the final path is checked again after.
    if (options.out !== undefined) {
      const problem = await folderOutputProblem(ports, dir, options.out)
      if (problem !== null) return refused(problem, options.json)
    }
    return runFolderBudget(
      engine,
      dir,
      options.toTotal,
      options,
      ports,
      baseFolderOpts,
      dryRun,
      settleFor,
      signal,
    )
  }

  const settled = await settleFor(options.plan)
  if (settled.kind === 'refused') return settled.result
  const { outputDir, destination, keepExisting } = settled

  // Per-file run: `--to-each` sets each file's byte target (reusing the adapter's dual-constraint search);
  // without it, files slim by `--plan` alone.
  const decide = makeDecide(engine, requestFor(options.plan, options, options.toEach, signal, true))
  let manifest
  try {
    manifest = await runFolder(
      ports,
      {
        ...baseFolderOpts,
        outputDir,
        dryRun,
        ...(keepExisting !== undefined ? { keepExisting } : {}),
      },
      decide,
    )
  } catch (error) {
    return fail(2, `folder run failed: ${messageOf(error)}`, options.json)
  }
  // An aborted (timed-out/cancelled) run left an arbitrary suffix of files unprocessed — the manifest is
  // honest about it (skipped 'aborted' entries), but exit non-zero so a CI/script doesn't read it as success.
  // A file that could not be read, staged or written fails the run the same way; the report still lists all.
  return done(
    aborted(signal) || manifest.totals.failed > 0 ? 2 : 0,
    formatFolder(dir, outputDir, manifest, {
      json: options.json,
      dryRun,
      ...(destination !== undefined ? { destination } : {}),
    }),
  )
}

/** Where a folder run writes: the folder, what `plan` reports about it, and which existing files to keep. */
type FolderSettled =
  | {
      readonly kind: 'ready'
      readonly outputDir: string
      readonly destination?: Destination
      readonly keepExisting?: (outAbs: string) => Promise<boolean>
    }
  | { readonly kind: 'refused'; readonly result: RunResult }

/**
 * Settle the output folder for `plan`: the default sibling `<dir>-<plan>-diet` (resolved first so `diet .`
 * names a real sibling) or `--out`. Refuses a folder that is unsafe (a symlink, inside or around the input),
 * then handles what is already there: a dry run only reports it, a real run asks or stops. Files already in a
 * folder the person did not agree to replace are kept, never replaced silently.
 */
async function settleFolder(
  dir: string,
  plan: DietPlan,
  options: Options,
  ports: CliPorts,
  dryRun: boolean,
): Promise<FolderSettled> {
  const planned = options.out ?? defaultFolderPath(dir, plan)
  const problem = await folderOutputProblem(ports, dir, planned)
  if (problem !== null) return { kind: 'refused', result: refused(problem, options.json) }
  const target: OutputTarget =
    options.out !== undefined
      ? {
          kind: 'named-folder',
          clashes: await findClashes(ports, dir, planned, options.include, options.exclude),
        }
      : { kind: 'folder' }
  const request: OutputRequest = {
    ports,
    input: dir,
    path: planned,
    target,
    canAsk: canAsk(ports, options),
  }
  const exists = async (outAbs: string): Promise<boolean> => (await ports.stat(outAbs)) !== null
  if (dryRun) {
    const outcome = await outcomeFor(request)
    return {
      kind: 'ready',
      outputDir: planned,
      destination: { path: planned, outcome },
      ...(outcome === 'write-into' ? { keepExisting: exists } : {}),
    }
  }
  const resolved = await settle(request, `${planned}/ was kept`, options.json)
  if (resolved.kind === 'refused') return resolved
  if (resolved.path !== planned) {
    const renamed = await folderOutputProblem(ports, dir, resolved.path)
    if (renamed !== null) return { kind: 'refused', result: refused(renamed, options.json) }
  }
  const existed = (await ports.stat(resolved.path)) !== null
  return {
    kind: 'ready',
    outputDir: resolved.path,
    ...(existed && !resolved.replaceExisting ? { keepExisting: exists } : {}),
  }
}

/** Build a per-file {@link SlimRequest} for a given plan (+ optional byte target, force, format, signal). */
function requestFor(
  plan: DietPlan,
  options: Options,
  targetBytes?: number,
  signal?: AbortSignal,
  // Folder callers pass `true`: the folder pool already parallelizes across files, so a multi-format slim
  // must search formats serially — otherwise `--plan keto|crash` / `--format auto` on a big tree would run
  // (files × formats) raster pipelines at once and blow the pool's memory bound of about one raster per
  // in-flight file.
  serialFormats = false,
): SlimRequest {
  return {
    plan,
    ...(targetBytes !== undefined ? { targetBytes } : {}),
    ...(options.force ? { allowSigned: true, floor: 0 } : {}),
    ...(options.format !== undefined ? { format: options.format } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(options.fast ? { fast: true } : {}),
    ...(serialFormats ? { serialFormats: true } : {}),
  }
}

/** The folder `decide` callback for a fixed request: classify by content, slim, map to a folder outcome. */
function makeDecide(engine: Engine, request: SlimRequest): DecideFile {
  return async (_relPath, bytes) => {
    const adapter = engine.selectAdapter(bytes)
    if (adapter === null) return { action: 'copied', output: null } // not a recognized type
    const result = await adapter.slim(bytes, request)
    if (!result.outcome.ok) {
      // A cancellation is a SKIP, not a refuse-and-copy-through: an aborted file writes nothing (consistent
      // with the not-yet-started files the run's signal short-circuits), so a timed-out folder run never
      // leaves a mix of copied-through and skipped files for the same 'aborted' cause.
      if (result.outcome.reason === 'ABORTED') {
        return { action: 'skipped', output: null, reason: 'aborted' }
      }
      // refuse-or-warn: keep the original bytes, record why in a human phrase (falls back to the raw code).
      const reason = REFUSE_REASON[result.outcome.reason] ?? result.outcome.reason
      return { action: 'refused', output: null, reason }
    }
    if (result.output === null) return { action: 'kept', output: null, plan: result.outcome.plan }
    // A real format switch (png→webp) renames the output; a same-format re-encode keeps the name.
    const inFmt = engine.sniffImageFormat(bytes)
    const outFmt = engine.sniffImageFormat(result.output)
    const newExt = outFmt !== null && outFmt !== inFmt ? engine.extensionFor(outFmt) : undefined
    return {
      action: 'slimmed',
      output: result.output,
      ...(newExt !== undefined ? { newExt } : {}),
      plan: result.outcome.plan,
      method: result.outcome.method,
    }
  }
}

const abortedBudgetMessage =
  '--to-total was aborted before completing (timeout/cancel) — the budget verdict would be unreliable'

/** Read a signal's aborted state as a fresh call, so TS doesn't narrow the readonly `.aborted` across
 * statements — it genuinely flips to `true` between checks as the deadline fires. */
function aborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true
}

/**
 * `--to-total` — the uniform-quality whole-folder budget, realized as a plan-sweep. Slim the whole tree at
 * each plan gentlest→aggressive (dry-run, so nothing is written yet); the **gentlest plan whose whole-folder
 * total fits the budget wins** (that's the highest quality that fits), then it's applied for real. If even
 * `crash` overflows, refuse honestly and report the smallest achievable (exit 1, like single-file
 * TARGET_INFEASIBLE). The plan is a coarse dial; a fine-grained per-file allocation is a later refinement.
 */
async function runFolderBudget(
  engine: Engine,
  dir: string,
  budget: number,
  options: Options,
  ports: CliPorts,
  baseFolderOpts: Omit<FolderOptions, 'dryRun' | 'outputDir'>,
  dryRun: boolean,
  settleFor: (plan: DietPlan) => Promise<FolderSettled>,
  signal?: AbortSignal,
): Promise<RunResult> {
  let smallest: FolderManifest | undefined // the most-aggressive result so far (for an honest refusal)
  let winner: { plan: DietPlan; manifest: FolderManifest } | undefined
  // Defense-in-depth: the budget sweep must run the FULL per-plan search — the nominal-only fast path would
  // under-measure every file and corrupt the "which plan fits" verdict. `--fast` + a budget is already a
  // usage error, so this can't trigger today; strip it here anyway so a future guard change can't silently
  // gut the sweep. (Formatting/output still reads the untouched `options`.)
  const searchOptions: Options = options.fast ? { ...options, fast: false } : options
  try {
    for (const plan of PLANS_GENTLEST_FIRST) {
      // Dry-run each plan to measure its whole-folder total without writing. Plans run gentlest→aggressive,
      // so the FIRST that fits is the gentlest (= highest quality) that fits — no monotonicity assumption.
      const m = await runFolder(
        ports,
        // A dry run writes nothing, so its output folder is never touched (the real one is not known yet).
        { ...baseFolderOpts, outputDir: dir, dryRun: true },
        makeDecide(engine, requestFor(plan, searchOptions, undefined, signal, true)),
      )
      if (m.totals.outputBytes <= budget) {
        winner = { plan, manifest: m }
        break
      }
      // Track the true smallest total seen (not just the last plan) for an honest infeasible report.
      if (smallest === undefined || m.totals.outputBytes < smallest.totals.outputBytes) smallest = m
    }
    // If the deadline fired during the sweep, every not-yet-started file became a `skip 'aborted'` — which
    // aggregateFolder EXCLUDES from the totals, so the measured total is a meaningless under-count that would
    // spuriously "fit" any budget. Refuse honestly rather than fabricate a fit/infeasible verdict.
    if (aborted(signal)) {
      return fail(2, abortedBudgetMessage, options.json)
    }
    if (winner === undefined) {
      // Even the most aggressive plan overflows — the un-slimmable/floor-bound bytes exceed the budget.
      // Nothing fits, so nothing is written and nothing is asked: the folder is never settled.
      return done(
        1,
        formatFolderBudget(
          dir,
          options.out ?? dir,
          budget,
          { kind: 'infeasible', manifest: smallest! },
          { json: options.json, dryRun },
        ),
      )
    }
    // The folder is named after the plan that won, so it is settled only now: the question (or the stop) comes
    // after the sweep and before the first write.
    const settled = await settleFor(winner.plan)
    if (settled.kind === 'refused') return settled.result
    const { outputDir, destination, keepExisting } = settled
    const dry = { dryRun, ...(destination !== undefined ? { destination } : {}) }
    // Apply the winning plan for real (a dry-run already has the answer from the sweep above).
    const manifest = dryRun
      ? winner.manifest
      : await runFolder(
          ports,
          {
            ...baseFolderOpts,
            outputDir,
            dryRun: false,
            ...(keepExisting !== undefined ? { keepExisting } : {}),
          },
          makeDecide(engine, requestFor(winner.plan, searchOptions, undefined, signal, true)),
        )
    // The write pass could also be truncated by the deadline (an all-skipped tree writes nothing) — same
    // dishonest-verdict risk as the sweep above, so refuse honestly here too.
    if (aborted(signal)) {
      return fail(2, abortedBudgetMessage, options.json)
    }
    // The fit was decided on the sweep's dry-run; the write pass re-walks + re-slims the tree, so re-assert
    // the budget on what was ACTUALLY written. If the tree changed underneath us (a file added/grown between
    // planning and writing — each pass calls listFiles fresh) or an adapter isn't byte-deterministic, the
    // output can exceed the budget. Report that honestly (exit 1) rather than printing a false "fit".
    // Precedence: a failed file (exit 2) beats overran (exit 1) and fit (exit 0). Failed files add nothing to
    // the written total, so any budget verdict on this tree is unreliable and must never read as success.
    // An infeasible sweep keeps exit 1: it writes nothing, and unreadable files only under-count its total,
    // so "even crash overflows" holds regardless.
    const failed = manifest.totals.failed > 0
    if (!dryRun && manifest.totals.outputBytes > budget) {
      return done(
        failed ? 2 : 1,
        formatFolderBudget(
          dir,
          outputDir,
          budget,
          { kind: 'overran', plan: winner.plan, manifest },
          { json: options.json, ...dry },
        ),
      )
    }
    return done(
      failed ? 2 : 0,
      formatFolderBudget(
        dir,
        outputDir,
        budget,
        { kind: 'fit', plan: winner.plan, manifest },
        { json: options.json, ...dry },
      ),
    )
  } catch (error) {
    return fail(2, `folder run failed: ${messageOf(error)}`, options.json)
  }
}

/**
 * Default folder concurrency: scale with cores but leave one free, and cap at 8 — since each in-flight file
 * can hold a full raster decode, an uncapped default on a many-core box would risk OOM. Users raise it with
 * `--concurrency <n>` when they have the memory. See docs/guide/performance.md.
 */
function defaultConcurrency(): number {
  return Math.max(1, Math.min(availableParallelism() - 1, 8))
}

/**
 * Gather (filtered) files under `dir` with their byte sizes — the read-only basis for folder `weigh`/`check`.
 * Uses `ports.size` (stat, no read), reuses the hardened walk, and skips an unreadable file like `slim` does.
 */
async function sizedEntries(
  dir: string,
  options: Options,
  ports: CliPorts,
): Promise<Array<{ path: string; bytes: number }>> {
  const files = await listFiles(ports, dir)
  const out: Array<{ path: string; bytes: number }> = []
  for (const rel of files) {
    if (!includeExclude(rel, options.include, options.exclude)) continue
    try {
      out.push({ path: rel, bytes: await ports.size(join(dir, rel)) })
    } catch {
      continue // unreadable → skip, matching the slim walk's per-file tolerance
    }
  }
  return out
}

/** `diet weigh <dir>` — a size overview (per-file, by-kind breakdown, folder total). Read-only, exit 0. */
async function runFolderWeigh(dir: string, options: Options, ports: CliPorts): Promise<RunResult> {
  const report = weighFolder(await sizedEntries(dir, options, ports))
  return done(0, formatFolderWeigh(dir, report, options.json))
}

/** `diet check <dir> --max/--max-total` — a CI gate: exit 1 if any per-file or the whole-tree budget breaks. */
async function runFolderCheck(dir: string, options: Options, ports: CliPorts): Promise<RunResult> {
  const report = checkFolder(
    await sizedEntries(dir, options, ports),
    options.maxBytes,
    options.maxTotal,
  )
  return done(report.pass ? 0 : 1, formatFolderCheck(dir, report, options.json))
}

/** Human phrasing for the refuse reasons a folder file can hit (manifest + report); falls back to the code. */
const REFUSE_REASON: Partial<Record<OnadietErrorCode, string>> = {
  SIGNED_PDF: 'signed PDF',
  ENCRYPTED_PDF: 'encrypted PDF',
  UNSUPPORTED_INPUT: 'unsupported file',
  TARGET_INFEASIBLE: 'target infeasible',
  NOT_IMPLEMENTED: 'not implemented',
  // ABORTED is handled in makeDecide as a skip, so it never reaches this refuse-reason map.
}

/** The output's extension: it follows the produced bytes — for an image that switched format (e.g. png →
 * webp) it is the new format's extension, so the file is named honestly. */
function outputExtension(engine: Engine, file: string, output: Uint8Array): string {
  const outFormat = engine.sniffImageFormat(output)
  return outFormat ? `.${engine.extensionFor(outFormat)}` : extname(file)
}

/** Map an engine error code to a process exit code (exported for a deterministic exit-code test). */
export function exitForCode(reason: OnadietErrorCode): number {
  switch (reason) {
    case 'SIGNED_PDF':
      return 4 // unsafe operation blocked
    case 'TARGET_INFEASIBLE':
      return 1 // target failed
    case 'UNKNOWN_PLAN':
    case 'INVALID_SIZE':
      return 3 // invalid usage
    default:
      return 2 // processing error (ENCRYPTED_PDF, UNSUPPORTED_INPUT, NOT_IMPLEMENTED, ABORTED/timeout)
  }
}

function exitFor(error: unknown): number {
  return error instanceof OnadietError ? exitForCode(error.code) : 2
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A finished result with text for standard output only. */
function done(code: number, output: string): RunResult {
  return { code, output, errorOutput: '' }
}

/** A finished result with text for standard error only. */
function errorText(code: number, text: string): RunResult {
  return { code, output: '', errorOutput: text }
}

/** An error: a `diet: ` line on standard error, or with `--json` the error object on standard output. */
function fail(
  code: number,
  message: string,
  json: boolean,
  extra: Record<string, string> = {},
): RunResult {
  if (!json) return errorText(code, `diet: ${message}\n`)
  const object = {
    ok: false,
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    error: message,
    ...(extra.output !== undefined ? { output: extra.output } : {}),
  }
  return done(code, `${JSON.stringify(object)}\n`)
}

/** A usage error (exit 3): the message and one line pointing at the help for the command typed. */
function usageFail(message: string, json: boolean, command?: Verb): RunResult {
  if (json) return fail(3, message, true)
  const help =
    command === undefined || command === 'slim' ? 'diet --help' : `diet ${command} --help`
  return errorText(3, `diet: ${message}\nRun ${help} to see the options.\n`)
}
