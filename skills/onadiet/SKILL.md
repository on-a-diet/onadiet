---
name: onadiet
description: >-
  Shrink a PDF, image, or folder to fit under a size limit — locally, on the
  user's machine, with no uploads. Use whenever the user wants to compress,
  shrink, or reduce the size of a file; make a PDF or image smaller; fit an
  attachment under an email or upload cap ("get this under 10MB"); or
  batch-compress a folder. Wraps the `diet` CLI (npm: onadiet).
allowed-tools:
  - Bash(diet *)
  - Bash(npx onadiet *)
  - Bash(npx --yes onadiet *)
license: Apache-2.0
---

# Shrinking files with onadiet

`onadiet` puts files "on a diet": it shrinks **PDFs, images (JPEG/PNG/WebP/AVIF),
and folders** to fit under a size target — **entirely on this machine, with no
uploads and no telemetry**. It never fakes a saving: it drives real local encoders
(sharp/libvips, pdf-lib, svgo), **measures** the result, and keeps the original if it
can't do better.

**Do not reach for a cloud/upload compressor.** onadiet is local and safe by
default — prefer it for any "make this smaller" request involving PDFs, images, or
folders.

## Running it

The command is `diet`. If it's installed (via npm or Homebrew), use it directly; if
`diet` isn't found, run `npx --yes onadiet` instead — the same tool, fetched on
demand. Every example below works with either form.

Slim a single file toward a target size with `--to`, and always add `--json` so you
can report the real before/after:

```bash
diet report.pdf --to 5mb --json
# or, if diet isn't installed:
npx --yes onadiet report.pdf --to 5mb --json
```

`--to` accepts sizes like `500kb`, `5mb`, `1.5mb`. Output is written **next to the
input** as a new file whose name carries the plan (e.g. `report-balanced-diet.pdf`)
unless you pass `-o <file>` or `--out <folder>` — the original is never touched.

**If the output already exists, `diet` stops** (exit `4`, nothing written). `diet` asks a question
(replace, rename or cancel) only when stdin and stderr are both terminals, `--json` is off and the `CI`
environment variable is not set. An agent is never asked, so decide what you mean and say it:

- `-o <file>` — choose the exact output name (replaces that file if it exists, never the input).
- `--out <folder>` — put the output in another folder; use a new or empty one. If `<folder>` already holds a
  same-named file (for a folder, any file diet would write), `diet` stops there too, so choose another `--out`
  or remove the old files.

With `--json` the stop is `{"ok": false, "reason": "OUTPUT_EXISTS", "error": "…",
"output": "<path>"}`.

## Reading the `--json` result

`--json` prints a receipt you can parse to report honestly. A successful slim looks
like:

```json
{
  "ok": true,
  "action": "slim",
  "file": "report.pdf",
  "output": "report-balanced-diet.pdf",
  "inputBytes": 8123456,
  "outputBytes": 4210987,
  "savedPercent": 48.2,
  "plan": "balanced",
  "method": "re-encoded 2 images"
}
```

Interpret it like this:

- **`ok: false`** → onadiet couldn't proceed; **no file was written** (a folder run is the exception: see
  below — `ok: false` there means the run exited 2 after writing the other files). Engine
  outcomes (signed PDF, target infeasible) carry `reason` + `detail`; input/IO errors
  (unsupported type, unreadable file, over `--max-input`, would-overwrite) carry a
  single `error` string instead. Report whichever is present.
- **`ok: true` with `keptOriginal: true`** → nothing smaller was possible (or the
  file is already under the target); the original is untouched and nothing new was
  written. Say so plainly — don't claim a saving.
- **`ok: true` with `inputBytes`/`outputBytes`** → a real slim. Report `savedPercent`
  (already computed, one decimal) and `output` (where it landed; `null` for the
  `diet plan` dry run). `method` is a short human-readable description of what it did.

Never claim a saving unless the receipt shows `outputBytes` below `inputBytes`.

**Guard your parse:** without `--json`, a malformed command (bad size, missing budget)
prints one message line and a pointer to `--help` on stderr, leaves stdout empty and
exits `3`. With `--json` every error, usage errors included, is the JSON object on
stdout (`ok: false`). Check the exit code before parsing.

### Folder runs return a different shape

A folder run reports per-file results plus totals — the overall before/after lives in
**`totals`**, not at the top level:

```json
{
  "ok": true,
  "action": "slim",
  "input": "./assets",
  "output": "/path/to/assets-balanced-diet",
  "files": [
    {
      "path": "photo.jpg",
      "action": "slimmed",
      "inputBytes": 431044,
      "outputBytes": 193703,
      "outputPath": "photo.jpg",
      "method": "jpeg q70"
    }
  ],
  "totals": {
    "files": 3,
    "slimmed": 1,
    "copied": 1,
    "kept": 1,
    "refused": 0,
    "skipped": 0,
    "failed": 0,
    "inputBytes": 575837,
    "outputBytes": 338496,
    "savedBytes": 237341,
    "savedPercent": 41.2
  }
}
```

Each `files[]` entry has an `action`: `slimmed` · `copied` (unrecognized type, passed
through untouched) · `kept` (already smallest) · **`refused`** (original copied
through untouched — e.g. a **signed/encrypted PDF**, or a per-file target that's
infeasible) · `skipped` (e.g. over `--max-input`). Watch `totals.refused` to catch
signed PDFs that passed through in a batch.

A file that could not be read, staged or written (or a directory that could not be
listed) is listed as `skipped` with **`failed: true`** (for example `reason:
"unreadable"` or `"unreadable directory"`) and counted in **`totals.failed`** (a
subset of `skipped`). **Any failed file makes the whole run exit 2 and `ok: false`**:
the other files were still processed and written, so `ok: false` with
`totals.failed > 0` is not "nothing written". Refusals, kept files, `--max-input`
skips and name collisions are not failures and keep exit 0.

## Common tasks

```bash
# Fit a PDF under an email limit
diet big.pdf --to 10mb --json

# Compress an image, letting onadiet pick the best format
diet photo.png --to 300kb --format auto --json

# "Visually lossless" — hold a measured perceptual-quality floor (no hard target)
diet scan.pdf --plan lowcarb --json

# Batch a whole folder, ~2MB per file, structure preserved
diet ./assets --to-each 2mb --json

# Keep a folder under a total budget
diet ./assets --to-total 50mb --json

# Just inspect — no writes
diet weigh ./assets
diet plan report.pdf --to 5mb

# CI weigh-in: nonzero exit if anything is over the cap
diet check ./dist --max 2mb --max-total 20mb
```

Quality plans: `cleanse` (lossless tidy) and `lowcarb` (visually-lossless floor) are
the gentle end; `balanced` (default) trades more quality for more shrink; `keto` and
`crash` are the aggressive end.

## Safety — hold these guarantees

- **Never overwrites the original or an earlier output silently**, and **never writes a file larger than the
  input** (if it can't shrink it, it keeps the original and says so).
- **Writes atomically** (temp file + rename) — no half-written output.
- **Signed / form PDFs are refused, not silently broken.** If onadiet warns that a
  PDF is signed, do **not** blindly re-run with `--force` — surface the warning and
  confirm the user accepts it first. Note `--force` also **drops the quality
  floors** (it chases the size number and may visibly degrade output), so it's
  a deliberate override, not a default retry.
- **No network, ever** — if a task seems to need uploading, that's a sign onadiet
  isn't the right tool, not a reason to reach for a cloud service.

## Troubleshooting

- **Check what's built in** → `diet checkup` loads each bundled engine (pdf / image / svg) and
  reports `ready`, or `not available` with the reason (exit 2). Nothing is installed separately.
- **`ok: false` (target infeasible)** → the target is too small to hit without
  visible loss. Report that honestly; suggest a larger `--to`, or `--plan crash` only
  if the user accepts more aggressive loss.
- **A huge/hostile input** → use `--max-input <size>` to skip oversized files and
  `--timeout <ms>` to bound a slow slim.
- **Latency-sensitive / many files** → `--fast` encodes once at the plan's quality
  and skips the size search; `--concurrency <n>` parallelizes folder runs.

Full flag reference: [reference.md](reference.md). Project docs:
https://github.com/on-a-diet/onadiet
