/**
 * Pure folder helpers — the decision + bookkeeping half of v0.3 folder mode. **No I/O**: the CLI does the
 * walking/reading/writing behind its ports and calls these to decide *what* to do and to aggregate the
 * result. Kept in the pure core so it's unit-tested with plain strings and numbers (see docs/guide/folders.md).
 *
 * Three concerns: (1) `--include`/`--exclude` glob matching, (2) safe output-path mapping (Zip-Slip guard +
 * honest extension rename on a format switch), (3) manifest aggregation (per-file entries → folder totals).
 */
import type { DietPlan } from './types'

const SEP = '/'

/**
 * One step of a compiled glob. `star` = any run of non-`/` (a single `*`); `any` = any run, `/` included (a
 * doubled `*`, the globstar); `segments` = zero or more whole path segments, each ending in `/` (a globstar
 * immediately before a `/`); `one` = one non-`/` (`?`); `literal` = that exact character.
 */
type GlobToken =
  | { readonly kind: 'literal'; readonly char: string }
  | { readonly kind: 'one' }
  | { readonly kind: 'star' }
  | { readonly kind: 'any' }
  | { readonly kind: 'segments' }

/**
 * Compile a glob to its steps. Supported subset (documented in docs/guide/folders.md): `*`, a doubled `*`, a
 * doubled `*` followed by `/`, and `?`, as in {@link GlobToken}. Everything else is literal. No brace `{a,b}` or
 * character classes: the CLI splits a comma list into separate patterns.
 */
function compileGlobTokens(glob: string): readonly GlobToken[] {
  const tokens: GlobToken[] = []
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 1
        if (glob[i + 1] === SEP) {
          i += 1
          tokens.push({ kind: 'segments' })
        } else {
          tokens.push({ kind: 'any' })
        }
      } else {
        tokens.push({ kind: 'star' })
      }
    } else if (c === '?') {
      tokens.push({ kind: 'one' })
    } else {
      tokens.push({ kind: 'literal', char: c })
    }
  }
  return tokens
}

/**
 * Does `text` match the whole of `tokens`? Walks `text` once, keeping the set of every place the glob could
 * have reached so far, so the time is (characters × steps) whatever the pattern: no backtracking, so a pattern
 * with many stars cannot slow a run down the way a backtracking regular expression would.
 *
 * Place `2i` means "about to match step `i`"; place `2i + 1` exists only for a `segments` step and means
 * "inside one of its path segments, which must still end in `/`". Place `2n` (past the last step) accepts.
 */
function matchTokens(tokens: readonly GlobToken[], text: string): boolean {
  const n = tokens.length
  const size = 2 * n + 2
  let current = new Uint8Array(size)
  let next = new Uint8Array(size)

  /** Mark place `2i` and every place reachable from it without reading a character. */
  const reach = (set: Uint8Array, start: number): void => {
    for (let i = start; i <= n; i += 1) {
      if (set[2 * i] === 1) return // already marked, and so is everything after it
      set[2 * i] = 1
      const kind = i < n ? tokens[i]!.kind : undefined
      if (kind !== 'star' && kind !== 'any' && kind !== 'segments') return
    }
  }

  reach(current, 0)
  // By UTF-16 code unit, as the glob is read: a character outside the Basic Multilingual Plane is two units on
  // both sides, so a literal emoji in a pattern still matches the same emoji in a path.
  for (let k = 0; k < text.length; k += 1) {
    const c = text[k]!
    next.fill(0)
    let alive = false
    for (let i = 0; i < n; i += 1) {
      const token = tokens[i]!
      if (current[2 * i] === 1) {
        switch (token.kind) {
          case 'literal':
            if (c === token.char) {
              reach(next, i + 1)
              alive = true
            }
            break
          case 'one':
            if (c !== SEP) {
              reach(next, i + 1)
              alive = true
            }
            break
          case 'star':
            if (c !== SEP) {
              reach(next, i)
              alive = true
            }
            break
          case 'any':
            reach(next, i)
            alive = true
            break
          case 'segments':
            if (c === SEP) reach(next, i)
            else next[2 * i + 1] = 1
            alive = true
            break
        }
      }
      if (current[2 * i + 1] === 1) {
        if (c === SEP) reach(next, i)
        else next[2 * i + 1] = 1
        alive = true
      }
    }
    if (!alive) return false
    ;[current, next] = [next, current]
  }
  return current[2 * n] === 1
}

const globCache = new Map<string, readonly GlobToken[]>()
// Patterns come from config (`--include`/`--exclude`), so in practice the cache holds a handful of entries.
// The bound is defensive: if globs ever became request-derived, an unbounded module-level Map would be a slow
// memory leak on a long-lived server. At the cap we evict the oldest (Map preserves insertion order) — a
// cheap FIFO that keeps the memo effective for a stable working set while capping worst-case growth.
// Exported (with `globCacheSize`) for the boundedness test; NOT re-exported from the package index (internal).
export const GLOB_CACHE_MAX = 1024

/** Test-only: current size of the compiled-glob memo, so its FIFO bound is assertable without exposing the
 * cache itself. Internal — not re-exported from the package index. */
export function globCacheSize(): number {
  return globCache.size
}

/** Compile (and memoize) a glob to its steps — the walk tests every file against every pattern, so
 * recompiling per call would be pure waste on the hot path. Deterministic: the cache is keyed by the glob. */
function compileGlob(glob: string): readonly GlobToken[] {
  let tokens = globCache.get(glob)
  if (tokens === undefined) {
    tokens = compileGlobTokens(glob)
    if (globCache.size >= GLOB_CACHE_MAX) {
      const oldest = globCache.keys().next().value
      if (oldest !== undefined) globCache.delete(oldest)
    }
    globCache.set(glob, tokens)
  }
  return tokens
}

/**
 * Does `relPath` match `glob`? Gitignore-style intuition: a glob with **no** slash matches ANY path
 * **segment** (so `node_modules` excludes everything under a `node_modules/` dir, and `*.jpg` matches a jpg
 * at any depth via its basename); a glob **with** a slash matches the **whole relative path** (a slashed
 * `vendor` pattern → anything under a `vendor/` dir). Paths use `/` separators (the CLI normalizes).
 */
export function matchGlob(relPath: string, glob: string): boolean {
  const g = glob.trim()
  if (g === '') return false
  const tokens = compileGlob(g)
  if (g.includes(SEP)) return matchTokens(tokens, relPath)
  return relPath.split(SEP).some((seg) => seg !== '' && matchTokens(tokens, seg))
}

/**
 * The include/exclude filter for one file. `exclude` wins over `include`. An empty/omitted `include` means
 * "everything" (minus excludes); a non-empty `include` means "only files matching at least one pattern".
 */
export function includeExclude(
  relPath: string,
  include?: readonly string[],
  exclude?: readonly string[],
): boolean {
  if (exclude !== undefined && exclude.some((g) => matchGlob(relPath, g))) return false
  if (include !== undefined && include.length > 0) return include.some((g) => matchGlob(relPath, g))
  return true
}

/**
 * Is `relPath` safe to join under an output root — i.e. it can't escape it? Rejects absolute paths (POSIX
 * `/…` or Windows `C:…`) and any `..` that would climb above the root. A pure string check; the Zip-Slip /
 * traversal guard the CLI applies before every write.
 */
export function isSafeRelativePath(relPath: string): boolean {
  // Reject POSIX-absolute, Windows-absolute (`\…` / UNC `\\…`), a drive letter, and embedded NUL.
  if (relPath === '' || relPath.startsWith(SEP) || relPath.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(relPath) || relPath.includes('\0')) return false
  let depth = 0
  // Split on BOTH separators so a `..\..` climb is caught even on a POSIX host (defense in depth).
  for (const seg of relPath.split(/[/\\]/)) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      depth -= 1
      if (depth < 0) return false
    } else {
      depth += 1
    }
  }
  return true
}

/**
 * The output relative path for a file. The tree is mirrored, so the name is preserved — except when the slim
 * switched format (e.g. png → webp), in which case the **extension is swapped** so the file is named
 * honestly. `newExt` is the bare extension (`webp`) or `.webp`; omit it to keep the input path unchanged.
 */
export function outputRelPath(relPath: string, newExt?: string): string {
  if (newExt === undefined) return relPath
  const at = relPath.lastIndexOf(SEP)
  const dir = at >= 0 ? relPath.slice(0, at + 1) : ''
  const name = at >= 0 ? relPath.slice(at + 1) : relPath
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name // dot>0 keeps a leading-dot dotfile intact
  return `${dir}${stem}.${newExt.replace(/^\./, '')}`
}

/** What happened to one file in a folder run. */
export type FolderFileAction = 'slimmed' | 'copied' | 'kept' | 'refused' | 'skipped'

/** One line of the folder manifest. */
export interface FolderFileEntry {
  /** Input path relative to the input root (`/` separators). */
  readonly path: string
  readonly action: FolderFileAction
  readonly inputBytes: number
  /** Output size — equals `inputBytes` for copied/kept/refused; `0` for skipped. */
  readonly outputBytes: number
  /** Output path relative to the output root; omitted for `skipped`. */
  readonly outputPath?: string
  readonly plan?: DietPlan
  readonly method?: string
  /** Why it was refused/skipped (e.g. "signed PDF"). */
  readonly reason?: string
  /** Set when the file could not be read, staged or written — an I/O failure, not a refusal or a skip by
   * choice. Such an entry is still `action: 'skipped'`; the CLI exits 2 when any entry has it. */
  readonly failed?: true
}

/** Folder-wide roll-up. `files` counts everything that lands in the output (skipped excluded). */
export interface FolderTotals {
  readonly files: number
  readonly slimmed: number
  readonly copied: number
  readonly kept: number
  readonly refused: number
  readonly skipped: number
  /** Skipped files that failed (could not be read, staged or written); a subset of `skipped`. */
  readonly failed: number
  readonly inputBytes: number
  readonly outputBytes: number
  readonly savedBytes: number
  readonly savedPercent: number
}

/** The full folder result: every file's line plus the totals. */
export interface FolderManifest {
  readonly files: readonly FolderFileEntry[]
  readonly totals: FolderTotals
}

/**
 * Roll per-file entries up into a {@link FolderManifest}. Pure: byte sums exclude `skipped` files (they never
 * enter the output), `savedPercent` is `0` when there's nothing to measure. Never throws.
 */
export function aggregateFolder(entries: readonly FolderFileEntry[]): FolderManifest {
  const totals = {
    files: 0,
    slimmed: 0,
    copied: 0,
    kept: 0,
    refused: 0,
    skipped: 0,
    failed: 0,
    inputBytes: 0,
    outputBytes: 0,
    savedBytes: 0,
    savedPercent: 0,
  }
  for (const e of entries) {
    totals[e.action] += 1
    if (e.action === 'skipped' && e.failed === true) totals.failed += 1
    if (e.action === 'skipped') continue
    totals.files += 1
    totals.inputBytes += e.inputBytes
    totals.outputBytes += e.outputBytes
  }
  totals.savedBytes = totals.inputBytes - totals.outputBytes
  // One decimal, matching core `savedPercent` — 0-safe here (that helper throws on inputBytes<=0).
  totals.savedPercent =
    totals.inputBytes > 0 ? Math.round((totals.savedBytes / totals.inputBytes) * 1000) / 10 : 0
  return { files: entries, totals }
}

// ── weigh / check (read-only folder budgets) ────────────────────────────────────────────────────────────

/** A path with its byte size — the read-only input to `weighFolder`/`checkFolder`. */
type SizedEntry = { readonly path: string; readonly bytes: number }

/** Heaviest first, ties broken by path — the shared, deterministic order for weigh + check listings. */
const bySizeThenPath = (a: SizedEntry, b: SizedEntry): number =>
  b.bytes - a.bytes || (a.path < b.path ? -1 : 1)

/** The engine's recognized kinds (by extension) plus a catch-all — a fast overview label, not a content sniff. */
export type FolderFileKind = 'pdf' | 'image' | 'svg' | 'other'

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif'])

/** Lower-cased final extension of a path (`''` for none / a leading-dot dotfile). */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf(SEP) + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/**
 * Classify a path by extension for the folder `weigh` overview. This is a **fast label** (no read), not the
 * content sniff `slim` uses — a diagnostic grouping, so extension is the right, cheap signal here.
 */
export function classifyByExtension(path: string): FolderFileKind {
  const ext = extensionOf(path)
  if (ext === 'pdf') return 'pdf'
  if (ext === 'svg') return 'svg'
  if (IMAGE_EXTS.has(ext)) return 'image'
  return 'other'
}

/** One weighed file. */
export interface FolderWeighEntry {
  readonly path: string
  readonly bytes: number
  readonly kind: FolderFileKind
}

/** `weigh <dir>` result: files (heaviest first), a by-kind breakdown, and the folder total. */
export interface FolderWeighReport {
  readonly files: readonly FolderWeighEntry[]
  readonly byKind: Readonly<
    Record<FolderFileKind, { readonly files: number; readonly bytes: number }>
  >
  readonly totalFiles: number
  readonly totalBytes: number
}

/** Roll sized entries into a weigh report — pure, deterministic (heaviest first, path tiebreak). */
export function weighFolder(entries: ReadonlyArray<SizedEntry>): FolderWeighReport {
  const byKind = {
    pdf: { files: 0, bytes: 0 },
    image: { files: 0, bytes: 0 },
    svg: { files: 0, bytes: 0 },
    other: { files: 0, bytes: 0 },
  }
  let totalBytes = 0
  const files: FolderWeighEntry[] = entries.map((e) => {
    const kind = classifyByExtension(e.path)
    byKind[kind] = { files: byKind[kind].files + 1, bytes: byKind[kind].bytes + e.bytes }
    totalBytes += e.bytes
    return { path: e.path, bytes: e.bytes, kind }
  })
  files.sort(bySizeThenPath)
  return { files, byKind, totalFiles: entries.length, totalBytes }
}

/** One checked file. */
export interface FolderCheckEntry {
  readonly path: string
  readonly bytes: number
  /** Over the per-file `--max` budget (always `false` when no `--max` was given). */
  readonly overMax: boolean
}

/** `check <dir>` result: the gate verdict plus what breached it. */
export interface FolderCheckReport {
  readonly files: readonly FolderCheckEntry[]
  /** Files over `--max` (heaviest first). */
  readonly over: readonly FolderCheckEntry[]
  readonly totalFiles: number
  readonly totalBytes: number
  readonly maxBytes?: number
  readonly maxTotal?: number
  /** The folder total exceeded `--max-total`. */
  readonly overTotal: boolean
  /** No per-file breach and no total breach. */
  readonly pass: boolean
}

/**
 * Gate sized entries against a per-file (`maxBytes`) and/or whole-tree (`maxTotal`) budget. Pure: `pass` is
 * true iff nothing breaches. At least one budget is expected (the CLI enforces that); with neither, `pass`
 * is vacuously true.
 */
export function checkFolder(
  entries: ReadonlyArray<SizedEntry>,
  maxBytes?: number,
  maxTotal?: number,
): FolderCheckReport {
  let totalBytes = 0
  const files: FolderCheckEntry[] = entries.map((e) => {
    totalBytes += e.bytes
    return { path: e.path, bytes: e.bytes, overMax: maxBytes !== undefined && e.bytes > maxBytes }
  })
  files.sort(bySizeThenPath)
  const over = files.filter((e) => e.overMax)
  const overTotal = maxTotal !== undefined && totalBytes > maxTotal
  return {
    files,
    over,
    totalFiles: entries.length,
    totalBytes,
    overTotal,
    pass: over.length === 0 && !overTotal,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(maxTotal !== undefined ? { maxTotal } : {}),
  }
}
