# CLI guide

The `diet` command puts your files on a diet — it slims PDFs, images, and whole folders under a size limit, entirely on your machine and safe by default. New to onadiet? Start with the [getting-started guide](./getting-started.md).

## Table of contents

- [The command](#the-command)
- [Simple mode](#simple-mode)
- [Commands](#commands)
- [Diet plans](#diet-plans)
- [Targets](#targets)
- [Options](#options)
- [Output names and existing outputs](#output-names-and-existing-outputs)
- [Tab completion](#tab-completion)
- [Exit codes](#exit-codes)
- [Safety](#safety)
- [Examples](#examples)

## The command

The binary is `diet` (with an `onadiet` alias), installed from the `onadiet` package. Every command accepts `--json`, which prints a stable machine-readable object on stdout and keeps logs on stderr — so `diet` drops cleanly into pipelines, CI, and scripts.

## Simple mode

```bash
diet <file|dir> [--to <size>] [--plan <plan>] [-o <file> | --out <dir>] [--if-exists replace|rename|stop]
```

Point `diet` at a file and it slims to a sensible default, writing a sibling that names the plan — for example `diet report.pdf` produces `report-balanced-diet.pdf`, and `diet report.pdf --plan keto` produces `report-keto-diet.pdf`. The original is never touched. See [Output names and existing outputs](#output-names-and-existing-outputs).

## Commands

The bare `diet <path>` is the hero command; the sub-verbs cover everything around it.

| Command                       | On the scale            | What it does                                                                          |
| ----------------------------- | ----------------------- | ------------------------------------------------------------------------------------- |
| `diet <path>`                 | put it on a diet        | Slim a file or a folder (default plan: `balanced`).                                   |
| `diet weigh <path>`           | step on the scale       | Analyze only — a file's breakdown, or a folder's size overview.                       |
| `diet plan <path>`            | the meal plan           | Dry-run — what it _would_ do, with no writes.                                         |
| `diet check <path>`           | weigh-in                | CI gate: pass/fail a budget (`--max`, `--max-total`) with honest exit codes.          |
| `diet checkup`                | is the kitchen stocked? | Environment check — which engines/codecs are available.                               |
| `diet completion <zsh\|bash>` | the cheat sheet         | Print a tab-completion script for your shell (see [Tab completion](#tab-completion)). |

## Diet plans

`--plan` picks how hard to squeeze, from lossless to smallest-possible. The default is `balanced`.

```bash
diet report.pdf --plan lowcarb
```

| Plan                   | Quality           | In one line                                                |
| ---------------------- | ----------------- | ---------------------------------------------------------- |
| `cleanse`              | lossless          | Flush the junk only — zero quality loss.                   |
| `balanced` _(default)_ | sensible          | Meaningful slimming, low surprise.                         |
| `lowcarb`              | visually-lossless | Trim what the eye won't miss (held to a perceptual floor). |
| `keto`                 | aggressive        | Cut hard (stronger downsample / format switches).          |
| `crash`                | tiny              | Smallest possible; you accept visible loss.                |

## Targets

Slim toward a goal size with the `--to*` family; the `check` gate uses the `--max*` family. They share one consistent vocabulary — the slim verbs aim for a target, `check` fails a budget.

| Flag                 | Applies to | Means                                                        |
| -------------------- | ---------- | ------------------------------------------------------------ |
| `--to <size>`        | one file   | Slim this file under `<size>` (aliases `--under`, `--goal`). |
| `--to-each <size>`   | a folder   | Cap **every** recognized file at `<size>` (per-file).        |
| `--to-total <size>`  | a folder   | Slim the **whole folder** under `<size>` (uniform quality).  |
| `--max <size>`       | `check`    | Fail if **any** file exceeds `<size>` (no writes).           |
| `--max-total <size>` | `check`    | Fail if the **folder total** exceeds `<size>` (no writes).   |

Sizes accept forms like `5mb`, `500kb`, and `2.5mb`. Using `--to` on a directory (or `--to-each` / `--to-total` on a single file) is a usage error that names the right flag. If a target can't be met above the quality floor, `diet` tells you honestly — for example, "5 MB infeasible without visible loss; floor is 6.2 MB" — rather than returning a garbage result.

For folder-specific behavior, see the [folders guide](./folders.md).

## Options

The slim/analyze verbs share a common set of options. The highlights below cover the everyday flags; for the complete table with arguments and defaults, see the [API reference](./api-reference.md).

**Output and writing**

- `-o, --output <file>` — write the slimmed file to exactly this name (one file only; a usage error on a folder, and with `--out` together). An existing file there is replaced without asking.
- `--out <dir>` — write results into `<dir>` instead of the default sibling `<name>-<plan>-diet.<ext>` (a file) or `<dir>-<plan>-diet/` (a folder); a file keeps its original name inside `<dir>`. A folder's structure is always preserved in the output tree. Files in `<dir>` with the same names are replaced without asking.
- `--if-exists <replace|rename|stop>` — what to do when the _default_ output already exists (below). Not used when you named the destination with `-o` or `--out`.
- `--format <keep|auto|jpeg|png|webp|avif>` — output format for images (default `keep`; `auto` may switch to a smaller format such as WebP/AVIF when it measurably wins). Ignored for PDFs.

**Selecting files (folders)**

- `--include <globs>` / `--exclude <globs>` — only, or skip, files matching the globs.
- `--copy-unknown` / `--no-copy-unknown` — copy (default) or skip unrecognized files.

**Performance and limits**

- `--concurrency <n>` / `--jobs <n>` — folder parallelism; default `min(cores−1, 8)`, `1` runs sequentially, `auto` is the default.
- `--fast` — a fixed-quality fast path: encode once at the plan's nominal quality and skip the size search. This is the biggest per-call latency win, trading the deeper savings of the full search. It also forgoes the lossless→JPEG recode tier, so a losslessly-stored PDF photo may honestly show no savings. It can't be combined with a byte target.
- `--timeout <ms>` — abort a slim/plan that runs longer than `<ms>`. A single file writes nothing; a folder stops early and marks the unprocessed files `aborted` in the manifest. Either way it exits `2`.
- `--max-input <size>` — skip or refuse any input larger than `<size>`. This is a fail-fast memory guard, checked by `stat` before the file is read: folder mode skips the file with a reason, a single file exits with an error, and `check` ignores it.

**Safety and output**

- `--force` / `--allow-signed` — proceed on a signed PDF even though doing so invalidates the signature (blocked by default; exit `4`). `--force` also drops the quality floors: the SSIM floor goes to `0` and a PDF's readability floor is lifted.
- `--json` — emit a stable JSON object on stdout (logs stay on stderr).

For tuning throughput on large folders, see the [performance guide](./performance.md).

## Output names and existing outputs

The default name says which plan made the file, so runs with different plans sit side by side:

```text
input                         plan       output (beside the input)
report.pdf                    balanced   report-balanced-diet.pdf     (the default plan is named too)
report.pdf                    keto       report-keto-diet.pdf
photo.png  (becomes WebP)     keto       photo-keto-diet.webp         (the extension follows the real bytes)
photos/    (a folder)         lowcarb    photos-lowcarb-diet/         (files inside keep their names)
```

A target (`--to 5mb`) or `--fast` is not in the name: two runs that differ only in those use the same name. A folder slimmed with `--to-total` picks its plan while it runs, so its default name says `total` instead: `photos-total-diet/`. `--out <dir>` keeps the original name inside `<dir>`, and `-o <file>` names the output exactly.

A name you chose (`-o`, `--out`) is replaced without asking, and `diet` never writes over its input (exit `4`). A name `diet` chose is never replaced silently:

```text
diet <file> [--plan P] [-o FILE | --out DIR] [--if-exists replace|rename|stop]
  |
  v
slim in memory (nothing written yet)
  |
  |-- kept original / target infeasible / refused ----> nothing written, nothing asked
  v
destination
  |-- it is the input itself -------------------------> refused, exit 4
  |-- it does not exist ------------------------------> write, exit 0
  `-- it exists
       |-- you named it (-o or --out) ----------------> replace, exit 0
       |-- --if-exists replace | rename | stop -------> that answer, without asking
       |-- a person at a terminal --------------------> ask (below)
       `-- no one to ask -----------------------------> stop: nothing written, exit 4
```

**Who is asked.** `diet` asks only when a person can answer: standard input and standard error are both terminals and `--json` is off. The question is printed on standard error, so standard output stays clean for the receipt. A script, CI job or agent is never asked, so it never hangs and never loses a file it did not mean to replace.

**One file.** The question comes after the slim, so it can show the new result, and only if something would be written:

```text
$ diet report.pdf --plan keto
report-keto-diet.pdf already exists (36 KB, today 09:41).
Replace it, rename the new file, or cancel? [r/n/C] n
New name [report-keto-diet-2.pdf]:
slimmed report.pdf: 448 KB → 36 KB (92% off, ...) → report-keto-diet-2.pdf
```

- `r` replaces the existing file (atomically, as always).
- `n` asks for a new name. Enter takes the suggestion, the first free `-2`, `-3`, … name. A typed name is relative to the output's folder unless it contains a path separator; `diet` asks again if the typed name exists or is the input.
- `c`, Enter at the first question, Ctrl-C or end of input cancels: nothing is written and the exit code is `4`.

**A folder** asks once, before slimming (the folder's name is known up front):

```text
$ diet photos --plan keto
/work/photos-keto-diet/ already exists (212 files).
Write into it (replacing files with the same names), rename the new folder, or cancel? [r/n/C]
```

`r` writes into the existing folder: files with the same names are replaced, other files are left. `n` asks for a new name (`photos-keto-diet-2`), and `c` cancels without slimming anything. `--to-total` asks once, before its first sweep; its sweeps never write.

**No one to ask.** Without `--if-exists`, `diet` stops: nothing is written, the exit code is `4` and the message says how to go on:

```text
$ diet report.pdf --plan keto < /dev/null
diet: report-keto-diet.pdf already exists. Add --if-exists replace or --if-exists rename, or -o <file> to choose a name.
```

For a folder the message has no `-o` part. With `--json` the error carries a typed reason:

```json
{
  "ok": false,
  "reason": "OUTPUT_EXISTS",
  "error": "report-keto-diet.pdf already exists. Add --if-exists replace or --if-exists rename, or -o <file> to choose a name.",
  "output": "report-keto-diet.pdf"
}
```

**`--if-exists`** answers without asking: `replace` overwrites the file (or writes into the folder), `rename` writes the first free `-2`, `-3`, … name, `stop` writes nothing and exits `4`. A success receipt's `output` is the file actually written, so a renamed output is visible there.

**`plan`** never writes or asks. It shows the name a real run would use, and when that exists, what the run would do:

```text
would slim report.pdf: 448 KB → 41 KB (90.8% off, ...) → report-keto-diet.pdf (exists; a real run would ask)
```

(`(exists; a real run would stop)` when no one can answer, `(… would replace it)` or `(… would write report-keto-diet-2.pdf)` with `--if-exists`.) With `--out` or `-o`, `plan` shows that destination.

For agents and scripts: choose the name with `-o <file>`, pass `--if-exists rename` to keep both files, or `--if-exists replace` only when replacing is intended.

## Tab completion

`diet completion zsh` and `diet completion bash` print a completion script to stdout (exit `0`). It completes the commands as the first word, the options for the command you are typing (zsh also shows a short description of each), the values of `--plan` and `--format`, and file and folder paths. Sizes such as `--to` are left for you to type. Nothing is installed for you and no dotfile is touched; you add one line yourself.

zsh, for the current shell (put both lines in `~/.zshrc` to keep them). Completion must be enabled first; macOS's default zsh setup does not enable it, and without it the `source` line prints a hint and exits 1:

```bash
autoload -Uz compinit && compinit
```

```bash
source <(diet completion zsh)
```

Or save it once as a completion file on your `fpath`, here a folder you create:

```bash
mkdir -p ~/.zfunc
diet completion zsh > ~/.zfunc/_diet
```

A saved file does not follow upgrades: run the two lines above again after you upgrade diet, because new or changed options are not in the old file.

That folder must be on `fpath` before `compinit` runs, so `~/.zshrc` needs these two lines in that order:

```bash
fpath=(~/.zfunc $fpath)
autoload -Uz compinit && compinit
```

bash, for the current shell (put it in `~/.bashrc` to keep it):

```bash
eval "$(diet completion bash)"
```

`diet completion` with no shell, or a shell other than `zsh` or `bash`, is a usage error (exit `3`) that names the valid shells. The script also covers the `onadiet` alias.

`completion` is a command word, like `weigh`: to slim a file or folder literally named `completion`, write the path (`diet ./completion`), which slims as usual.

The scripts are generated from the same description of the commands and options that the argument parser is tested against, so they list exactly the options `diet` accepts. Completion knows an option only for the commands it applies to, and recognizes the command when it is the first word.

## Exit codes

`diet` uses honest exit codes so scripts and CI can branch on the result. For the exhaustive breakdown with examples, see the [API reference](./api-reference.md).

| Code | Meaning                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `0`  | Success.                                                                                                                             |
| `1`  | Budget or target failed (a `check` gate, or an infeasible target).                                                                   |
| `2`  | Processing error (including an aborted `--timeout`, or a folder file that could not be read, staged or written).                     |
| `3`  | Invalid usage.                                                                                                                       |
| `4`  | Unsafe operation blocked (a signed PDF without `--force`; an output that already exists and was not replaced; a cancelled question). |

## Safety

`diet` is safe by default:

- **The original is never touched.** Output goes to a sibling `<name>-<plan>-diet.<ext>` (or the file you named with `-o`, or your `--out` directory); onadiet never rewrites a file in place and never writes over its input.
- **A result that isn't smaller is discarded.** If nothing beats the input, onadiet keeps the original rather than writing a bigger file.
- **Targets are honest.** If a goal size can't be met above the quality floor, `diet` says so instead of returning a degraded file.
- **Signed PDFs are guarded.** An operation that would break a signed PDF is blocked (exit `4`) unless you pass `--force`. See the [PDF guide](./pdf.md).

## Examples

```bash
diet passport.pdf --to 2mb --plan lowcarb        # hit an upload limit, held to a quality floor
diet ./photos --to-each 500kb --out ./slim       # folder: cap every file, structure preserved
diet ./client-files --to-total 25mb --out ./slim # folder: whole tree under a budget (uniform quality)
diet weigh brochure.pdf                          # "184 MB — 92% embedded images, 14 over 300dpi"
diet plan invoice.pdf --to 5mb --json            # what it'd do, machine-readable, no writes
diet check ./public --max 2mb --max-total 25mb   # CI gate
diet logo.png --format auto                      # let onadiet pick the smallest image format
```
