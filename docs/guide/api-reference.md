# onadiet — API reference

> The single evergreen catalog of onadiet's **public surface**: the CLI (commands · options · exit codes),
> the library API (`@onadiet/core` + the format adapters), the config schema, the error codes, and the
> runtime environment. Kept in sync **in the same change** as anything that adds, renames, or removes a
> public export, config field, CLI flag, or error code.

**Status:** on npm (`v0.3.0`) — early (`0.x`); the surface below is what is safe to depend on.
Stability markers below say what's safe to depend on:

- **public** — stable, intended for consumers.
- **advanced** — extension seams/ports; usable, but you're wiring engine internals.
- **planned** — declared but a no-op / deferred in this version; don't depend on it yet.

## Table of contents

- [Packages](#packages)
- [CLI](#cli)
  - [Commands](#commands)
  - [Options](#options)
  - [Exit codes](#exit-codes)
- [Library API](#library-api)
  - [`@onadiet/core`](#onadietcore)
  - [Adapters: `pdf` / `image` / `svg`](#adapters-pdf--image--svg)
  - [`onadiet` — the CLI as a library](#onadiet--the-cli-as-a-library--advanced)
- [Error codes](#error-codes)
- [Environment variables](#environment-variables)
- [Behavior caveats](#behavior-caveats)

## Packages

| Package              | Install                            | Role                                                                                                                                                        |
| -------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`onadiet`**        | `npm i -g onadiet` · `npx onadiet` | The `diet` CLI (bin: `diet`, alias `onadiet`). **Re-exports the full `@onadiet/core` API**; also exposes a testable `run(argv, ports)` core.                |
| **`@onadiet/core`**  | `npm i @onadiet/core`              | The **pure engine** — no I/O, clock, or randomness. Types, diet plans, typed errors, size math, the seam interfaces, the dual-constraint size search, SSIM. |
| **`@onadiet/pdf`**   | `npm i @onadiet/pdf`               | PDF `FormatAdapter` — re-encodes embedded JPEG images (pdf-lib + sharp/mozjpeg).                                                                            |
| **`@onadiet/image`** | `npm i @onadiet/image`             | Standalone-image `FormatAdapter` — JPEG/PNG/WebP/AVIF re-encode, downscale, optional format switch (sharp/libvips).                                         |
| **`@onadiet/svg`**   | `npm i @onadiet/svg`               | SVG `FormatAdapter` — svgo at plan-derived aggressiveness (vector-only).                                                                                    |
| `@onadiet/testkit`   | —                                  | **Private**, never published — shared seam-conformance suites + fixtures.                                                                                   |

All packages ship dual ESM + CJS with `types`.

## CLI

The binary is **`diet`** (alias `onadiet`). Slimming, `weigh`, `plan`, `check` and `checkup` accept `--json` for a stable machine-readable object; help, `--version` and `completion` print plain text.

### Commands

| Command                                           | What it does                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diet <file>`                                     | Slim a file (the default command) → `<name>-<plan>-diet.<ext>`.                                                                                                                                                                                                                          |
| `diet <dir>`                                      | Slim a folder → `<dir>-<plan>-diet/` (structure preserved).                                                                                                                                                                                                                              |
| `diet weigh <file\|dir>`                          | Weigh-in: what it weighs and what's heavy. **No writes.**                                                                                                                                                                                                                                |
| `diet plan <file\|dir>`                           | Dry-run: the same computation as slim, but **writes nothing**.                                                                                                                                                                                                                           |
| `diet check <file\|dir> --max/--max-total <size>` | CI byte-budget gate — pass/fail with honest exit codes.                                                                                                                                                                                                                                  |
| `diet checkup`                                    | Loads each engine package (PDF, image, SVG) and reports `ready`, or `not available: <why>` and exit 2 when one cannot load. _(See [caveats](#behavior-caveats).)_                                                                                                                        |
| `diet completion <zsh\|bash>`                     | Print a tab-completion script to stdout (exit 0). No shell, or an unknown one, is a usage error (exit 3). A file named `completion` slims via `diet ./completion`.                                                                                                                       |
| `diet --help`, `-h`, bare `diet`, `diet help`     | The grouped help screen (at most 80 columns). `diet <command> --help` or `diet help <command>` prints one command's usage, its flags and an example; `diet <file> --help` prints the main screen. `help` is a command word like the others: slim a file named `help` with `diet ./help`. |

> Dry-run is the **`plan`** verb — there is no `--dry-run` flag. `diet --version` (`-v`) prints the package version and exits 0.

### Options

| Flag(s)                                | Argument                                  | Meaning                                                                                                                                                                                       |
| -------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--to` / `--under` / `--goal`          | size                                      | Whole-file byte target (single file). On a folder → usage error.                                                                                                                              |
| `--to-each`                            | size                                      | Folder: per-file byte target.                                                                                                                                                                 |
| `--to-total`                           | size                                      | Folder: whole-tree budget (sweeps for the gentlest plan that fits).                                                                                                                           |
| `--max`                                | size                                      | `check`: per-file budget.                                                                                                                                                                     |
| `--max-total`                          | size                                      | `check`: whole-tree budget (also a single file's budget).                                                                                                                                     |
| `--plan`                               | `cleanse\|balanced\|lowcarb\|keto\|crash` | Quality plan (default `balanced`).                                                                                                                                                            |
| `--format`                             | `keep\|auto\|jpeg\|png\|webp\|avif`       | Image output format (default `keep`; ignored for PDFs).                                                                                                                                       |
| `--fast`                               | —                                         | Encode once at the plan's nominal quality; skip the size search. Mutually exclusive with any target.                                                                                          |
| `--max-input`                          | size (>0)                                 | Skip/reject any input larger than this (stat-based, before reading — a memory guard).                                                                                                         |
| `--timeout`                            | ms                                        | Abort a run longer than this (one deadline for the whole run).                                                                                                                                |
| `--concurrency` / `--jobs`             | n (≥0) or `auto`                          | Folder: max files in parallel (`0`/`auto` → `min(cores−1, 8)`).                                                                                                                               |
| `-o` / `--output`                      | file                                      | Write the single-file output to exactly this name; replaces an existing file silently (never the input itself). Usage error on a folder or with `--out`.                                      |
| `--out`                                | folder                                    | Output directory (default: sibling `<name>-<plan>-diet.<ext>` / `<dir>-<plan>-diet/`; for `--to-total`, the plan that fit). A same-named file already there is asked about, or stops the run. |
| `--force` / `--allow-signed`           | —                                         | Proceed on a signed PDF **and** drop the quality floors (`floor = 0`, which also lifts a PDF's readability floor).                                                                            |
| `--include` / `--exclude`              | comma-glob list                           | Folder: only / skip files matching globs (exclude wins).                                                                                                                                      |
| `--copy-unknown` / `--no-copy-unknown` | —                                         | Folder: copy (default) or skip unrecognized files.                                                                                                                                            |
| `--help` / `-h`                        | —                                         | Help; with a command, that command's help. Wins over any other mistake on the line.                                                                                                           |
| `--version` / `-v`                     | —                                         | Print the version and exit 0.                                                                                                                                                                 |
| `--json`                               | —                                         | Emit a stable JSON object on stdout; an error is the object on stdout too.                                                                                                                    |

Size strings accept decimal + binary units (`5mb`, `500kb`, `2.5 MiB`, bare bytes); case-insensitive.

### Exit codes

| Code  | Meaning                  | Examples                                                                                                                                                                                                                                                                                |
| ----- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0** | Success                  | slim/weigh/plan OK, `check` PASS, folder budget fit.                                                                                                                                                                                                                                    |
| **1** | Target / gate failed     | `TARGET_INFEASIBLE`; `check` FAIL; folder `--to-total` infeasible (even with an unreadable file) or overran.                                                                                                                                                                            |
| **2** | Processing error         | encrypted/unsupported input, aborted/timeout, read/write failure (in folder mode: any file that could not be read, staged or written, `totals.failed > 0`), `--max-input` exceeded (single file), `checkup` with an engine package that cannot load.                                    |
| **3** | Invalid usage            | bad flags, unknown plan, invalid size, folder given a bare `--to`, `check` with no budget.                                                                                                                                                                                              |
| **4** | Unsafe operation blocked | signed PDF (without `--force`), would overwrite the original, `--out` is a symlink or inside the input tree, the output folder contains the input, the default output (or a same-named file in `--out`) exists and no one could be asked (`OUTPUT_EXISTS`), the question was cancelled. |

Folder mode: a file that fails to be read, staged or written (`unreadable`, `unreadable directory`, `stage failed`, `write failed`) is a `skipped` manifest entry with `failed: true`, counted in `totals.failed` (a subset of `totals.skipped`), and makes the run exit 2 (`ok: false` in `--json`), after the report lists every file. Refusals (signed PDF copied through), kept/copied files, filtered-out files, `--max-input` skips, unknown types, unsafe output paths and name collisions do not fail the run. With `--to-total`, a failed file takes precedence over `fit` and `overran` (exit 2).

With `--json`, an existing output that stops the run prints `{ "ok": false, "reason": "OUTPUT_EXISTS", "error": "…", "output": "<path>" }` and exits `4`; a success receipt's `output` is the file actually written. `plan --json` adds `destination` (the path a real run would use) and `exists`. See [output names and existing outputs](./cli.md#output-names-and-existing-outputs).

The bin sets `process.exitCode` (never calls `process.exit()`), so piped output is never truncated.

## Library API

### `@onadiet/core`

The pure engine. Import what you need:

```ts
import { resolvePlan, parseSize, OnadietError, type SlimRequest } from '@onadiet/core'
```

#### `SlimRequest` — the config schema · **public**

The request every adapter's `slim()` takes:

| Field            | Type                    | Meaning                                                                                                                                                   |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`           | `DietPlan` _(required)_ | The quality/fidelity contract.                                                                                                                            |
| `targetBytes?`   | `number`                | Whole-file byte target; omit to slim as far as the floor allows.                                                                                          |
| `floor?`         | `number`                | Override the plan's SSIM floor (`0..1`). `0` = floorless: it also lifts a PDF's readability floor; any other value leaves that floor as the plan sets it. |
| `allowSigned?`   | `boolean`               | Proceed on a signed PDF (re-saving invalidates the signature). Default `false` = refuse.                                                                  |
| `format?`        | `FormatRequest`         | Image output format (`keep` default \| `auto` \| a specific format). Ignored by the PDF adapter.                                                          |
| `signal?`        | `AbortSignal`           | Cancellation / deadline; on abort returns an `ABORTED` outcome, writes nothing.                                                                           |
| `fast?`          | `boolean`               | Fixed-quality fast path (encode once + verify floor). Ignored when `targetBytes` is set.                                                                  |
| `serialFormats?` | `boolean`               | Search candidate formats serially instead of concurrently (folder runner / memory-bound callers).                                                         |

#### Results & outcomes · **public**

- **`SlimResult`** — `{ outcome: Outcome; output: Uint8Array | null }`. `output` is non-null **only** when a genuinely smaller file was produced (`null` on failure or kept-original).
- **`Outcome`** = `DietSuccess | DietFailure` (discriminated on `ok`):
  - **`DietSuccess`** — `{ ok: true; inputBytes; outputBytes; plan; method: string; keptOriginal: boolean; readability?: ReadabilityReport }`. `readability` is set by the PDF adapter when at least one image was re-encoded.
  - **`ReadabilityReport`** — `{ minPpi?: number; lowestPpi: number; assumedPlacements: number }`: `minPpi` is the minimum effective resolution in force (absent when no readability floor applied: the `crash` plan or a floorless request, `floor: 0` / `--force`); `lowestPpi` is the lowest effective resolution, in pixels per inch (rounded), among the re-encoded images after slimming (it can sit below `minPpi` when an image was already below it: such an image is re-encoded at full size, never downscaled); `assumedPlacements` counts re-encoded images whose placement could not be measured and was assumed to fill the page.
  - **`DietFailure`** — `{ ok: false; reason: OnadietErrorCode; detail: string }`
- **`Weight`** — `{ bytes: number; causes: WeightCause[] }`; **`WeightCause`** — `{ label: string; bytes: number }`. Result of `weigh()`.

#### Diet plans · **public**

- **`DIET_PLANS`** — `readonly ['cleanse','balanced','lowcarb','keto','crash']`.
- **`DietPlan`** — the plan union type.
- **`DEFAULT_PLAN`** — `'balanced'`.
- **`PLAN_SPECS`** — `Record<DietPlan, PlanSpec>`; **`PlanSpec`** — `{ plan; lossless: boolean; summary: string }`.
- **`resolvePlan(name?: string): PlanSpec`** — case-insensitive resolve + validate; throws `UNKNOWN_PLAN`; defaults to `balanced`.

Plan tuning (the ladders, SSIM floors and PDF readability floors the search uses):

| Plan       | Quality ladder      | Scale ladder        | SSIM floor                                          | Minimum ppi (PDF only) |
| ---------- | ------------------- | ------------------- | --------------------------------------------------- | ---------------------- |
| `cleanse`  | _(none — lossless)_ | `[1]`               | `1.0` _(planned: lossless re-opt is a no-op today)_ | none                   |
| `lowcarb`  | `92, 88, 85`        | `1, 0.85`           | `0.96`                                              | `200`                  |
| `balanced` | `85, 80, 75, 70`    | `1, 0.85, 0.7, 0.5` | `0.90`                                              | `150`                  |
| `keto`     | `80, 70, 60, 50`    | `1, 0.7, 0.5, 0.35` | `0.80`                                              | `120`                  |
| `crash`    | `70, 55, 40, 30`    | `1, 0.6, 0.4, 0.25` | `0` _(floorless)_                                   | none                   |

The minimum ppi is the lowest effective resolution (pixels per inch where the image is drawn on the page) a PDF page image may be downscaled to; see [the PDF guide](./pdf.md#the-readability-floor). The image and SVG adapters do not apply it.

#### Size helpers · **public**

- **`parseSize(input: string): number`** — `"5mb"` / `"2.5 MiB"` / bytes → number of bytes. Throws `INVALID_SIZE`.
- **`formatBytes(bytes: number): string`** — compact human string (`B/KB/MB/GB/TB`, decimal).
- **`savedPercent(inputBytes, outputBytes): number`** — percent saved (one decimal; negative = grew).

#### Seams & ports · **advanced**

The extension interfaces (implement one to add a subject/codec/metric):

- **`FormatAdapter`** — `{ kind: string; detect(bytes): boolean; weigh(bytes): Promise<Weight>; slim(bytes, req: SlimRequest): Promise<SlimResult> }`.
- **`QualityMetric`** — `{ kind; measure(reference: RasterImage, candidate: RasterImage): number }` (`0..1`, deterministic, equal dims).
- **`ImageCodec`** — `{ kind; decode(bytes): Promise<RasterImage>; encode(image, params: EncodeParams): Promise<Uint8Array> }`.
- **`searchSize(images, fixedBytes, ladder, constraints): Promise<SearchResult>`** — the pure dual-constraint convergence loop (hit an optional byte target **and** hold the floor; greedy biggest-saving-first).
  - **`ImageLever.ppi?`** — the image's effective resolution where it is displayed; absent = the readability limit does not apply to it; `0` = the placement is unknown, so with a minimum in force only scale `1` is allowed (without one, no limit). **`SlimConstraints.minPpi?`** — the minimum effective resolution; a candidate is allowed when its scale is `1`, its lever has no `ppi`, or `Math.round(ppi × scale) ≥ minPpi` (so `ppi` `0` never passes). `ppi` must be finite and `>= 0`, `minPpi` finite and `> 0`, when present (else `INVALID_SIZE`). The floorless probe that tells `infeasible-floor-hit` from `infeasible` ignores both the SSIM floor and `minPpi`.
  - **`readabilityFloor(spec: PlanSpec, floor?: number): number | undefined`** — a plan's minimum effective resolution in ppi, or `undefined` for `cleanse` and `crash` and for a floorless request (`floor === 0`, what `--force` sends). Any other `floor` leaves the plan's minimum in place.
- **`ssimMetric: QualityMetric`** — mean SSIM over 8×8 luma blocks (Wang et al. 2004).
- **`throwIfAborted(signal?): void`** — throws a typed `ABORTED` if the signal aborted.

Supporting types (also exported): `RasterImage`, `EncodeParams`, `ImageFormat`, `Candidate`, `ImageLever`, `Ladder`, `SlimConstraints`, `PlanTuning`, `ReadabilityReport`, `SearchResult`, `ImageDecision`, `SlimOutcomeKind`, plus plan-tuning helpers (`tuningForPlan`, `ladderForPlan`, `provisionalFloor`, `readabilityFloor`) and the pure folder helpers (`matchGlob`, `includeExclude`, `isSafeRelativePath`, `outputRelPath`, `aggregateFolder` (counts `failed` entries into `FolderTotals.failed`; `FolderFileEntry.failed?: true` marks a file that could not be read, staged or written), `classifyByExtension`, `weighFolder`, `checkFolder`, and their `Folder*` result types).

### Adapters: `pdf` / `image` / `svg`

Each exports a `FormatAdapter` by name (`pdfAdapter`, `imageAdapter`, `svgAdapter`; none has a default export); wire it to bytes + a `SlimRequest`.

```ts
import { imageAdapter } from '@onadiet/image'
const result = await imageAdapter.slim(bytes, { plan: 'balanced' })
result.output ? save(result.output) : keepOriginal(result.outcome)
```

- **`@onadiet/pdf`** — `pdfAdapter` (`kind: 'pdf'`); `sharpImageCodec` (JPEG-out codec, **advanced**); `PDF_ADAPTER_KIND`; re-exports `ssimMetric`. Refuses encrypted PDFs; refuses signed unless `allowSigned`. _(Low-level pdf-lib helpers are intentionally not exported.)_
- **`@onadiet/image`** — `imageAdapter` (`kind: 'image'`); `sniffImageFormat(bytes): ImageFormat | null` (**public**); `extensionFor(format): string` (**public**); `sharpImageCodec: MultiCodec`, `resampleRaster`, `buildFormatLevers`, `MultiCodec`, `ImageFormatLever` (**advanced**); `IMAGE_ADAPTER_KIND`.
- **`@onadiet/svg`** — `svgAdapter` (`kind: 'svg'`); `looksLikeSvg(bytes): boolean` (**public**); `configForPlan(plan): Config`, `optimizeSvg(input, plan): string` (**advanced**). Vector-only: no raster, no SSIM, no downscale.

### `onadiet` — the CLI as a library · **advanced**

The flagship also **re-exports the entire [`@onadiet/core`](#onadietcore) API** — so
`import { resolvePlan, parseSize, DIET_PLANS, OnadietError, type SlimRequest } from 'onadiet'` works with no
separate `@onadiet/core` install (the engine is bundled into `onadiet`). For embedding the CLI (e.g. tests):

- **`run(argv: readonly string[], ports: CliPorts, loadPackage?: PackageLoader): Promise<RunResult>`** — parse + dispatch + write; **always resolves** (never rejects). `loadPackage` is how `diet checkup` loads each engine package (`PackageLoader = (name: EnginePackage) => Promise<unknown>`, `EnginePackage` = `'@onadiet/pdf' | '@onadiet/image' | '@onadiet/svg'`; both types are exported); leave it out for the real import, pass your own to test a package that fails to load. `RunResult` = `{ code: number; output: string; errorOutput: string }`: write `output` to standard output and `errorOutput` to standard error (the `diet` binary does). Usage errors, processing errors, a refused file, the already-exists stop and a cancel are in `errorOutput` with `output` empty, except with `--json`, where the error object is in `output` and `errorOutput` is empty. Before 0.3.0 every message was in `output`.
- **`nodePorts: CliPorts`** — the real Node fs implementation. Inject your own `CliPorts` to run hermetically. `CliPorts` requires `interactive` (stdin and stderr are terminals), `stdoutIsTerminal` (standard output is a terminal, so help prints bold headings when `env.NO_COLOR` is also unset or empty), `env` (the environment `run` reads: `CI` and `NO_COLOR`), `ask(question)` (one line from the person, or `null`) `stat(path)` (a `PathStat`, or `null`) and `realPath(path)` (where the path really leads: its nearest existing folder resolved through symlinks, then the rest as given; the input checks compare it as well as the typed path) besides the file operations. A question is asked only when `interactive` is true, `--json` is off and `env.CI` is not set; otherwise an existing output stops the run. `PathStat` (`{ isDirectory, size, mtimeMs }`) is exported.
- **`parseArgs(argv): Parsed`** — the pure argv parser; `Parsed` (including `{ kind: 'completion', shell }`, `{ kind: 'help', command? }` and `{ kind: 'version' }`), `Options`, `RunCommand`, `COMMANDS`, `Command` (both include `'completion'` and `'help'`, so an exhaustive `switch` over `Command` needs a case for each), are exported too. The help text is rendered from the CLI spec; there is no `HELP` constant.

## Error codes

All engine errors are an **`OnadietError`** carrying a typed **`code`** (`OnadietErrorCode`) — branch on `code`, never on message strings. Failures also surface as `DietFailure.reason`.

| Code                | When                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_SIZE`      | Unparseable size string / unknown unit; invalid byte count; bad `floor`/`targetBytes`/`minPpi`/`ppi`.                                                                                                   |
| `UNKNOWN_PLAN`      | Plan name not one of `DIET_PLANS`.                                                                                                                                                                      |
| `UNSUPPORTED_INPUT` | Not a supported image/PDF/SVG; undecodable bytes; animated/multi-frame image; no candidate format could encode.                                                                                         |
| `SIGNED_PDF`        | PDF is signed and `allowSigned` isn't set (use `--force` / `allowSigned`).                                                                                                                              |
| `ENCRYPTED_PDF`     | PDF is encrypted / password-protected.                                                                                                                                                                  |
| `TARGET_INFEASIBLE` | Can't reach `targetBytes` — bound by the quality or PDF readability floor (use `keto`/`crash` or a higher target) or structurally impossible; also image `cleanse` + a target (no lossless re-opt yet). |
| `ABORTED`           | The `signal` aborted (cancellation / timeout) mid-slim — nothing written.                                                                                                                               |
| `NOT_IMPLEMENTED`   | **Reserved** — declared and handled but not thrown by any current path.                                                                                                                                 |

## Environment variables

**Two, read by the `diet` CLI only.** `CI` (set to anything but empty, `false` or `0`) means no one can answer a question, and `NO_COLOR` (set and not empty) keeps help headings plain. The engine reads none. (`.env.example` at the repo root is not read by the code.)

## Behavior caveats

Honest notes about what the engine does and doesn't do today:

1. **`cleanse` is a no-op for PDF and images** — lossless re-optimization (oxipng/jpegtran) isn't wired yet, so image/PDF `cleanse` keeps the original (and returns `TARGET_INFEASIBLE` if given a byte target). **Only SVG `cleanse`** does real (lossless) work. _(planned)_
2. **`checkup` proves the three built-in engines load**, not that Ghostscript or pngquant exist: those are not wired, so it lists Ghostscript as `not used yet` and probes no `PATH`.
3. **Optional copyleft engines (Ghostscript / pngquant) are not wired** — by policy they'd be optional PATH-detected adapters; today `keto`/`crash` use only the in-house sharp/mozjpeg path.
4. **Format switching is image-only** — PDFs always emit JPEG (the only lossy filter valid inside a PDF); the PDF codec ignores `format`.
5. **PDF `slim` only touches "simply slimmable" images** — plain single-filter DCTDecode (the bare name or the one-element array `[ /DCTDecode ]`) in DeviceGray/DeviceRGB, or ICCBased gray/RGB (`/N 1` or `/N 3`, profile kept as is), with no decode parameters and no mask/decode remap; anything riskier is left untouched to avoid silent corruption. When nothing was re-encoded, the receipt's `method` says why: `kept original (no images it can safely re-encode)` or `kept original (couldn't make the existing images smaller within the plan's settings)`.
6. **`--force` does two things** — proceeds on a signed PDF **and** drops the quality floors: the SSIM floor to `0`, and a PDF's readability floor with it.
7. **Safety invariants (always):** never overwrites the original, never writes a larger file (keeps the original instead), writes atomically (temp + rename), and folder output must live outside the input tree.
