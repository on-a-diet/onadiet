# @onadiet/core

The **pure engine** behind [onadiet](https://github.com/on-a-diet/onadiet) — _put your files on a diet._

> **Early (`0.x`).** The engine is built and working. This package holds the pure pipeline seams and helpers;
> the format adapters ([`@onadiet/pdf`](https://www.npmjs.com/package/@onadiet/pdf),
> [`@onadiet/image`](https://www.npmjs.com/package/@onadiet/image),
> [`@onadiet/svg`](https://www.npmjs.com/package/@onadiet/svg)) implement the target-size search against
> real-file golden corpora. Install with `npm i @onadiet/core`. See the
> [API reference](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/api-reference.md) and the
> [roadmap](https://github.com/on-a-diet/onadiet/blob/main/docs/ROADMAP.md).

## Table of contents

- [What this package is](#what-this-package-is)
- [Where it sits](#where-it-sits)
- [What it stores](#what-it-stores)
- [The pipeline](#the-pipeline)
- [Install and import](#install-and-import)
- [Worked examples](#worked-examples)
  - [Sizes and plans](#sizes-and-plans)
  - [The target-size search with a fake image](#the-target-size-search-with-a-fake-image)
  - [Folder helpers](#folder-helpers)
  - [Handling errors](#handling-errors)
- [Diet plans](#diet-plans)
- [The size search](#the-size-search)
- [Everything it exports](#everything-it-exports)
- [Errors](#errors)
- [Concurrency and the hot path](#concurrency-and-the-hot-path)
- [What watches it](#what-watches-it)
- [License](#license)

## What this package is

`@onadiet/core` is the decision-making half of onadiet. It knows how to parse and format sizes, what each
"diet plan" is allowed to do, how to search for an encoding that hits a byte target without dropping below a
quality floor, how to measure that quality (SSIM), and how to do the bookkeeping for a folder run (glob
matching, safe output paths, manifests, budgets).

It does **not** read a PDF, decode a JPEG, or touch a disk. Its defining property is that it is **pure**: no
filesystem, network, clock, or randomness. It reaches the outside world only through injected interfaces
(`FormatAdapter`, `ImageCodec`, `QualityMetric`, `ImageLever`). That keeps it deterministic, testable with
fakes, and reusable from the CLI, a server, CI, or an agent.

Purity is enforced twice, in CI:

- ESLint bans `Date.now()`, `new Date()`, `Math.random()` and any `process` access in `packages/core/src`.
- dependency-cruiser bans Node I/O built-ins (`fs`, `child_process`, `net`, `http`, `os`, `stream`, `zlib`,
  and others) in core, and bans core importing any sibling package. Dependencies point _into_ core, never out.

## Where it sits

```text
                       ┌──────────────────────────────┐
                       │  onadiet  (the `diet` CLI)   │  parses argv, reads/writes files,
                       │  packages/cli                │  prints the receipt, picks the exit code
                       └──────────────┬───────────────┘
                                      │ calls
          ┌───────────────────────────┼───────────────────────────┐
          ▼                           ▼                           ▼
 ┌─────────────────┐        ┌─────────────────┐        ┌─────────────────┐
 │  @onadiet/pdf   │        │ @onadiet/image  │        │  @onadiet/svg   │   format adapters:
 │  pdf-lib+sharp  │        │  sharp          │        │  svgo           │   real codecs, real bytes
 └────────┬────────┘        └────────┬────────┘        └────────┬────────┘
          │  implement FormatAdapter │                          │
          └───────────────┬──────────┴──────────────────────────┘
                          ▼
              ┌───────────────────────────┐
              │      @onadiet/core        │   <- you are here
              │  plans · ladder · search  │   pure: no I/O, no clock, no randomness
              │  SSIM · sizes · folder    │
              │  helpers · typed errors   │
              └───────────────────────────┘
```

The CLI also re-exports everything from core, so `import { parseSize } from 'onadiet'` works too. Depend on
`@onadiet/core` directly when you are writing your own adapter or want just the size/plan/search logic.

## What it stores

Nothing. Core writes no files, creates no temp files, makes no network calls, and keeps no on-disk cache.

The only module-level state anywhere in it is a **bounded in-memory memo of compiled glob patterns** inside the
folder helpers (`matchGlob` and `includeExclude`). It holds at most 1024 patterns and evicts the oldest first,
so even a long-lived server cannot grow it without limit. It is keyed only by the glob string and never changes
a result.

## The pipeline

```text
detect → weigh → plan → slim → verify → report
```

| Stage    | Who does it                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------- |
| `detect` | The adapter's `detect(bytes)`: does this file look like my format?                                             |
| `weigh`  | The adapter's `weigh(bytes)`: total size and what contributes to it (`Weight`).                                |
| `plan`   | Core: `resolvePlan`, `ladderForPlan`, `provisionalFloor`, `readabilityFloor` turn a plan name into a contract. |
| `slim`   | The adapter, driving core's `searchSize` through an `ImageLever` it builds.                                    |
| `verify` | Core's `ssimMetric` scores each candidate against the original; the floor is enforced.                         |
| `report` | The CLI formats the `Outcome` / `SlimResult` into a receipt.                                                   |

This package is the pure middle of that loop. The adapters supply the real `detect`, `weigh`, and the codec
side of `slim`.

## Install and import

```bash
npm i @onadiet/core
```

Node 22 or newer. The package ships ESM and CommonJS builds with types, and has `sideEffects: false`:

```ts
import { parseSize, resolvePlan } from '@onadiet/core' // ESM / TypeScript
```

```js
const { parseSize, resolvePlan } = require('@onadiet/core') // CommonJS
```

## Worked examples

### Sizes and plans

```ts
import { parseSize, formatBytes, savedPercent, resolvePlan } from '@onadiet/core'

parseSize('5mb') // 5_000_000   (decimal: kb, mb, gb, tb)
parseSize('2.5 MiB') // 2_621_440   (binary: kib, mib, gib)
parseSize('1500') // 1500        (a bare number is bytes)

formatBytes(4_700_000) // '4.7 MB'
formatBytes(999_999) // '1.0 MB'    (promotes instead of printing '1000 KB')

savedPercent(41_200_000, 4_700_000) // 88.6   (negative means the output grew)

resolvePlan('lowcarb')
// { plan: 'lowcarb', lossless: false, summary: 'Visually-lossless — held to a perceptual floor.' }
resolvePlan() // the default plan, 'balanced'
```

### The target-size search with a fake image

`searchSize` never touches pixels. It drives each image through an injected `evaluate(params)` that returns
how many bytes the image becomes and how close it stayed to the original. Here is a complete, runnable
example with a fake lever (a real adapter builds `evaluate` from a codec plus `ssimMetric`):

```ts
import { searchSize } from '@onadiet/core'
import type { ImageLever, Ladder } from '@onadiet/core'

// One 1000-byte image; encoding at quality q gives 10*q bytes, and q80 or better stays above 0.9 SSIM.
const photo: ImageLever = {
  id: 'photo',
  originalBytes: 1000,
  evaluate: async (params) => ({
    params,
    bytes: 10 * params.quality,
    quality: params.quality >= 80 ? 0.95 : 0.85,
  }),
}
const ladder: Ladder = { quality: [80, 60], scale: [1], allowRecodeToJpeg: false }
const fixedBytes = 200 // structure, text, fonts: bytes the search cannot reduce

// Target reachable while holding the 0.9 floor.
const ok = await searchSize([photo], fixedBytes, ladder, { targetBytes: 1000, floor: 0.9 })
console.log(ok.outcome, ok.totalBytes, ok.feasible)
// under-target 1000 true

// Target only reachable by going below the floor: core says so honestly.
const blocked = await searchSize([photo], fixedBytes, ladder, { targetBytes: 850, floor: 0.9 })
console.log(blocked.outcome, blocked.totalBytes, blocked.feasible)
// infeasible-floor-hit 1000 false

// Target unreachable even with no floor at all.
const hopeless = await searchSize([photo], fixedBytes, ladder, { targetBytes: 700, floor: 0.9 })
console.log(hopeless.outcome)
// infeasible
```

To score real rasters, use the shipped metric (`1` means identical; both rasters must have the same
dimensions):

```ts
import { ssimMetric } from '@onadiet/core'

const flat = { width: 8, height: 8, channels: 1, pixels: new Uint8Array(64).fill(128) }
ssimMetric.measure(flat, flat) // 1
```

### Folder helpers

These are the pure decisions behind the CLI's folder mode. The CLI does the walking and writing; core decides
and aggregates.

```ts
import {
  matchGlob,
  includeExclude,
  isSafeRelativePath,
  outputRelPath,
  checkFolder,
} from '@onadiet/core'

matchGlob('assets/vendor/a.js', 'vendor') // true   (no slash: matches any path segment)
matchGlob('a/b/photo.jpg', '*.jpg') // true   (matches the basename at any depth)
matchGlob('src/x/y.png', 'src/**') // true   (a slash: matches the whole relative path)

includeExclude('a/b.jpg', ['*.jpg'], ['b.jpg']) // false  (exclude always wins)

isSafeRelativePath('pics/a.png') // true
isSafeRelativePath('../escape.png') // false  (the traversal guard the CLI applies before every write)

outputRelPath('pics/a.png', 'webp') // 'pics/a.webp'  (the extension follows a real format switch)

checkFolder([{ path: 'a.pdf', bytes: 3_000_000 }], 2_000_000).pass // false
```

### Handling errors

Branch on `.code`, never on message text:

```ts
import { OnadietError, parseSize } from '@onadiet/core'

try {
  parseSize('five megs')
} catch (error) {
  if (error instanceof OnadietError && error.code === 'INVALID_SIZE') {
    console.error('Please give a size like 5mb or 500kb.')
  } else {
    throw error
  }
}
```

## Diet plans

Quality is a named contract, not a raw number. `DIET_PLANS` lists every plan name in the order `cleanse`, `balanced`, `lowcarb`, `keto`, `crash`, with the
default second; it is not ordered by strictness, and the table below is. The default is `balanced`. Each plan maps to a **degrade ladder** (the encoder settings the search is allowed to try) and a
**quality floor** (the minimum SSIM it must hold). Read them with `ladderForPlan(spec)`,
`provisionalFloor(spec)`, or both at once via `tuningForPlan(spec)`.

| Plan       | Lossless | SSIM floor | Minimum ppi (PDF) | JPEG qualities tried | Downscale factors tried | Lossless-to-JPEG recode |
| ---------- | -------- | ---------- | ----------------- | -------------------- | ----------------------- | ----------------------- |
| `cleanse`  | yes      | 1          | none              | none                 | 1                       | off                     |
| `lowcarb`  | no       | 0.96       | 200               | 92, 88, 85           | 1, 0.85                 | on                      |
| `balanced` | no       | 0.90       | 150               | 85, 80, 75, 70       | 1, 0.85, 0.7, 0.5       | on                      |
| `keto`     | no       | 0.80       | 120               | 80, 70, 60, 50       | 1, 0.7, 0.5, 0.35       | on                      |
| `crash`    | no       | 0 (none)   | none              | 70, 55, 40, 30       | 1, 0.6, 0.4, 0.25       | on                      |

The minimum ppi is the **readability floor**: on top of the SSIM floor, a PDF page image is never downscaled below
that many pixels per inch at the size it is drawn on the page (`ImageLever.ppi` carries the image's resolution and
`SlimConstraints.minPpi` the minimum; a candidate passes when `Math.round(ppi * scale) >= minPpi`, so resolution
is compared in whole ppi, and scale 1 always passes; a `ppi` of `0` means the placement is unknown, so under a minimum only scale 1 passes). Read it with `readabilityFloor(spec, floor?)`.

(Source of truth: the tables in `src/ladder.ts` and `src/plans.ts`. A request can override the floor; `0`
means floorless, which is what the CLI's `--force` does: it also lifts a PDF's readability floor. Any other
`floor` value changes only the SSIM floor.)

## The size search

```text
 images (ImageLever[])       ladder (from the plan)         constraints
   evaluate(params) ─┐         quality × scale × recode       targetBytes? floor, signal?, fast?
                     ▼                  │                          │
   1. evaluate every ladder operating point per image (cancellable between points)
                     ▼
   2. drop candidates below the floor; keep a strictly-shrinking chain per image
                     ▼
   3. no target?  take each image's smallest floor-holding point        -> slimmed-plan-only
      target?     repeatedly apply the single biggest saving until under -> under-target
                     │
                     └── every image at its floor and still over?
                           would dropping the floor have reached it?
                              yes -> infeasible-floor-hit   (the quality or readability floor blocked it)
                              no  -> infeasible             (content or fixed bytes too big)
   (already at or under the target to begin with -> already-under, nothing touched)
```

Two properties worth knowing:

- A chosen candidate is always strictly smaller than the original, so the search can never pick a bigger file.
- Infeasibility is attributed honestly: `infeasible-floor-hit` means the quality floor or the readability floor
  was the binding constraint, `infeasible` means even a floorless run could not get there.

`fast: true` (with no `targetBytes`) evaluates only each image's gentlest operating point and still checks it
against the floor, trading depth of savings for latency. It is ignored when a target is set.

## Everything it exports

| Area              | Exports                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sizes             | `parseSize`, `formatBytes`, `savedPercent`                                                                                                                                       |
| Plans             | `DIET_PLANS`, `PLAN_SPECS`, `DEFAULT_PLAN`, `resolvePlan`; types `DietPlan`, `PlanSpec`                                                                                          |
| Plan tuning       | `ladderForPlan`, `provisionalFloor`, `readabilityFloor`, `tuningForPlan`; type `PlanTuning`                                                                                      |
| Search            | `searchSize`; types `ImageLever` (with `ppi?`), `Ladder`, `SlimConstraints` (with `minPpi?`), `SearchResult`, `ImageDecision`, `SlimOutcomeKind`, `Candidate`                    |
| Quality metric    | `ssimMetric`; type `QualityMetric`                                                                                                                                               |
| Codec seams       | types `ImageCodec`, `RasterImage`, `EncodeParams`, `ImageFormat`                                                                                                                 |
| Adapter seam      | types `FormatAdapter`, `SlimRequest`, `SlimResult`, `Outcome`, `DietSuccess` (with `readability?`), `ReadabilityReport`, `DietFailure`, `Weight`, `WeightCause`, `FormatRequest` |
| Errors            | `OnadietError`, `throwIfAborted`; type `OnadietErrorCode`                                                                                                                        |
| Folder helpers    | `matchGlob`, `includeExclude`, `isSafeRelativePath`, `outputRelPath`, `aggregateFolder`, `classifyByExtension`, `weighFolder`, `checkFolder`                                     |
| Folder data types | `FolderManifest`, `FolderFileEntry`, `FolderFileAction`, `FolderTotals`, `FolderFileKind`, `FolderWeighEntry`, `FolderWeighReport`, `FolderCheckEntry`, `FolderCheckReport`      |

The full per-field reference is in the
[API reference](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/api-reference.md).

## Errors

Every failure is an `OnadietError` with a stable `code` (`OnadietErrorCode`). Core itself **throws** only
`INVALID_SIZE`, `UNKNOWN_PLAN` and `ABORTED` (through `throwIfAborted`, which `searchSize` calls); the other codes are declared here so every adapter and caller shares one
vocabulary, and the adapters return them inside a `DietFailure` (`{ ok: false, reason, detail }`) from `slim`,
or throw them from `weigh`.

| Code                | When it happens                                                                                                                                                                                                                                                                                                                            | Raised by                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `INVALID_SIZE`      | `parseSize` cannot parse the text or does not know the unit; `formatBytes` gets a negative or non-finite count; `savedPercent` gets a non-positive input or negative output; `searchSize` gets a bad `fixedBytes`, a `floor` outside 0..1, or a non-positive `targetBytes`; `ssimMetric.measure` gets two rasters of different dimensions. | core (throws)                                        |
| `UNKNOWN_PLAN`      | `resolvePlan` is given a name that is not one of `cleanse`, `balanced`, `lowcarb`, `keto`, `crash`; `tuningForPlan` (and so `ladderForPlan` and `provisionalFloor`) is given a plan that has no ladder tuning.                                                                                                                             | core (throws)                                        |
| `UNSUPPORTED_INPUT` | The bytes are not the adapter's format, cannot be parsed or decoded, are a multi-frame image, or no candidate output format could encode the image.                                                                                                                                                                                        | adapters (`DietFailure`, or thrown by `weigh`)       |
| `SIGNED_PDF`        | The PDF carries a digital signature and re-saving would invalidate it. Pass `allowSigned: true` to proceed deliberately.                                                                                                                                                                                                                   | `@onadiet/pdf` (`DietFailure`)                       |
| `ENCRYPTED_PDF`     | The PDF is encrypted or password-protected.                                                                                                                                                                                                                                                                                                | `@onadiet/pdf` (`DietFailure`, or thrown by `weigh`) |
| `TARGET_INFEASIBLE` | The byte target cannot be met while holding the plan's quality floor (and, for a PDF, its readability floor), or cannot be met at all, or the best result is still over the target. Nothing is written.                                                                                                                                    | adapters (`DietFailure`)                             |
| `ABORTED`           | The request's `signal` aborted (cancellation or `AbortSignal.timeout`) mid-slim. Nothing is written. `throwIfAborted(signal)` throws it; adapters convert it to a failure.                                                                                                                                                                 | core (`throwIfAborted`), adapters (`DietFailure`)    |
| `NOT_IMPLEMENTED`   | Reserved for a seam an adapter has not built. No code in this repository raises it today.                                                                                                                                                                                                                                                  | nothing yet                                          |

How a caller sees these depends on the surface: a library call either throws an `OnadietError` or hands back a
`SlimResult` whose `outcome.ok` is `false` with a `reason` from this list. The CLI turns each code into an exit
code; see the [`onadiet` CLI README](https://www.npmjs.com/package/onadiet).

## Concurrency and the hot path

The engine holds **no cross-call mutable state** (apart from the bounded glob memo above, which never changes a
result), so it is safe to call from many concurrent requests: a server can slim on every request with no locks
and no per-request setup.

The codec (sharp/libvips) runs the heavy pixel work on libuv's threadpool, but the size search itself is
JavaScript on the main thread. On a busy server, move a slim onto a **worker thread** to keep the event loop
free. Because a slim is a pure `(bytes, request) → SlimResult` call, it offloads cleanly and pools trivially.
Runnable pattern (a worker plus a minimal, self-healing pool):
[`examples/worker-offload`](https://github.com/on-a-diet/onadiet/tree/main/examples/worker-offload).

Request options that matter on a server:

- `signal`: cancel or time-box a slim (`AbortSignal.timeout(ms)`); the search stops between encodes.
- `fast: true`: encode once at the plan's nominal quality and verify the floor, skipping the search.
- `serialFormats: true`: search multi-format candidates one at a time to bound memory when you already
  parallelize above.

## What watches it

All of these run in the repository's CI (`.github/workflows/ci.yml`), on Node 22 and 24 unless noted.

| Check                                           | What it guards in core                                                                                                                                                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm run lint` (ESLint)                        | The purity rules: no clock, randomness, or `process` in `packages/core/src`.                                                                                                                                                                                                   |
| `pnpm run lint:arch` (dependency-cruiser)       | Core imports no sibling package, no Node I/O built-ins, and has no circular dependencies.                                                                                                                                                                                      |
| `pnpm run typecheck`                            | The public types and seams.                                                                                                                                                                                                                                                    |
| `pnpm run test` (vitest, `packages/core/tests`) | Unit tests: `size`, `plans`, `ladder`, `search`, `ssim`, `folder`, `error`. The SSIM tests use inline rasters: core cannot depend on `@onadiet/testkit` without a cycle, so the shared `QualityMetric` conformance suite runs against this metric from `@onadiet/pdf`'s tests. |
| `pnpm run build` then `pnpm run smoke`          | The built package loads by name under both `import` and `require`, exports the expected names, and round-trips `parseSize` and `resolvePlan`.                                                                                                                                  |
| Golden-corpus integration job                   | Real PDFs, images, SVGs and folders slimmed end to end through the adapters and CLI. The full PDF corpus runs when `packages/core/**` changes (and always on `main`), since core drives the search it depends on. Node 22 only.                                                |

To run the unit tests locally: `pnpm --filter @onadiet/core test`.

## License

[Apache-2.0](./LICENSE) © Sharvil Kadam.
