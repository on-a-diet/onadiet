# Getting started

`onadiet` puts your files on a diet — it shrinks PDFs, images, and whole folders to fit under a size limit, on your machine, with no uploads, safe by default, and with an honest before/after receipt. This guide takes you from install to the everyday commands.

> **Status:** on npm (`v0.2.1`) — early (`0.x`), the API may still move.

## Table of contents

- [Mental model](#mental-model)
- [Install](#install)
- [The 60-second first run](#the-60-second-first-run)
- [Everyday commands](#everyday-commands)
- [`weigh` — why is this file fat?](#weigh--why-is-this-file-fat)
- [Diet plans (quality)](#diet-plans-quality)
- [Target sizes (goal weight)](#target-sizes-goal-weight)
- [Safety you can see](#safety-you-can-see)
- [Folders](#folders)
- [In code (the library)](#in-code-the-library)
- [In CI](#in-ci)
- [For an AI agent](#for-an-ai-agent)
- [Exit codes](#exit-codes)

## Mental model

Three names, one tool:

- **`diet`** — what you _type_. The command. (Same in every install method.)
- **`onadiet`** — what you _install_ (the unscoped npm package / Homebrew formula).
- **`@onadiet/*`** — the engine + adapters _under the hood_ (`@onadiet/core`, `@onadiet/pdf`, …) — you
  only touch these if you're calling it from code.

## Install

Pick one:

```bash
npm i -g onadiet            # global install; then just `diet …`
brew tap on-a-diet/tap      # one-time tap...
brew install onadiet        # ...then macOS / Linux via Homebrew
npx onadiet report.pdf      # zero-install, one-off run
```

In code instead of the terminal: `npm i @onadiet/core`.

Install from npm: `npm i -g onadiet` (or `npx onadiet`). To hack on onadiet itself, build from source — see the [root README](../../README.md).

## The 60-second first run

```bash
diet deck.pdf --to 6mb
```

```txt
slimmed deck.pdf: 9.0 MB → 5.8 MB (35.8% off, re-encoded 32 images: q85, q70, q70@50%, q80@50%, q70@70%, q80@85%, q85@50%, q70@85%) → deck-balanced-diet.pdf
```

It wrote a **new** file (`deck-balanced-diet.pdf`) and left your original alone. That's the default, always. (This is a
recorded run of the published 0.1.1 release on the 9 MB deck the README measures. Ask that deck for `--to 5mb` and
that release refuses honestly instead: the smallest it can reach while holding the `balanced` quality floor is
about 5.01 MB. From 0.3.0, releases also hold a [readability floor](./pdf.md#the-readability-floor) that keeps page
images at 150 ppi or more under `balanced`, which raises the smallest `balanced` result on this deck to about
5.7 MB.)

## Everyday commands

```bash
diet report.pdf                 # slim to a sensible default (the `balanced` plan)
diet report.pdf --to 5mb        # hit a "goal weight"  (--to / --under / --goal)
diet ./folder --to-total 25mb --out ./slim   # a whole folder under a budget

diet weigh report.pdf           # step on the scale — what's heavy? (no writes)
diet plan  report.pdf --to 5mb  # the diet plan — what it WOULD do (dry-run, no writes)
diet check ./public --max 2mb   # CI weigh-in — pass/fail, honest exit codes
diet checkup                    # is the kitchen stocked? (which engines/codecs are available)
```

For every command and flag, see the [CLI reference](./cli.md).

## `weigh` — why is this file fat?

```bash
diet weigh brochure.pdf
```

```txt
brochure.pdf   184 MB
  92%  embedded images (14 above 300 dpi)
   5%  duplicate font subsets
   3%  metadata + thumbnails
  → try:  diet brochure.pdf --to 20mb
```

`weigh` never writes anything — it just explains the weight and suggests a command.

## Diet plans (quality)

Pick intent, not raw quality flags. `--plan cleanse | balanced | lowcarb | keto | crash`:

```bash
diet passport.pdf --to 2mb --plan lowcarb   # visually-lossless (held to a quality floor)
diet photo.jpg --plan keto                  # aggressive
diet archive.pdf --plan cleanse             # lossless — flush junk only, zero visible change
```

| Plan                   | Means                                |
| ---------------------- | ------------------------------------ |
| `cleanse`              | lossless — junk only                 |
| `balanced` _(default)_ | meaningful slimming, low surprise    |
| `lowcarb`              | visually-lossless (perceptual floor) |
| `keto`                 | aggressive                           |
| `crash`                | tiny — you accept visible loss       |

## Target sizes (goal weight)

```bash
diet report.pdf --to 5mb          # a single file under 5 MB
diet report.pdf --under 5mb       # same thing (alias)
diet ./folder --to-total 25mb     # the whole folder under 25 MB
```

If it can't hit the target above the quality floor, it tells you the truth instead of wrecking the file:

```txt
scan.pdf   ✋ target not met
  5 MB infeasible without visible loss — the floor is 6.2 MB at plan=lowcarb
  → re-run with --plan keto to go smaller (accepts visible loss)
```

## Safety you can see

```bash
diet contract-signed.pdf --to 1mb
```

```txt
contract-signed.pdf   ✋ skipped
  reason: digital signature detected — slimming would invalidate it
  → re-run with --force to override (breaks the signature)
```

Other honest outcomes: _"kept original — already smaller than any candidate we tried"_ (skip-if-larger),
and everything writes to a temp file then atomic-renames, so a crash never leaves a half-written file.
Your originals are never overwritten — output always goes to a sibling `<name>-<plan>-diet.<ext>` (or the file you name with `-o`, or your `--out` directory). Run `diet` again with the same plan and the output already exists: at a terminal it asks whether to replace it, rename the new file or cancel; in a script, an agent or a CI job it stops (exit `4`); pass `-o <file>` to name the output yourself (see the [CLI guide](./cli.md#output-names-and-existing-outputs)).

## Folders

```bash
diet ./client-files --out ./client-files-slim          # folder in, slimmed folder out (structure kept)
diet ./photos --to-each 500kb --include "*.jpg,*.png"  # cap every matching image
diet ./public --exclude "**/vendor/**"                 # skip a subtree
diet ./client-files --to-total 25mb                    # the whole folder under a budget (uniform quality)
```

Unknown/non-target files are copied through untouched by default (so the output folder is complete), the
subfolder structure is preserved, and your originals are never overwritten (output is a new tree). Full
behaviour: [the folders guide](./folders.md). `--to-each` (per-file cap) is the everyday folder target;
`--to-total` (whole-folder budget) sweeps the diet plans and applies the gentlest one whose whole-folder
total fits — the budget picks the plan, so don't also pass `--plan`.

## In code (the library)

The engine is **pure — bytes in, bytes out** (`@onadiet/core` never touches the filesystem), so you do the I/O and drive a format adapter (`@onadiet/pdf` / `@onadiet/image` / `@onadiet/svg`):

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { pdfAdapter } from '@onadiet/pdf'
import { savedPercent } from '@onadiet/core'

const bytes = new Uint8Array(await readFile('report.pdf'))
const { outcome, output } = await pdfAdapter.slim(bytes, {
  plan: 'lowcarb',
  targetBytes: 5_000_000, // omit for plan-only (slim as far as the floor allows)
})

// `output` is non-null only when a genuinely smaller file was produced
if (output) await writeFile('report.small.pdf', output)

if (outcome.ok) {
  outcome.keptOriginal // true = nothing smaller was possible; original kept
  outcome.outputBytes // e.g. 4_700_000
  savedPercent(outcome.inputBytes, outcome.outputBytes) // e.g. 88.6
} else {
  outcome.reason // 'SIGNED_PDF' | 'TARGET_INFEASIBLE' | … (an OnadietErrorCode)
}

// analysis only — what does it weigh, and what's heavy?
const w = await pdfAdapter.weigh(bytes) // { bytes, causes: [{ label, bytes }, …] }
```

`outcome` is a discriminated union — `{ ok: true, … }` or `{ ok: false, reason: 'SIGNED_PDF' | 'TARGET_INFEASIBLE' | … }` — so you handle every case without try/catch guesswork.

For the full library surface, see the [API reference](./api-reference.md).

## In CI

```bash
diet check ./public --max 2mb --max-total 25mb --json
```

Exit `0` = under budget, `1` = over — so it gates a pipeline. `--json` prints a machine-readable report on
stdout, and an error is a JSON object on stdout too (without `--json`, errors go to stderr), so a build step can read
exactly what's over.

## For an AI agent

The same binary is the agent surface (via a Claude Code Skill — no separate server needed):

```txt
1. agent runs:  diet weigh big-deck.pdf --json     → sees the problem (size + causes)
2. agent runs:  diet big-deck.pdf --to 10mb --json → fixes it
3. agent reads the JSON receipt                     → reports the saving, or the honest "infeasible"
```

Deterministic, local, no upload, no account — everything an agent needs.

## Exit codes

`0` success · `1` budget/target failed (`check`) · `2` processing error · `3` invalid usage ·
`4` unsafe operation blocked (e.g. would break a signed PDF without `--force`).
