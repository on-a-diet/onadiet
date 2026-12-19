<div align="center">

# onadiet

**Put your files on a diet.**

_Shrink PDFs, images, SVGs, and folders under a size limit — locally, on your machine, with no uploads. Safe by
default, and it tells you exactly what it did._

</div>

> [!NOTE]
> **On npm now (`v0.2.1`).** `diet` slims PDFs, images, SVGs, and folders end-to-end today (hit a target size,
> hold a quality floor, honest receipts), proven against real-file golden corpora. Install with
> **`npm i -g onadiet`** (or `npx onadiet`); it is **early (`0.x`)**, so the API may still move. Also on
> **Homebrew** (see Install).

## Table of contents

- [What this package is](#what-this-package-is)
- [Where it sits](#where-it-sits)
- [Install](#install)
- [Quick start](#quick-start)
- [Commands](#commands)
- [Help and version](#help-and-version)
- [Tab completion](#tab-completion)
- [Options](#options)
- [Worked examples](#worked-examples)
- [What it writes and where](#what-it-writes-and-where)
- [Safety guarantees](#safety-guarantees)
- [Exit codes](#exit-codes)
- [What you see when something goes wrong](#what-you-see-when-something-goes-wrong)
- [Using it as a library](#using-it-as-a-library)
- [How it is built](#how-it-is-built)
- [What watches it](#what-watches-it)
- [License](#license)

## What this package is

`onadiet` is the command-line front door of the onadiet project. It installs two identical commands, `diet`
and `onadiet`. You point it at a PDF, an image (JPEG, PNG, WebP, AVIF), an SVG, or a whole folder, and it
shrinks the file under a size you choose, holding a quality floor you choose, then prints a before/after
receipt. Everything happens on your machine: the CLI makes no network calls and uploads nothing.

The CLI is deliberately thin. It parses arguments, reads and writes files, prints the receipt and picks the
exit code. The decisions (which plan means what, how to search for a size, how to account for a folder) live in
[`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core), and the format-specific work lives in the
adapters.

## Where it sits

```text
 you ──► diet report.pdf --to 5mb
          │
          ▼
 ┌──────────────────────────── onadiet (this package) ────────────────────────────┐
 │  args.ts     parse argv into a typed command (or a usage error)               │
 │  run.ts      dispatch: file / folder, slim / plan / weigh / check / checkup    │
 │  folder.ts   walk the tree, decide in parallel, commit serially               │
 │  ports.ts    the ONLY filesystem contact (read, atomic write, stat, readdir)   │
 │  format.ts   pure receipt text, or --json                                      │
 └───────────────┬───────────────────────────────────────────────────────────────┘
                 │ sniffs the bytes, picks the first adapter whose detect() matches
      ┌──────────┼───────────────┬───────────────┐
      ▼          ▼               ▼               ▼
 @onadiet/pdf  @onadiet/image  @onadiet/svg   @onadiet/core
 (pdf-lib +    (sharp)         (svgo)         plans, size search, SSIM,
  sharp)                                        sizes, folder helpers, errors
```

The engine packages are bundled into the published CLI, so `npm i -g onadiet` is self-contained. Only `sharp`
(native), `pdf-lib` and `svgo` stay as installed runtime dependencies.

## Install

```bash
brew tap on-a-diet/tap
brew install onadiet
```

```bash
npm i -g onadiet
```

```bash
npx onadiet report.pdf
```

The command is **`diet`**, with `onadiet` as an alias. Node 22 or newer is required for the npm install.

## Quick start

```bash
diet report.pdf --to 5mb            # hit a "goal weight" (--to / --under / --goal)
diet weigh report.pdf               # what does it weigh, what is heavy? (no writes)
diet plan  report.pdf --to 5mb      # dry run: what it WOULD do
diet check ./public --max 25mb      # CI weigh-in: pass or fail a budget, honest exit codes
diet checkup                        # which engines are available
```

Quality is a **diet plan**, not a raw knob: `--plan cleanse | balanced | lowcarb | keto | crash` (the default
is `balanced`). Every command that produces a result speaks `--json` for scripts and agents (not help, `--version` or `completion`, which print plain text).

Full walkthrough:
[usage docs](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/getting-started.md) and the
[CLI guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/cli.md).

## Commands

| Command                                      | What it does                                                                                                                                                                                              | Writes?                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `diet <file>`                                | Slim a PDF, image or SVG.                                                                                                                                                                                 | `<name>-<plan>-diet.<ext>` |
| `diet <dir>`                                 | Slim every recognized file in a folder into a mirrored output tree; copy the rest through.                                                                                                                | `<dir>-<plan>-diet/`       |
| `diet weigh <file or dir>`                   | Report size and what contributes to it. For a file: total plus causes (for a PDF, embedded images versus structure). For a folder: per-kind breakdown and the heaviest files.                             | nothing                    |
| `diet plan <file or dir>`                    | Dry run of slim: same computation and receipt, nothing written. For a single file the receipt says "would slim"; a folder dry run prints the header `(dry run — no writes)` and the usual per-file lines. | nothing                    |
| `diet check <file or dir> --max/--max-total` | CI gate on byte size, measured by `stat` (never reads the body, works on any file type).                                                                                                                  | nothing                    |
| `diet completion <zsh or bash>`              | Print a tab-completion script for your shell to stdout. No shell, or an unknown one, exits 3. A file named `completion` slims via `diet ./completion`.                                                    | nothing                    |
| `diet help [command]`                        | The same screen as `--help` (or `<command> --help`). A file named `help` slims via `diet ./help`.                                                                                                         | nothing                    |
| `diet checkup`                               | Loads each built-in engine package (PDF, image, SVG) and reports it `ready`, or `not available` with the reason (exit 2 when any cannot load); notes that Ghostscript is not used yet.                    | nothing                    |

## Help and version

`diet --help` (or `-h`, or no arguments) prints one screen of at most 80 columns, grouped as usage, commands,
plans (from least to most saving, each with its meaning), targets, `check` budgets, output, folders, safety and
speed, examples and a footer. `diet <command> --help` prints that command's usage, only the options that apply to
it (with every alias) and one example; `diet <file> --help` prints the main screen. `diet help` and `diet help <command>`
print the same screens. `help` is a command word like the others, so slim a file named `help` with `diet ./help`.
`--help` wins over any other mistake on the line. Headings are bold only when standard output is a terminal and `NO_COLOR` is unset or empty.
`diet --version` (or `-v`) prints the package version, which is read from `package.json` when the bundle is built.
Neither loads the PDF, image or SVG engines. A description too long for its line wraps onto an aligned line below.

## Tab completion

Load it for the current shell; add the same lines to `~/.zshrc` or `~/.bashrc` to keep them. zsh needs completion enabled first (macOS's default setup does not), or the `source` line prints a hint and exits 1.

```bash
autoload -Uz compinit && compinit
```

```bash
source <(diet completion zsh)
```

```bash
eval "$(diet completion bash)"
```

It completes the commands, the options for the command you are typing, `--plan` and `--format` values, and paths. The full guide, including a saved completion file for zsh (save it again after you upgrade diet, since a saved file goes stale when options change), is in the [CLI guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/cli.md#tab-completion).

## Options

| Option                                           | Applies to                            | Meaning                                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--to <size>`, `--under <size>`, `--goal <size>` | file slim / plan                      | Byte target for one file (`5mb`, `500kb`, `2.5MiB`, or a bare byte count).                                                                                                                    |
| `--to-each <size>`                               | folder slim / plan                    | Per-file byte target for every recognized file.                                                                                                                                               |
| `--to-total <size>`                              | folder slim / plan                    | Whole-folder budget. Tries plans gentlest first (cleanse, lowcarb, balanced, keto, crash, ordered by quality floor) and applies the first whose total fits. Cannot be combined with `--plan`. |
| `--plan <name>`                                  | slim / plan                           | `cleanse`, `balanced` (default), `lowcarb`, `keto` or `crash`.                                                                                                                                |
| `--format <fmt>`                                 | images                                | `keep` (default), `auto`, `jpeg`, `png`, `webp` or `avif`. Ignored for PDFs.                                                                                                                  |
| `-o <file>`, `--output <file>`                   | slim / plan, one file                 | Name the output file exactly. Replaces an existing file without asking (never the input itself). A usage error on a folder, and with `--out` together.                                        |
| `--out <folder>`                                 | slim / plan                           | Output folder. A file keeps its name in that directory; a folder is mirrored into it. A same-named file already there is asked about at a terminal, and stops the run otherwise.              |
| `--force`, `--allow-signed`                      | slim / plan                           | Proceed on a signed PDF (the signature will be invalidated) and drop the quality floors (SSIM, and a PDF's readability floor) to chase the number.                                            |
| `--fast`                                         | slim / plan                           | Encode once at the plan's nominal quality and skip the size search. Cannot be combined with a byte target.                                                                                    |
| `--max <size>`                                   | `check`                               | Per-file budget.                                                                                                                                                                              |
| `--max-total <size>`                             | `check`                               | Whole-folder budget (on a single file it acts as that file's budget; with both, the smaller wins).                                                                                            |
| `--include <globs>`, `--exclude <globs>`         | folder                                | Comma-separated globs. Exclude wins. A glob without a slash matches any path segment; with a slash it matches the whole relative path.                                                        |
| `--copy-unknown` / `--no-copy-unknown`           | folder slim / plan                    | Copy files the engine does not recognize into the output (default) or skip them.                                                                                                              |
| `--concurrency <n>`, `--jobs <n>`                | folder slim / plan                    | Files slimmed in parallel. `auto` or `0` keeps the default: one fewer than the CPU count, capped at 8.                                                                                        |
| `--max-input <size>`                             | weigh (single file) / slim / plan     | Fail fast on any file larger than this, checked by `stat` before the file is read. A folder slim or plan skips it with a reason; a single file exits 2. `check` and folder `weigh` ignore it. |
| `--timeout <ms>`                                 | slim / plan                           | One wall-clock deadline for the whole run. A single file writes nothing; a folder stops and marks the rest `aborted`. Exits 2.                                                                |
| `--json`                                         | slim / weigh / plan / check / checkup | Machine-readable output on stdout; an error is the JSON object on stdout too.                                                                                                                 |
| `--help`, `-h`                                   | everything                            | Help; with a command, that command's help.                                                                                                                                                    |
| `--version`, `-v`                                | everything                            | Print the version and exit 0.                                                                                                                                                                 |

Sizes accept decimal units (`kb`, `mb`, `gb`, `tb`), binary units (`kib`, `mib`, `gib`) and bare bytes.

## Worked examples

The numbers below are representative; your files will differ. The shapes of the lines come straight from the
receipt formatter.

Slim a PDF to a target:

```bash
diet report.pdf --to 5mb
```

```text
slimmed report.pdf: 41 MB → 4.7 MB (88.6% off, re-encoded 224 images: q70@50%) → report-balanced-diet.pdf
  readability: kept ≥ 150 ppi (lowest image 168 ppi)
```

For a PDF, the second line says how legible the page images stay: no image was downscaled below the plan's
minimum resolution (`lowcarb` 200 ppi, `balanced` 150, `keto` 120). If an image was already below the minimum it
reads `none downscaled below 150 ppi (lowest image 59 ppi, already below)`; when no readability floor applied
(the `crash` plan, or `--force` on any plan) it reads `readability: no floor; lowest image 75 ppi`; and `, N placements assumed full-page` is added when a
page's content could not be read and its images were assumed to fill the page.

See what it weighs before deciding:

```bash
diet weigh report.pdf
```

```text
report.pdf weighs 41 MB
   90%  embedded images (37 MB)
   10%  other (structure, fonts, text) (4.2 MB)
```

Dry run, then JSON for a script:

```bash
diet plan report.pdf --to 5mb
diet report.pdf --to 5mb --json
```

```json
{
  "ok": true,
  "action": "slim",
  "file": "report.pdf",
  "output": "report-balanced-diet.pdf",
  "inputBytes": 41200000,
  "outputBytes": 4700000,
  "savedPercent": 88.6,
  "plan": "balanced",
  "method": "re-encoded 224 images: q70@50%",
  "readability": { "minPpi": 150, "lowestPpi": 168, "assumedPlacements": 0 }
}
```

A target that cannot be met without visible loss is reported, not faked (exit 1, nothing written):

```text
report.pdf: TARGET_INFEASIBLE — Smallest while holding the balanced quality floor and keeping small print readable (≥ 150 ppi) is ~9100000 bytes. Try a more aggressive plan (keto/crash), no floor (--force), or a higher target.
```

A folder, each file capped, to a chosen output directory:

```bash
diet ./photos --to-each 500kb --out ./photos-small --exclude "drafts,*.raw"
```

```text
./photos → ./photos-small   3 files
  slimmed 2 · copied 1 · kept 0 · refused 0
  a.jpg  3.2 MB → 480 KB (85% off, ...)
  ...
  ────────────────────────────────────────────────────
  total  ... (...% off)   ./photos-small
```

A whole-folder budget (the gentlest plan that fits is chosen for you):

```bash
diet ./site-assets --to-total 25mb
```

CI gate, failing the build when anything is too big:

```bash
diet check ./public --max 2mb --max-total 25mb
```

```text
FAIL ./public   142 files, 31 MB
  per-file ≤ 2.0 MB: 1 over
    ✗  5.1 MB  img/hero.png
  total 31 MB OVER budget 25 MB
```

`diet check` exits 0 on `PASS` and 1 on `FAIL`.

## What it writes and where

```text
 input file                      output
 ──────────────────────────────  ────────────────────────────────────────────
 reports/report.pdf              reports/report-balanced-diet.pdf (default: the plan is always in the name)
 reports/report.pdf --plan keto  reports/report-keto-diet.pdf
 reports/report.pdf -o x.pdf     x.pdf                            (named exactly)
 reports/report.pdf --out dir    dir/report.pdf                   (dir must exist)
 photos/a.png (became WebP)      photos/a-keto-diet.webp          (extension follows the real bytes)

 folder:  site/                  site-balanced-diet/              (a SIBLING of the input, default)
            ├─ a.pdf     ──►      ├─ a.pdf      slimmed
            ├─ b.png     ──►      ├─ b.webp     slimmed + renamed after a format switch
            ├─ c.txt     ──►      ├─ c.txt      copied through (not a recognized type)
            └─ signed.pdf ─►      └─ signed.pdf refused: copied through untouched
```

A target (`--to`) or `--fast` is not in the name. `--to-total` picks its plan while it runs, so its folder is named
after the plan that fit the budget (`site-keto-diet/`), and is settled after the plan sweep, before the first write.
A folder written into keeps its other files, so a `--to-total` fit describes the files written, not everything the
folder then holds.

- **The original is never modified.** The CLI has no in-place mode.
- **Temp file, then atomic rename.** Every output is written to a hidden `.onadiet-<random>.tmp` file in the
  destination directory and renamed into place, so a crash mid-write leaves at worst a stray temp file, never a
  half-written output. On failure the temp file is removed. Folder mode stages each slimmed file to a temp file
  in its own destination directory as it is produced (so memory stays bounded by `--concurrency`, not by tree
  size) and renames it at commit.
- **An existing output is never replaced silently, except a file you named with `-o`.** A name `diet` chose (the
  default, or a same-named file inside `--out`) goes through the existence check below: a person at a terminal is
  asked, anyone else (a script, an agent, `--json`, or `CI` set in the environment) stops with exit 4. `diet` never
  writes over its input, and refuses an output folder that is, is inside, or contains the input.
- **The folder manifest is printed, not saved.** The per-file lines and totals go to stdout (or `--json`). The
  CLI does not write a manifest file into the output tree. A manifest entry records one action per file:
  `slimmed`, `copied`, `kept` (original already smallest), `refused` (copied through untouched, with a reason
  such as `signed PDF`) or `skipped` (with a reason such as `filtered out`, `too large`, `unreadable`,
  `aborted`, `stage failed`, `write failed` or an output-name collision). The three I/O failures (`unreadable`,
  `stage failed`, `write failed`) also carry `failed: true` and are counted in `totals.failed`.
- **What a folder run never touches.** Symlinks are neither followed nor emitted; only regular files are read
  (a FIFO, device or socket is ignored); depth is bounded to 64 levels and entries to 100,000; the output is
  refused if it is inside the input tree or is itself a symlink; any output path that could escape the output
  root is skipped as unsafe.
- **No config, cache or network.** The CLI keeps no state between runs.

## Safety guarantees

- Never overwrites the original: the output path is compared by path and by filesystem identity (device and
  inode), which also catches symlinks, case-insensitive filesystems and Unicode-normalization aliases.
- Never writes a bigger file: if nothing beats the input, it keeps the original and says
  `<file>: kept original (<why>) — nothing smaller to write.`
- Writes atomically (see above).
- Refuses to silently break a signed PDF (exit 4) unless you pass `--force`; refuses encrypted PDFs.
- Reports what it measured. A target that cannot be met above the quality floor is an honest failure.

## Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success: slimmed, kept original, dry run, weigh, `check` passed, checkup, help.                                                                                                                                                                                                                                                                    |
| `1`  | A budget or target failed: `check` over budget, `TARGET_INFEASIBLE`, or a `--to-total` budget that no plan fits or that the written tree overran.                                                                                                                                                                                                  |
| `2`  | Processing error: unreadable or unsupported file, `--max-input` exceeded (single file), cannot write, encrypted PDF, `diet checkup` with an engine package that cannot load, aborted by `--timeout`, a folder run where any file failed to be read, staged or written, or any unexpected exception (`run` never throws, it always returns a code). |
| `3`  | Invalid usage: unknown option, missing value, bad size, bad `--plan` or `--format`, conflicting flags.                                                                                                                                                                                                                                             |
| `4`  | Unsafe operation blocked: signed PDF without `--force`, would overwrite the original, `--out` is a symlink or lies inside the input folder.                                                                                                                                                                                                        |

The bin sets `process.exitCode` and lets the streams flush, so piped output is never truncated.

### How engine error codes map to exit codes

`@onadiet/core` defines the error vocabulary; the CLI maps it like this:

| Engine code         | Exit | What you see                                                                                                                |
| ------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------- |
| `SIGNED_PDF`        | `4`  | `<file>: SIGNED_PDF — Signed PDF — re-saving would invalidate the signature. Pass allowSigned to override.` (use `--force`) |
| `TARGET_INFEASIBLE` | `1`  | `<file>: TARGET_INFEASIBLE — <detail with the smallest reachable size>`                                                     |
| `UNKNOWN_PLAN`      | `3`  | Usually caught earlier as a usage error: `diet: --plan must be one of: cleanse, lowcarb, balanced, keto, crash.`            |
| `INVALID_SIZE`      | `3`  | Usually caught earlier: `diet: --to needs a size (e.g. 5mb, 500kb).`                                                        |
| `ENCRYPTED_PDF`     | `2`  | `<file>: ENCRYPTED_PDF — Encrypted/password-protected PDF.`                                                                 |
| `UNSUPPORTED_INPUT` | `2`  | `<file>: UNSUPPORTED_INPUT — <detail>` (unparseable, multi-frame image, ...)                                                |
| `ABORTED`           | `2`  | The `--timeout` deadline fired. A single file writes nothing; folder files become `skipped (aborted)`.                      |
| `NOT_IMPLEMENTED`   | `2`  | Declared in core; nothing raises it today.                                                                                  |

In folder mode these are **not** fatal per file: `SIGNED_PDF`, `ENCRYPTED_PDF`, `UNSUPPORTED_INPUT`,
`TARGET_INFEASIBLE` and `NOT_IMPLEMENTED` become a `refused` entry (original copied through untouched, with a
human reason), and `ABORTED` becomes `skipped`. One bad file never aborts the run.

## What you see when something goes wrong

Human mode prints `diet: <message>` to standard error and leaves standard output empty. With `--json`, run-time
errors print `{"ok": false, "error": "<message>"}` on standard output (and standard error stays empty), and a
refused slim prints
`{"ok": false, "action": "slim", "file": "<file>", "reason": "<CODE>", "detail": "<detail>"}` (`action` is
`plan` on a dry run). A usage error (exit 3) is the `diet: <message>` line plus `Run diet --help to see the options.` (or
`Run diet <command> --help ...` when the command is known), not the whole help screen; with `--json` it is the
object `{"ok": false, "error": "<message>"}`. A refused slim of one file in human mode is its
`<file>: <CODE> — <detail>` line on standard error. A receipt, a `check` verdict and a folder report stay on
standard output.

`diet weigh` prints engine errors as `diet: <detail>` (exit 2), not as `<file>: CODE — detail`; that
two-part form belongs to a refused slim or plan.

| Situation                                                                         | Message (abridged)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Exit |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Unknown option / missing file / extra argument                                    | `diet: unknown option "--x"`, `diet: no file given.`, `diet: unexpected argument "..."`, each followed by the `Run diet --help to see the options.` line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 3    |
| Size flag without a valid size                                                    | `diet: --to needs a size (e.g. 5mb, 500kb).`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 3    |
| Other bad option values                                                           | `diet: --timeout needs a positive whole number of milliseconds (e.g. 5000).`, `diet: --max-input needs a positive size (e.g. 50mb).`, `diet: --include needs a glob (e.g. "*.jpg,**/vendor/**").` (same for `--exclude`), `diet: --concurrency needs a number (e.g. 4) or "auto".`, `diet: --concurrency must be a non-negative integer or "auto".`, `diet: --out needs a folder.`, `diet: --plan needs a value: cleanse, lowcarb, balanced, keto, crash.`, `diet: help: no command "x".`, `diet: -o needs a file name.`, `diet: --format must be one of: keep, auto, jpeg, png, webp, avif.`, `diet: weigh needs a file.` (same for `plan`, `check`), each followed by one line pointing to `--help` | 3    |
| `-o` with `--out`                                                                 | `diet: use -o <file> OR --out <folder>, not both`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 3    |
| `-o` on a folder                                                                  | `diet: -o names one output file — a folder needs --out <folder>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 3    |
| `check` without a budget                                                          | `diet: check needs a budget: --max <size> (per file) or --max-total <size> (a folder)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 3    |
| `--to-each` with `--to-total`                                                     | `diet: use --to-each (per file) OR --to-total (whole tree), not both`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 3    |
| `--to-total` with `--plan`                                                        | `diet: --to-total chooses the plan to fit the budget — drop --plan (or use --to-each)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 3    |
| `--fast` with a target                                                            | `diet: --fast skips the size search, so it cannot be combined with --to/--to-each/--to-total`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 3    |
| `--to-each` / `--to-total` on a single file                                       | `diet: --to-each is for folders — use --to on a single file`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 3    |
| `--to` on a folder                                                                | `diet: a folder needs --to-each (per file) or --to-total (whole tree), not --to`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 3    |
| File cannot be read                                                               | `diet: cannot read "<file>"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 2    |
| Not a PDF, image or SVG                                                           | `diet: "<file>" isn't a supported file (PDF, image: JPEG/PNG/WebP/AVIF, or SVG)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 2    |
| Over `--max-input`                                                                | `diet: "<file>" is <n> bytes — over the --max-input limit (<limit>)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 2    |
| Output cannot be written (for example `--out` does not exist)                     | `diet: cannot write "<path>"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 2    |
| Output would be the original                                                      | `diet: refusing to overwrite the original: onadiet never writes over its input (pick another -o or --out)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 4    |
| Output folder is a symlink                                                        | `diet: the output folder must not be a symlink ("<dir>")`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 4    |
| Output folder inside the input                                                    | `diet: the output folder must be separate from the input, not inside it ("<dir>")`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 4    |
| The default output (or a same-named file in `--out`) exists and no one can answer | `diet: <name> already exists. Run diet at a terminal to choose, or pass -o <file> to name the output.` With `--json`: `{"ok": false, "reason": "OUTPUT_EXISTS", "error": "...", "output": "<path>"}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 4    |
| The default output folder exists and no one can answer                            | `diet: <dir>/ already exists. Remove it, or choose another folder with --out.` (same JSON reason)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 4    |
| A `--out` folder has same-named files and no one can answer                       | `diet: <dir> already has <n> files with the same names as files diet would write (<first few>). Remove them, or choose another folder with --out.` (same JSON reason)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 4    |
| Output folder contains the input                                                  | `diet: the output folder must be separate from the input, not around it ("<dir>")`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 4    |
| Output file is a folder that contains the input                                   | `diet: the output must be a file, not a folder that contains the input ("<path>")`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 4    |
| The question was cancelled (`c`, Enter, Ctrl-C, end of input)                     | `diet: cancelled; nothing written (<name> was kept)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 4    |
| Folder run threw                                                                  | `diet: folder run failed: <reason>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 2    |
| `--to-total` aborted by `--timeout`                                               | `diet: --to-total was aborted before completing (timeout/cancel) — the budget verdict would be unreliable`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 2    |
| `--to-total` that no plan can fit                                                 | `<dir>: <budget> budget infeasible — the smallest this plan-sweep reaches is <size> ...`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 1    |
| `--to-total` fit on the dry run but the written tree overran                      | `... applied plan <plan> but the written total is <size>, over the <budget> budget ...`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 1    |

In folder mode a file that cannot be read, staged or written (`unreadable`, `stage failed`, `write failed`) makes
the whole run exit 2, including `diet plan <dir>` and `--to-each` / `--to-total`. The report still lists every
file, the totals line shows `FAILED <n>`, and `--json` carries `totals.failed` and `ok: false`. Other skips
(`filtered out`, `too large`, `unknown type`, an unsafe output path, a name collision) and refusals (a signed
PDF copied through) are choices or safe outcomes, not failures, and still exit 0; a script that wants to notice
them reads `totals.skipped` or `totals.refused`. With `--to-total`, a failed file wins over a budget verdict:
the run exits 2 rather than 0 (fit) or 1 (overran); an infeasible budget, which writes nothing, still exits 1.

A folder run that was cut short by `--timeout` still prints an honest manifest (unprocessed files shown as
`skipped (aborted)`) and exits 2, so CI cannot mistake it for success.

## Using it as a library

The package also exports the engine API, so one import covers both the CLI and the library:

```ts
import { run, nodePorts, parseSize, resolvePlan, OnadietError } from 'onadiet'

const result = await run(['weigh', 'report.pdf', '--json'], nodePorts)
console.log(result.code, result.output) // 0 and a JSON string
```

`run(argv, ports, loadPackage?)` never rejects: it always resolves to `{ code, output, errorOutput }`: write `output` to standard output and `errorOutput` to
standard error. All filesystem access goes through
the injected `CliPorts` object (`nodePorts` is the real one; `interactive`, `stdoutIsTerminal`, `env`, `ask`, `stat` and `realPath` are required members a custom implementation must supply, so a test scripts a person's answers and the environment). The optional `loadPackage` is how `diet checkup` loads each engine package; a test passes one that fails to prove the report, which is how the tests drive the whole CLI with
in-memory fakes. `PathStat` (the result of `stat`) is exported. Also exported: `parseArgs`, `COMMANDS` (`weigh`, `plan`, `check`, `checkup`, `completion`, `help`), and everything from `@onadiet/core`. To embed
only the engine, depend on [`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core) and an adapter
instead.

## How it is built

| File                | Responsibility                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bin/diet.js`       | The executable. Calls `run(process.argv.slice(2), nodePorts)`, sets `process.exitCode`, writes `output` to standard output and `errorOutput` to standard error.                                              |
| `src/args.ts`       | Pure argv parser producing a typed command or a usage error, including every flag-conflict check.                                                                                                            |
| `src/spec.ts`       | The declarative description of the CLI: verbs, every flag with its aliases, value kind, description and the verbs it applies to. Pure data.                                                                  |
| `src/help.ts`       | Renders the main help screen and each command's screen from the spec: sections, aligned columns, bold headings when asked. Pure; the 80-column limit is tested.                                              |
| `src/engine.ts`     | Loads the PDF, image and SVG adapters on demand (dynamic import), so commands that never slim a file do not pay for sharp, pdf-lib and svgo.                                                                 |
| `src/version.ts`    | The package version, taken from `package.json` at build time.                                                                                                                                                |
| `src/completion.ts` | Generates the zsh and bash completion scripts from the spec. Static text; nothing from the user's input reaches it.                                                                                          |
| `src/run.ts`        | Dispatch, the stream each result goes to, adapter selection by sniffing the bytes (PDF, then image, then SVG), the never-overwrite guard, the `--to-total` plan sweep, and the engine-code to exit-code map. |
| `src/folder.ts`     | The tree walk and the two-phase folder run: decide in parallel (bounded pool), then commit serially in sorted order so the output is identical whatever the concurrency.                                     |
| `src/ports.ts`      | The only filesystem and terminal contact: read, atomic write, stat, readdir, staged temp files, identity comparison, `interactive`, `env` and `ask` (readline, question on standard error).                  |
| `src/names.ts`      | Pure output names: the plan in the default name, the `-2`, `-3` renames, the `today 09:41` wording.                                                                                                          |
| `src/output.ts`     | The existence check and the question: what counts as a clash, who can be asked, `r` / `n` / `c`, and what `plan` says a real run would do.                                                                   |
| `src/guards.ts`     | The refusals that protect the input: an output that is the input, inside it, around it, or a symlink.                                                                                                        |
| `src/deadline.ts`   | The `--timeout` clock, paused while a question waits for a person.                                                                                                                                           |
| `src/format.ts`     | Pure receipt formatting for human text and `--json`.                                                                                                                                                         |

### How naming, the existence check and the question connect

```text
 run(argv, ports)
   │
   ├─ parseArgs ── -o / --out  (usage errors, exit 3)
   │
   ├─ single file:  slim in memory ──► names.ts: planned path
   │                                     -o FILE │ --out DIR/<name> │ <name>-<plan>-diet<ext>
   │                  kept / infeasible / refused ──► nothing written, nothing asked
   │                  guards.ts: the input, or a folder holding it ──► refuse (exit 4; plan too)
   │                  plan ──► output.ts outcomeFor ──► "(exists; a real run would …)"
   │                  -o ──► write (replaces)   else ──► output.ts resolveOutput
   │
   └─ folder:       guards.ts (symlink, inside or around the input; plan too) ──► planned dir
                    ──► resolveOutput  (BEFORE slimming)
                    --to-total: sweeps first (dry), then the folder is named after the winning plan,
                    guarded, resolved, and only then written; an infeasible budget never gets that far

 resolveOutput(request)                    ports.stat ◄── nothing in the way ──► write
   ├─ no one can answer: no terminal, --json, or CI set ───────────────► stop  (exit 4, OUTPUT_EXISTS)
   └─ a person can answer ──► ports.ask ──► r │ n │ c
                                              n ──► ports.ask "New name [x]:" (asks again if it
                                                    exists or would put the input at risk) ──► write
                                              c, Enter, Ctrl-C, end of input ──► cancel (exit 4)

 what is "in the way":  file ............ the output file exists
                        default folder .. the folder exists  (r writes into it)
                        --out folder .... files with the same relative path as ones diet would write
                                          (r replaces them; a format switch landing on another existing
                                           file is skipped, never replaced silently)
```

The existence check and the write are not one atomic step: a file created in between is replaced, as before. The
question is on standard error and the receipt on standard output, so `diet report.pdf > receipt.txt` still asks.
Every branch above is a unit test with fake ports (`tests/output-names.test.ts`); one integration test drives the
question through a real pseudo-terminal (`tests/integration/output-question.integration.test.ts`, python3's
standard `pty` module; it is skipped locally without python3 and fails on CI). The pty test clears `CI` for the
child, since a build server is never asked, and has a case that sets it.

### How the spec, the parser, completion and help connect

```
                         src/spec.ts
   (verbs, flags and aliases, value kinds, one-line descriptions,
    help groups, plan meanings, usage lines, examples)
          |                    |                      |
 generates|           generates|                      | checked against
          v                    v                      v
   src/completion.ts      src/help.ts            src/args.ts
   (zsh, bash scripts)    (main screen and       (the real argv parser)
          |                one per command)            ^
          v                    |                       |
 diet completion <shell>       v                tests/spec.test.ts
   prints to stdout      diet --help             (fails if a flag is
                         diet <command> --help    in only one)
```

The parser is what decides which flags `diet` accepts; the spec describes them for everything else. A test checks
both directions: every flag in the spec is accepted by the parser, and every flag the parser compares an argument
against is in the spec. Adding a flag means adding it to the parser and to the spec in the same change, or that test
fails and names it. Help lists a flag where its spec entry says (group, applicable verbs, aliases, value name) and
prints its description, so a new flag shows up in `--help`, in the command's help and in completion with no further
edit; a long description wraps, and a test keeps every help line within 80 columns. The
plans in help come from the engine's plan list, ordered by their quality floors, with a one-line meaning per plan
that the type checker requires. Enum values (`--plan`, `--format`) and the command names come from the single
lists the engine and parser already use, so they are not retyped.

### How a result reaches the terminal

```
 argv ──► parseArgs ──► help / version / usage error / completion
              |                  (no engine loaded: the answer is already known)
              |
              ├──► checkup ──► loads each engine package, to report which cannot
              v
        run command ──► loadEngine() ──► adapters (sharp, pdf-lib, svgo)
              |
              v
        RunResult { code, output, errorOutput }
              |
   bin/diet.js ──► output      ──► standard output   (receipts, reports, help)
               └─► errorOutput ──► standard error    (why nothing was done)
```

With `--json` an error is the JSON object in `output`, so a script reads one stream. `stat`-only commands (`check`,
folder `weigh`) do not load the engine either.

## What watches it

All in the repository's CI (`.github/workflows/ci.yml`):

| Check                                                                          | What it guards in the CLI                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm run lint`, `format:check`, `typecheck`                                   | Style, formatting and types. `lint:arch` also keeps the dependency direction (core never imports the CLI or adapters).                                                                                                                                                                                                               |
| `pnpm run test` (vitest, `packages/cli/tests`)                                 | Unit tests for the argument parser, the folder runner, the ports, and the whole `run` flow against in-memory fakes, including the exit-code mapping. Runs on Node 22 and 24.                                                                                                                                                         |
| `pnpm run build` then `pnpm run smoke`                                         | The built `onadiet` package loads by name under `import` and `require`, exports `run` and `nodePorts`, and `run(['--help'])` returns exit 0. In both bundles `--version` equals `package.json`'s version and a usage error leaves standard output empty; the `diet` binary exits 3 with empty standard output for `completion fish`. |
| Pseudo-terminal test (`tests/integration/output-question.integration.test.ts`) | The question for an existing output at a real terminal: `r`, `n` then Enter, `c` and Ctrl-C, the folder question, and no question under `CI`, on the built CLI. Runs in the integration job.                                                                                                                                         |
| Golden-corpus integration job                                                  | The CLI folder corpus slims real files end to end through the CLI on every pull request (`packages/cli/tests/integration`). It is also what exercises the PDF adapter on PRs that do not touch the PDF path.                                                                                                                         |

A separate performance test (`pnpm run test:perf`, `packages/cli/tests/perf`) exists for folder throughput; CI
does not run it. To run the CLI unit tests locally: `pnpm --filter onadiet test`.

## License

[Apache-2.0](./LICENSE) © Sharvil Kadam.
