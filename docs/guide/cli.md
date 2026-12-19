# CLI guide

The `diet` command puts your files on a diet — it slims PDFs, images, and whole folders under a size limit, entirely on your machine and safe by default. New to onadiet? Start with the [getting-started guide](./getting-started.md).

## Table of contents

- [The command](#the-command)
- [Simple mode](#simple-mode)
- [Commands](#commands)
- [Help and version](#help-and-version)
- [Where messages go](#where-messages-go)
- [Diet plans](#diet-plans)
- [Targets](#targets)
- [Options](#options)
- [Output names and existing outputs](#output-names-and-existing-outputs)
- [Tab completion](#tab-completion)
- [Exit codes](#exit-codes)
- [Safety](#safety)
- [Examples](#examples)

## The command

The binary is `diet` (with an `onadiet` alias), installed from the `onadiet` package. `slim`, `weigh`, `plan`, `check` and `checkup` accept `--json`, which prints a stable machine-readable object on stdout (help, `--version` and `completion` print plain text), and errors go to stderr (with `--json`, the error object is on stdout too) — so `diet` drops cleanly into pipelines, CI, and scripts.

## Simple mode

```bash
diet <file|dir> [--to <size>] [--plan <plan>] [-o <file> | --out <folder>]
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
| `diet checkup`                | is the kitchen stocked? | Loads each engine package and says `ready` or `not available` (exit `2`) with why.    |
| `diet completion <zsh\|bash>` | the cheat sheet         | Print a tab-completion script for your shell (see [Tab completion](#tab-completion)). |
| `diet help [command]`         | the menu                | The same screen as `--help`, or as `<command> --help`.                                |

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

- `-o, --output <file>` — write the slimmed file to exactly this name (one file only; a usage error on a folder, and with `--out` together). An existing file there is replaced without asking, because you typed that exact name. `diet` still never writes over its input.
- `--out <folder>` — write results into `<folder>` instead of the default sibling `<name>-<plan>-diet.<ext>` (a file) or `<dir>-<plan>-diet/` (a folder); a file keeps its original name inside `<folder>`. A folder's structure is always preserved in the output tree. **Files in `<folder>` with the same names are not replaced silently:** a person at a terminal is asked, anyone else (a script, an agent, `--json`, a build server) stops with exit `4`. Choose an empty or new folder to avoid the question.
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
- `--json` — emit a stable JSON object on stdout, errors included (see [Where messages go](#where-messages-go)).

For tuning throughput on large folders, see the [performance guide](./performance.md).

## Help and version

```bash
diet --help
diet check --help
diet --version
```

`diet --help`, `diet -h` and bare `diet` print one screen of at most 80 columns: usage, the commands, the plans from least to most saving with what each means, then the options grouped as targets, `check` budgets, output, folders, and safety and speed, a few examples and a footer. Every option is on its own line. The screen is rendered from the same description of the CLI that the parser and tab completion use, so it lists exactly the options `diet` accepts.

`diet <command> --help` (`weigh`, `plan`, `check`, `checkup`, `completion` or `help`) prints that command's usage, only the options that apply to it, with every alias (`--to, --under, --goal`), and one example. `diet <file> --help` prints the main screen. `--help` wins over any other mistake on the line, so it always answers.

Headings are bold only when standard output is a terminal and the `NO_COLOR` environment variable is unset or empty; piped help is plain text.

`diet --version` (or `-v`) prints the version of the installed package, such as `0.3.0`, and exits `0`.

`diet help` and `diet help <command>` print the same screens as `--help` and `<command> --help`. `help`, like `weigh`, `plan`, `check`, `checkup` and `completion`, is a command word: slim a file with one of those names by writing the path, as in `diet ./help`.

## Where messages go

Standard output carries results; standard error carries the reason nothing was done.

| Message                                                                              | Stream                                 |
| ------------------------------------------------------------------------------------ | -------------------------------------- |
| A receipt, a `check` verdict, a folder report, `weigh`, `checkup`, help, a version   | standard output                        |
| A usage error, a processing error, a refused file, the already-exists stop, a cancel | standard error (standard output empty) |
| Any error with `--json`                                                              | standard output, as the JSON object    |
| The replace question                                                                 | standard error                         |

A usage error is short: the message and one line pointing at the help for the command you typed.

```text
$ diet check report.pdf
diet: check needs a budget: --max <size> (per file) or --max-total <size> (a folder)
Run diet check --help to see the options.
```

Because a failing `diet completion fish` leaves standard output empty, `source <(diet completion fish)` never runs text as shell code.

## Output names and existing outputs

The default name says which plan made the file, so runs with different plans sit side by side:

```text
input                         plan       output (beside the input)
report.pdf                    balanced   report-balanced-diet.pdf     (the default plan is named too)
report.pdf                    keto       report-keto-diet.pdf
photo.png  (becomes WebP)     keto       photo-keto-diet.webp         (the extension follows the real bytes)
photos/    (a folder)         lowcarb    photos-lowcarb-diet/         (files inside keep their names)
```

A target (`--to 5mb`) or `--fast` is not in the name: two runs that differ only in those use the same name. A folder slimmed with `--to-total` is named after the plan that fit the budget, such as `photos-keto-diet/`, so different budgets that choose different plans do not collide. `--out <folder>` keeps the original name inside `<folder>`, and `-o <file>` names the output exactly.

The model is three lines:

```text
diet a.pdf               -> a-balanced-diet.pdf   if it exists: a person is asked (r/n/C), a robot stops (exit 4)
diet a.pdf -o x.pdf      -> x.pdf                 replaced silently if it exists (never the input itself)
diet photos --out dir    -> dir/...               a same-named file already in dir: a person is asked, a robot stops
```

`diet` never writes over its input, and refuses (exit `4`) an output folder that is, is inside, or contains the input (`diet pics --out .` with a `pics/pics/` folder, for example). A name `diet` chose is never replaced silently:

```text
diet <file> [--plan P] [-o FILE | --out DIR]
  |
  v
slim in memory (nothing written yet)
  |
  |-- kept original / target infeasible / refused ----> nothing written, nothing asked
  v
destination
  |-- it is the input, or a folder holding it --------> refused, exit 4
  |-- it does not exist ------------------------------> write, exit 0
  `-- it exists
       |-- you named it with -o ----------------------> replace, exit 0
       |-- a person can answer -----------------------> ask (below)
       `-- no one to ask -----------------------------> stop: nothing written, exit 4
```

**Who is asked.** `diet` asks only when a person can answer: standard input and standard error are both terminals, `--json` is off and the `CI` environment variable is not set (set to anything but empty, `false` or `0`, it means a build server is running `diet`, even if a terminal is attached). The question is printed on standard error, so standard output stays clean for the receipt. Anyone else is never asked, so a script, CI job or agent never hangs and never loses a file it did not mean to replace: it stops instead, and an agent passes `-o <file>` to name the output or chooses another `--out`.

**One file.** The question comes after the slim, so it can show the new result, and only if something would be written. It is the same for the default name and for a same-named file inside `--out`:

```text
$ diet report.pdf --plan keto
report-keto-diet.pdf already exists (36 KB, today 09:41).
Replace it, rename the new file, or cancel? [r/n/C] n
New name [report-keto-diet-2.pdf]:
slimmed report.pdf: 448 KB → 36 KB (92% off, ...) → report-keto-diet-2.pdf
```

- `r` replaces the existing file (atomically, as always).
- `n` asks for a new name. Enter takes the suggestion, the first free `-2`, `-3`, … name. A typed name is relative to the output's folder unless it contains a path separator; `diet` asks again if the typed name exists or would put the input at risk.
- `c`, Enter at the first question, Ctrl-C or end of input cancels: nothing is written and the exit code is `4`.

**A folder** asks once, before slimming. For the default folder, whose name is known up front:

```text
$ diet photos --plan keto
/work/photos-keto-diet/ already exists (212 files).
Write into it (replacing files with the same names), rename the new folder, or cancel? [r/n/C]
```

`r` writes into the existing folder: files with the same names are replaced, other files are left. `n` asks for a new name (`photos-keto-diet-2`), and `c` cancels without slimming anything. With `--out <folder>`, the question is about the files that would be replaced:

```text
$ diet photos --out slim
slim already has 4 files with the same names as files diet would write (a.jpg, b.jpg, c.jpg and 1 more). Replace them, write to a new folder, or cancel? [r/n/C]
```

`n` suggests `slim-2`. A `--out` folder that has no same-named file is written into without a question. Because the question is asked from the input's names, a format switch (a PNG that becomes a WebP) can land on a file the answer did not cover; that file is skipped with the reason `already exists (not replaced)` unless you answered `r`. `--to-total` names its folder after the plan that fit, so it asks once after its plan sweep and before the first write (its sweeps never write); an infeasible budget asks nothing and writes nothing. Writing into an existing folder leaves its other files in place, so a `--to-total` fit describes the files written, not everything the folder then holds. `--timeout` measures slimming, not the wait for your answer.

**No one to ask.** `diet` stops: nothing is written, the exit code is `4` and the message names what to do:

```text
$ diet report.pdf --plan keto < /dev/null
diet: report-keto-diet.pdf already exists. Run diet at a terminal to choose, or pass -o <file> to name the output.
```

For the default folder the message is `<dir>/ already exists. Remove it, or choose another folder with --out.`; for a clash inside `--out` it names the folder, how many same-named files and the first few, then `Remove them, or choose another folder with --out.` With `--json` the error carries a typed reason:

```json
{
  "ok": false,
  "reason": "OUTPUT_EXISTS",
  "error": "report-keto-diet.pdf already exists. Run diet at a terminal to choose, or pass -o <file> to name the output.",
  "output": "report-keto-diet.pdf"
}
```

A success receipt's `output` is the file actually written, so a renamed output is visible there.

**`plan`** never writes or asks. It shows the name a real run would use, and when something is there, what the run would do:

```text
would slim report.pdf: 448 KB → 41 KB (90.8% off, ...) → report-keto-diet.pdf (exists; a real run would ask)
```

(`(exists; a real run would stop)` when no one can answer, `(… would replace it)` for `-o`, `(… would write into it)` for an `--out` folder with no clash.) `plan` refuses, with exit `4`, whatever the real run would refuse: an output that is the input, or a folder inside or around it.

For agents and scripts: choose the name with `-o <file>`, or put the output in a new folder with `--out`.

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

`diet completion` with no shell, or a shell other than `zsh` or `bash`, is a usage error (exit `3`, nothing on standard output) that names the valid shells. The script also covers the `onadiet` alias.

`completion` is a command word, like `weigh`: to slim a file or folder literally named `completion`, write the path (`diet ./completion`), which slims as usual.

The scripts are generated from the same description of the commands and options that the argument parser is tested against, so they list exactly the options `diet` accepts. Completion knows an option only for the commands it applies to, and recognizes the command when it is the first word.

## Exit codes

`diet` uses honest exit codes so scripts and CI can branch on the result. For the exhaustive breakdown with examples, see the [API reference](./api-reference.md).

| Code | Meaning                                                                                                                                                        |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success.                                                                                                                                                       |
| `1`  | Budget or target failed (a `check` gate, or an infeasible target).                                                                                             |
| `2`  | Processing error (including an aborted `--timeout`, a folder file that could not be read, staged or written, or `checkup` finding an engine that cannot load). |
| `3`  | Invalid usage.                                                                                                                                                 |
| `4`  | Unsafe operation blocked (a signed PDF without `--force`; an output that already exists and was not replaced; a cancelled question).                           |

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
