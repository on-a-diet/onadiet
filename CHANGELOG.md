# Changelog

All notable, user-facing changes to onadiet are recorded here, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form. Every package (`onadiet`, `@onadiet/core`,
`@onadiet/image`, `@onadiet/pdf` and `@onadiet/svg`) is released together at one version. Changes land under
**[Unreleased]** and are cut into a version on release. The per-package `CHANGELOG.md` files under `packages/` are
frozen history up to 0.1.1; new entries go here.

## [Unreleased]

### Fixed

- **`@onadiet/core`, `onadiet`:** an `--include` or `--exclude` pattern with many `*` no longer slows a folder run
  down on long names: `*a*a*a*a` against a 401-character name took about 2 seconds, and twice as long a name about 31
  seconds; matching now takes time in proportion to the name and the pattern, under a millisecond for that case. A
  `**` now also matches a line break inside a file name, as it matches any other character.

### Security

- **`@onadiet/svg`, `onadiet`:** the repository now resolves `css-what` 8.1.0 for svgo, which fixes GHSA-2xp8-p559-r942
  (parsing a deeply nested selector overflowed the call stack), GHSA-9j36-46c5-8qff (serializing one did) and
  GHSA-4x64-245j-54h4 (the serializer re-emitted raw CSS structural delimiters), all moderate. This covers the
  repository's tests, builds and release audit only. A person who installs `onadiet` or `@onadiet/svg` from npm still
  gets the `css-what` 7 that svgo 4.1.0 asks for, because npm resolves svgo's own ranges; it takes a new svgo release.
  In probes of `<style>` selectors nested up to 30,000 levels, the overflow was never reached through svgo: with the
  balanced plan, selectors nested about 900 to 2,000 levels deep are refused as unsupported input, and deeper ones are
  passed over before `css-what` sees them.

## [0.3.0] — 2026-12-19

### Added

- **`onadiet`:** a readable `diet --help`, rendered from the same description of the CLI as the parser and tab
  completion, so it cannot drift from them. Bare `diet`, `-h` and `--help` print a screen of at most 80 columns,
  grouped into usage, commands, plans (from least to most saving, each with its meaning, and a `--plan <plan>` line
  naming the default, `balanced`), targets, check budgets, output, folders, safety and speed, examples and a footer.
  A description too long for its line wraps onto an aligned line below, and the flags that can surprise say so: `-o`
  replaces the file if it exists (never the input), `--force` breaks a signed PDF's signature and drops the quality
  floors, `--timeout` is one limit for the whole run, `--max-input` skips a larger file in a folder and refuses it
  alone, `--format` says what `keep` and `auto` do, and `--include` and `--exclude` take comma-separated globs.
  `diet <command> --help` (`weigh`, `plan`, `check`, `checkup`, `completion`, `help`) prints that command's usage,
  only the options that apply to it with all their aliases, and one example; `diet check` shows that it needs
  `--max <size>` or `--max-total <size>`. `diet <file> --help` prints the main screen, and so do `diet help` and
  `diet help <command>` for the screens of `<command> --help`. Headings are bold only when standard output is a
  terminal and `NO_COLOR` is unset or empty. `-v, --version` prints the package version and exits 0 (it was a usage
  error). Help, version, completion and usage errors no longer load the PDF, image and SVG engines, so they
  answer in about 0.05 s instead of about 0.3 s (measured: `diet --version` on one machine). A reader that closes
  early (`diet --help | head -1`) no longer makes `diet` print a `write EPIPE` stack trace; its exit code is kept.
  `--plan` with nothing after it says it needs a value, and the plans in that message come in the same order as in
  help.

- **`onadiet`:** `-o, --output <file>` names the single-file output exactly and replaces it if it exists (a usage
  error on a folder, and with `--out` together). The default output (`report-balanced-diet.pdf`, or a same-named
  file inside `--out`) is never replaced silently: a person at a terminal is asked `Replace it, rename the new
  file, or cancel? [r/n/C]` (`n` offers a typed or suggested new name); a script, an agent, `--json` or a build
  server (the `CI` environment variable set to anything but empty, `false` or `0`) is never asked and stops instead.
  A folder asks once, before slimming: about the default folder `photos-balanced-diet/` when it exists, or, for
  `--out <folder>`, about the files in `<folder>` with the same names as files diet would write (`n` suggests
  `<folder>-2`).
  A format switch that later lands on an existing file the answer did not cover is skipped, never replaced. The
  question is on standard error, and so are the stop and cancel messages (exit `4`). With
  `--json` the error gains `"reason": "OUTPUT_EXISTS"` and the `output` path, and a success receipt's `output` is
  the file actually written. `diet plan` shows the name a real run would write and what it would do when something
  is there (`ask`, `stop`, `replace it`, `write into it`), and refuses what a real run refuses. The `--timeout`
  clock does not run while a question waits for an answer. `-o` and `--out` apply to `slim` and `plan`, and tab
  completion offers files for `-o`.
- **`onadiet`:** shell tab completion. `diet completion zsh` and `diet completion bash` print a completion script that
  completes the commands, the options for the command being typed, the `--plan` and `--format` values, and paths. A
  missing or unknown shell is a usage error (exit 3) that names the valid shells. `completion` is now a command word,
  so slim a file named `completion` with `diet ./completion`; `help` is a command word too, so use `diet ./help`
  for a file named `help`, and tab completion offers `help` as a first word. The scripts are generated from one
  declarative description of the CLI that a test keeps in step with the argument parser. For library users,
  `COMMANDS` and the `Command` type now include `'completion'` and `'help'`, so an exhaustive `switch` over
  `Command` needs a new case for each.
- **`onadiet`, `@onadiet/pdf`, `@onadiet/core`:** a readability floor for PDF page images. The lossy plans never
  downscale a page image below a minimum effective resolution, measured at the size the image is drawn on the page:
  `lowcarb` 200 ppi, `balanced` 150, `keto` 120 (`cleanse` and `crash` have none), so small print stays legible. An
  image whose placement cannot be measured is re-encoded at full size only. The receipt and `--json` gain a
  `readability` summary: the plan's minimum, the lowest image resolution after slimming, and how many placements
  were assumed. `@onadiet/core` adds `readabilityFloor`, `ImageLever.ppi`, `SlimConstraints.minPpi` and the
  `ReadabilityReport` type. Measuring placements is cancellable: `--timeout` and `AbortSignal` take effect during
  it, not only between encodes.

### Changed

- **`onadiet` (breaking for scripts and embedders):** error messages go to standard error and standard output stays
  empty: usage errors, processing errors, a refusal to slim a file (a signed PDF, an infeasible target), the
  already-exists stop and a cancelled question. Before, every message was on standard output. **A script that reads
  a message from standard output** (`msg=$(diet report.pdf)`, `diet report.pdf | grep refused`) must now read
  standard error: add `2>&1` to get both streams as before, or `2>errors.txt` to keep the messages apart. A script
  that tests the exit code, or reads a receipt or `check` verdict, needs no change, because the exit codes are the
  same and a report (a receipt, a `check` verdict, a folder manifest) is still on standard output. With `--json` the
  error object is on standard output, since it is the machine-readable result, so a script that parses JSON reads
  the same stream. A usage error used to print the message and then the whole help screen; it is now the message
  plus one line, `Run diet --help to see the options.` (or `Run diet <command> --help to see the options.`), so a
  script that wanted the usage text runs `diet --help`. With `--json` a usage error is a JSON object like any other
  error. `diet completion fish` exits 3 with nothing on standard output, so `source <(diet completion fish)` can
  never run text as shell code. For library users, `run` resolves to `{ code, output, errorOutput }`: write
  `output` to standard output and `errorOutput` to standard error (the `diet` binary does), and `run` takes an
  optional third argument, the loader `diet checkup` uses for each engine package. `HELP` is removed (the screens
  come from the spec), `Parsed` gains `{ kind: 'version' }`, `help` carries the command and `usage-error` carries
  `command` and `json`.

- **`onadiet` (breaking below 1.0):** the default output name now carries the plan, always: `report.pdf` becomes
  `report-balanced-diet.pdf` (was `report.diet.pdf`), `--plan keto` gives `report-keto-diet.pdf`, an image that
  switches format gives `photo-keto-diet.webp`, and a folder `photos` becomes `photos-keto-diet/` (was
  `photos.diet/`); a folder slimmed with `--to-total` is named after the plan that fit the budget, such as
  `photos-keto-diet/`. `--out <folder>` still keeps the original name. An existing default output is no longer
  replaced silently, and neither is a same-named file in an existing `--out` folder: a script that re-ran `diet` and
  relied on the silent replace now exits `4` and must pass `-o <file>` to name the output or choose another `--out`.
  `diet` still never writes over its input.
- **`onadiet` library (breaking for embedders below 1.0):** `CliPorts` gains required members `interactive`,
  `stdoutIsTerminal`, `env`, `ask`, `stat` and `realPath`, so a custom implementation passed to `run` must supply
  them (`nodePorts` does). `PathStat` is exported.
- **`onadiet`:** `diet checkup` now loads each engine package (PDF, image, SVG) and reports it `ready`, or
  `not available: <why>` when it cannot load; any engine that is not available makes it exit `2` (it used to print
  `ready` without trying, and exit `0`), and `--json` carries the same statuses with `ok: false`. A script that
  gates on `diet checkup` now fails when a codec such as `sharp` is broken, which is the point. Ghostscript is still
  listed as `not used yet`.
- **`onadiet`, `@onadiet/pdf` (breaking for size targets):** PDFs whose images were being taken below those resolutions
  now save less. On the repository's 9 MB test deck, `balanced` saves about 37% (was about 47%), `lowcarb` about 6%
  (was about 10%) and `keto` about 48% (was about 59%); `crash` is unchanged at about 64%. So a `--to` or `--to-each`
  target that a plan reached before can now be refused: one file exits `1` with nothing written, and a folder run
  copies that file through and flags it. `--to-total` may pick a stronger plan to fit. To go smaller, use
  `--plan keto` or `--plan crash`, raise the target, or pass `--force`, which lifts the readability floor as well as
  the quality floor. The error names the floors that blocked the target.
- **`@onadiet/pdf`:** a JPEG whose `/Width` or `/Height` disagrees with its own pixels is left untouched on every
  plan.

### Fixed

- **`onadiet`:** `--out <folder>` for one file creates the folder when it does not exist, as a folder run does. It
  failed with `cannot write` before.
- **`onadiet`:** a folder run whose output folder contains the input (`diet pics --out .` with a `pics/pics/`
  folder present) wrote over the input's own files. It is now refused with exit `4`, like an output inside the input.
- **`onadiet`:** the checks that keep an output away from the input now look where a path really leads, through
  symlinked parent folders, so `--out link/out` with `link` pointing at the input is refused; and a folder whose name
  merely starts with `..` (such as `..out`) is treated as the folder it is, not as a way out of the input.

## [0.2.1] — 2026-12-09

### Security

- **`@onadiet/pdf`, `onadiet`:** a crafted PDF whose page tree or form-field tree lists the same child many times
  could stall a slim for minutes or crash it out of memory, from a file a few kilobytes long. Saving no longer counts
  pages, so a PDF with no pages is no longer given a blank one, and the signature check visits each form field once.

## [0.2.0] — 2026-12-09

### Added

- **`onadiet`, `@onadiet/pdf`:** scanned PDFs whose page images use an ICC-based RGB or gray colour space are now slimmed (CMYK is still left alone).

### Changed

- Releases are now published from a pushed version tag, with npm provenance.
- **`onadiet`:** `diet plan --json` reports `"action": "plan"` on kept and failed outcomes; it used to say `"slim"`.
- **`onadiet`, `@onadiet/image`:** receipt wording changed: the refusal to overwrite the original now says why and
  suggests another `--out`, and the animated-image and `cleanse` messages no longer name a release.
- **`onadiet`:** `--to-total` now applies the gentlest plan that fits, so it may apply `lowcarb` where it used to apply
  `balanced`.
- **`@onadiet/svg`, `@onadiet/image`:** library callers now get typed failures for invalid requests.
  `svgAdapter.slim` returns an `UNKNOWN_PLAN` failure instead of throwing, and both adapters return `INVALID_SIZE` for an
  invalid byte target (the image adapter also for an invalid floor), where the image adapter used to say
  `UNSUPPORTED_INPUT` and the SVG adapter `TARGET_INFEASIBLE`.
- **`onadiet`, `@onadiet/core`:** folder runs (`diet <dir>`, `diet plan <dir>`, `--to-each`, `--to-total`) exit 2 when a file or a folder cannot be read, staged or written; the JSON report gains `totals.failed` and a per-file `failed` flag, and `ok` is false when any file failed.
- **`@onadiet/image`, `@onadiet/pdf`, `onadiet`:** sharp 0.35 tunes lossy AVIF with a different metric, so a few
  results move. Measured on the repository's image corpus with the corpus test's own SSIM: the sample photo under
  `keto` is now a 38 KB AVIF at SSIM 0.803 (about 91% smaller) where it was a 49 KB WebP at 0.814 (about 88%);
  the flat graphic under `balanced --format auto` is now a 9 KB WebP at SSIM 0.981 where it was an 8 KB AVIF at
  0.982; the card under `keto` holds SSIM 0.968, where it held 0.969. `crash` on the photo is about 99% smaller.
  JPEG and PNG outputs that stay in their own format are unchanged, and every plan still holds its floor.
- **`@onadiet/svg`, `onadiet`:** svgo 4.1 changes how `removeScripts` treats executable links in SVG (see Security).

### Fixed

- **`@onadiet/pdf`, `onadiet`:** JPEG images whose filter is written as a one-element array, `/Filter [ /DCTDecode ]`,
  are now slimmed instead of skipped; images with real decode parameters are still left untouched. A kept-original
  receipt now says why.
- **`@onadiet/pdf`:** images whose JPEG data carries its own colour profile are no longer colour-shifted when slimmed, and CMYK JPEG data mislabelled as gray or RGB is left untouched instead of being re-encoded.

### Security

- **`@onadiet/image`, `@onadiet/pdf`, `onadiet`:** sharp 0.34.5 is replaced by 0.35.6, which carries the libvips,
  libheif and librsvg fixes for GHSA-f88m-g3jw-g9cj (fixed in 0.35.0), GHSA-rgj7-g3m4-5g8c (0.35.4) and
  GHSA-wq5f-xc86-pv6w (0.35.5), all high severity.
- **`@onadiet/svg`, `onadiet`:** svgo 4.0.2 is replaced by 4.1.0, which fixes GHSA-w27v-7q3p-w38r (high:
  `removeScripts` let executable links through namespace and control-character bypasses) and GHSA-4vpr-x523-8j87
  (moderate: `removeScripts` incompletely sanitised executable HTML in `foreignObject`).
- **`@onadiet/svg`, `onadiet`:** the `source-map-js` that svgo reaches through `csso` and `css-tree` moves from
  1.2.1 to 1.3.0, which fixes GHSA-68fv-2mgg-jv7q (high: an event-loop denial of service through indexed
  source-map section offsets).
- **`@onadiet/core`, `onadiet`:** `parseSize` no longer takes quadratic time on an invalid size padded with a long
  run of whitespace, where 100,000 spaces took about 8 seconds; it now parses in linear time, and every valid size
  parses as before. A program that passed untrusted text to `parseSize` could be stalled by such input.
- **`@onadiet/svg`, `onadiet`:** reading an SVG's root tag no longer takes quadratic time on a file holding a long run
  of unclosed `<svg` tags, where 200 KB took about 5 seconds; it now takes two linear scans, and every SVG reads as
  before. Weighing or slimming an untrusted SVG could be stalled by such a file.

## [0.1.1] — 2026-07-21

### Changed

- Documentation only: the package READMEs now reflect the public npm release. No code changed; this patch exists to
  refresh the npm package pages. Published by hand, without provenance.

## [0.1.0] — 2026-07-21

### Added

- The first coordinated public release: every published package at `0.1.0`, published by hand, without provenance.
- **`onadiet`**, **`@onadiet/core`**: `--max-input` skips or refuses oversized files, with a stat-only check, and
  folder mode streams outputs to disk so memory stays bounded on large trees.
- **`onadiet`**, **`@onadiet/core`**: `--timeout` and an `AbortSignal` on a slim request cancel it cleanly, with an
  honest `ABORTED` outcome and no partial write.
- **`onadiet`**, **`@onadiet/core`**, **`@onadiet/image`**, **`@onadiet/pdf`**: an opt-in `--fast` path encodes each
  image once at a fixed quality.
- **`onadiet`**, **`@onadiet/image`**: under `--format auto`, the per-format search runs concurrently.

The per-package changelogs, [`packages/cli`](packages/cli/CHANGELOG.md), [`packages/core`](packages/core/CHANGELOG.md),
[`packages/image`](packages/image/CHANGELOG.md), [`packages/pdf`](packages/pdf/CHANGELOG.md) and
[`packages/svg`](packages/svg/CHANGELOG.md), hold the detail.
