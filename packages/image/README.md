# @onadiet/image

> The **image format adapter** for [onadiet](https://github.com/on-a-diet/onadiet) — put your images on a diet,
> locally. Part of the `@onadiet/*` engine; you normally use the
> [`onadiet`](https://www.npmjs.com/package/onadiet) CLI (`diet photo.jpg --to 500kb`), not this package
> directly.

## Contents

- [What it does](#what-it-does)
- [Where it sits](#where-it-sits)
- [Install and exports](#install-and-exports)
- [How `slim` works](#how-slim-works)
- [What can and cannot be slimmed](#what-can-and-cannot-be-slimmed)
- [The format switch](#the-format-switch)
- [What it stores and where](#what-it-stores-and-where)
- [Worked examples](#worked-examples)
- [Every outcome and error](#every-outcome-and-error)
- [Hot-path notes for servers](#hot-path-notes-for-servers)
- [What watches it](#what-watches-it)
- [Measured results](#measured-results)
- [Source map](#source-map)
- [License](#license)

## What it does

`@onadiet/image` implements the [`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core) `FormatAdapter`
seam for standalone raster images: **JPEG, PNG, WebP and AVIF**. It is three functions on one object,
`imageAdapter`:

| Function | Question it answers                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| `detect` | Is this a supported raster image? (magic-byte sniff of the content, never the file extension)                    |
| `weigh`  | What is it? (dimensions, format, whether it has alpha, and a photo-like versus flat/graphic estimate)            |
| `slim`   | Make it smaller: hit a byte target, or slim as far as a plan's quality floor allows, optionally switching format |

`slim` re-encodes and, where it helps, downscales the image. Every candidate is scored against the original
with SSIM (a perceptual similarity score from 0 to 1) and only candidates at or above the plan's quality floor
are allowed. With `format: 'auto'` (or the `keto` and `crash` plans) it also tries WebP and AVIF and returns
whichever floor-holding format is best. Every number in the result is measured on the actual output bytes.

The safety rules are enforced inside `slim`:

- the adapter never returns a file as big as or bigger than the input;
- if nothing beats the original within the floor, or the file is already under the target, the original is kept
  (`output: null`);
- transparency is never silently dropped: `auto` never picks JPEG for an image with alpha, and an explicit JPEG
  request on an alpha image flattens onto white and says so in the receipt;
- multi-frame images that sharp reports as more than one page (for example animated WebP) are refused with
  `UNSUPPORTED_INPUT` rather than reduced to one frame;
- `slim` always resolves with a typed result and does not throw for a bad input, bad request or cancellation.

The pixel work is done by [sharp](https://sharp.pixelplumbing.com/)/libvips (permissive, with mozjpeg for
JPEG). Nothing is uploaded and no copyleft engine is bundled.

## Where it sits

```text
 diet photo.jpg --to 500kb                     your code
        |                                          |
        v                                          v
  +-----------+   detect()    +-------------------------------+
  | onadiet   |-------------> |  @onadiet/image  imageAdapter |   this package
  | CLI       |   slim()      |  detect | weigh | slim        |
  +-----------+               +---------------+---------------+
                                              | uses
                      +-----------------------+----------------------+
                      v                                              v
               sharp / libvips                                 @onadiet/core
               (decode, encode JPEG/PNG/                       resolvePlan, ladderForPlan,
               WebP/AVIF, resample)                            provisionalFloor, searchSize,
                                                               ssimMetric, OnadietError
```

`@onadiet/core` is the pure decision engine: it knows nothing about pixels and drives the image only through an
injected `ImageLever`. This package supplies the image-specific parts: a multi-format codec, one lever per
candidate output format, and the choice between formats. Core never depends on this package. The CLI selects an
adapter by calling each one's `detect` (PDF first, then image, then SVG) and does all file reading and writing;
this adapter only receives and returns bytes. See also [`@onadiet/pdf`](https://www.npmjs.com/package/@onadiet/pdf)
and [`@onadiet/svg`](https://www.npmjs.com/package/@onadiet/svg).

## Install and exports

```bash
npm install @onadiet/image @onadiet/core
```

Node 22 or newer. The package ships both ESM and CommonJS builds.

| Export                           | What it is                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `imageAdapter`                   | `FormatAdapter`: `kind: 'image'`, `detect`, `weigh`, `slim`                                    |
| `sniffImageFormat`               | `(bytes) => 'jpeg' \| 'png' \| 'webp' \| 'avif' \| null`, magic-byte detection                 |
| `extensionFor`                   | `(format) => string`, the default file extension for an output format (`jpeg` gives `jpg`)     |
| `sharpImageCodec`                | `MultiCodec` (`kind: 'sharp-multi'`): `decode`, `decodeRgb`, `encode` for all four formats     |
| `resampleRaster`                 | resize a raster to exact dimensions (used to compare a downscaled candidate with its original) |
| `buildFormatLevers`              | build one core `ImageLever` per candidate format, sharing one decode of the source             |
| `MultiCodec`, `ImageFormatLever` | the types for the two above                                                                    |
| `IMAGE_ADAPTER_KIND`             | the constant `'image'`                                                                         |

The rows from `sharpImageCodec` down are advanced building blocks; embedding the adapter normally needs only `imageAdapter`,
`sniffImageFormat` and `extensionFor`.

## How `slim` works

```text
 input bytes, SlimRequest { plan, targetBytes?, floor?, format?, fast?, serialFormats?, signal? }
      |
      v
 1. SNIFF       magic bytes -> jpeg | png | webp | avif, else UNSUPPORTED_INPUT
      |         sharp metadata: more than one page -> UNSUPPORTED_INPUT (multi-frame)
      v
 2. PLAN        resolvePlan(plan) -> ladder (quality x scale) and SSIM floor
      |         (request.floor overrides the plan's floor)
      |         bad floor or non-positive target -> INVALID_SIZE (not for cleanse, see step 3)
      v
 3. SHORT CUTS  targetBytes set and input already <= target -> kept original
      |         plan is cleanse                            -> kept original (or
      |                                                       TARGET_INFEASIBLE with a target)
      v
 4. CANDIDATES  which output formats to try (see "The format switch")
      |         decode the source ONCE: a native raster (to encode) and a flattened
      |         3-channel RGB reference on white (to score against)
      v
 5. SEARCH      per candidate format, core searchSize over one lever:
      |           encode at (quality, scale) -> decode back -> resample to the original
      |           size -> SSIM vs the reference; evaluations memoized per quality:scale
      |           (PNG ignores quality, so its key collapses to one per scale)
      |         formats run concurrently, or one at a time when serialFormats is set
      v
 6. CHOOSE      with a target: among formats that reach it, the HIGHEST quality
      |           (ties: the smaller file)
      |         plan only:     the SMALLEST floor-holding result
      |         none reached:  floor-hit or infeasible verdict with the smallest size seen
      v
 7. VERIFY      reuse the exact bytes the search measured (no second encode)
      |         output >= input bytes   -> kept original ("result was not smaller")
      |         output > targetBytes    -> TARGET_INFEASIBLE
      v
   { outcome: { ok: true, keptOriginal: false, method: "webp q75 @70% (from jpeg)", ... }, output }
```

Notes:

- The plan's ladder and floor come from `@onadiet/core` (`ladder.ts`) and are shared with the PDF adapter.
  The values at this release:

  | Plan       | Qualities tried | Scales tried      | SSIM floor |
  | ---------- | --------------- | ----------------- | ---------- |
  | `cleanse`  | none            | 1                 | 1.0        |
  | `lowcarb`  | 92, 88, 85      | 1, 0.85           | 0.96       |
  | `balanced` | 85, 80, 75, 70  | 1, 0.85, 0.7, 0.5 | 0.90       |
  | `keto`     | 80, 70, 60, 50  | 1, 0.7, 0.5, 0.35 | 0.80       |
  | `crash`    | 70, 55, 40, 30  | 1, 0.6, 0.4, 0.25 | 0 (none)   |

  Passing `floor` in the request overrides the floor column.

- **Scoring is fair across formats.** The reference and every candidate are flattened to 3-channel RGB on white
  before SSIM is measured, so a format that drops alpha is not rewarded or punished unfairly. A downscaled
  candidate is resampled back up to the original size first, so the cost of downscaling shows up in the score.
- **`fast: true`** evaluates only each format's gentlest ladder point and verifies the floor, instead of walking
  the ladder. It is ignored when `targetBytes` is set.
- **`signal`** is checked before decoding and between ladder evaluations. An abort is re-thrown out of the
  per-format search so it surfaces as `ABORTED` rather than being mistaken for a codec that could not encode.
- **Pixel cap:** every decode of untrusted input is limited to 100 megapixels so a small file claiming huge
  dimensions cannot balloon memory.

## What can and cannot be slimmed

| Case                                                                              | Result                                                                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| JPEG, PNG, WebP or AVIF, single frame                                             | slimmed under any lossy plan (`lowcarb`, `balanced`, `keto`, `crash`)                         |
| Photographic content                                                              | quality and scale reduction bind; the floor is what usually limits savings                    |
| Flat graphics, screenshots, line art                                              | very large savings, mostly from the format switch to WebP or AVIF                             |
| Image with transparency                                                           | stays transparent (WebP, AVIF or PNG); never converted to JPEG by `auto`                      |
| Plan `cleanse`                                                                    | makes no change today: there is no lossless re-optimization step, so it reports kept original |
| Already optimal                                                                   | kept original; the adapter never writes a bigger file                                         |
| Multi-frame image sharp reports as more than one page (for example animated WebP) | refused with `UNSUPPORTED_INPUT`                                                              |
| Any other format (HEIC, TIFF, GIF, BMP, ...)                                      | `detect` is false; `slim` returns `UNSUPPORTED_INPUT`                                         |
| Metadata (EXIF and similar)                                                       | not carried over: the output is built from decoded pixels                                     |

`weigh` classifies content with a cheap deterministic entropy read of a 256-pixel downsample: an entropy of at
least 4.5 reads as `photo-like`, below that `flat/graphic`. It is a description for the receipt, not a switch
the search depends on.

## The format switch

Which output formats `slim` tries, from `request.format` and the plan (`candidateFormats` in `src/adapter.ts`):

| Request                                                   | Candidates tried                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `format: 'jpeg' \| 'png' \| 'webp' \| 'avif'`             | exactly that format                                                                                                                    |
| `format: 'keep'` or omitted, plan `balanced` or `lowcarb` | the input's own format only                                                                                                            |
| `format: 'auto'`, or plan `keto` or `crash`               | WebP, AVIF and the input format, plus JPEG when the image has no alpha or PNG when it has alpha (JPEG is excluded when there is alpha) |

Because `keto` and `crash` switch formats implicitly, the output extension can differ from the input's. Use
`extensionFor` and `sniffImageFormat` on the result to name the file. PNG is lossless, so `quality` does not
apply to it; it is squeezed with maximum compression and only the scale axis varies.

## What it stores and where

Nothing. `imageAdapter` is a pure byte-in, byte-out adapter:

- It reads no files, writes no files, and opens no network connections. The CLI (or your code) does the file
  I/O; the CLI writes atomically and never over the original.
- It keeps no cache between calls and has no cross-call state, which is why it is safe to call from many
  concurrent requests. Within one call it holds the decoded source raster, the flattened reference raster and a
  per-format memo of encode results (the encoded bytes are kept so the winner needs no second encode). All of it
  is garbage once `slim` returns.
- The input `Uint8Array` is never modified.

## Worked examples

Run these as ES modules (Node 22+, top-level `await`).

### Detect and weigh

```ts
import { readFile } from 'node:fs/promises'
import { imageAdapter, sniffImageFormat } from '@onadiet/image'

const input = new Uint8Array(await readFile('photo.jpg'))

console.log(sniffImageFormat(input)) // 'jpeg'
console.log(imageAdapter.detect(input)) // true

const weight = await imageAdapter.weigh(input)
console.log(weight)
```

Illustrative result shape (invented numbers; `weigh` reports the real ones). An image has one cause, whose
label carries the shape and content estimate:

```json
{
  "bytes": 431000,
  "causes": [{ "label": "1280×1280 jpeg, photo-like", "bytes": 431000 }]
}
```

An image with alpha reads like `800×600 png (alpha), flat/graphic`. `weigh` throws an `OnadietError` with code
`UNSUPPORTED_INPUT` for unsupported or unreadable input.

### Slim to a byte target

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { parseSize } from '@onadiet/core'
import { extensionFor, imageAdapter, sniffImageFormat } from '@onadiet/image'

const input = new Uint8Array(await readFile('photo.jpg'))

const result = await imageAdapter.slim(input, {
  plan: 'balanced',
  targetBytes: parseSize('200kb'),
  format: 'auto', // let it pick the smallest floor-holding format
})

if (result.outcome.ok && result.output !== null) {
  const format = sniffImageFormat(result.output)
  const ext = format === null ? 'bin' : extensionFor(format)
  await writeFile(`photo-balanced-diet.${ext}`, result.output) // never overwrite the original
  console.log(result.outcome)
} else if (result.outcome.ok) {
  console.log('nothing to write:', result.outcome.method)
} else {
  console.error(result.outcome.reason, result.outcome.detail)
}
```

Illustrative success shape (invented numbers):

```json
{
  "ok": true,
  "inputBytes": 431000,
  "outputBytes": 187400,
  "plan": "balanced",
  "method": "webp q75 @70% (from jpeg)",
  "keptOriginal": false
}
```

The `method` string is `<format> <q<quality> | lossless>[ @<percent>%][ (from <input format>)]`, with
` (alpha flattened to white)` appended when a JPEG was written from an image that had transparency.

### Plan only, keep the format, with a deadline

```ts
import { imageAdapter } from '@onadiet/image'

// `input` as above. No targetBytes: slim as far as the plan's floor allows, keep the format.
const result = await imageAdapter.slim(input, {
  plan: 'lowcarb',
  format: 'keep',
  signal: AbortSignal.timeout(20_000), // ABORTED after 20 s, nothing produced
})
```

Request fields this adapter reads: `plan`, `targetBytes`, `floor`, `format`, `fast`, `serialFormats`, `signal`.
`allowSigned` is for PDFs and is ignored here.

## Every outcome and error

`slim` returns `{ outcome, output }`. When `ok` is true and `keptOriginal` is true, or when `ok` is false,
`output` is `null` and nothing should be written. The CLI prints a failure as `<file>: <REASON> — <detail>` and
a kept original as `<file>: <method> — nothing smaller to write.`; a success reads
`slimmed <file>: <in> → <out> (<N>% off, <method>) → <path>`. CLI exit codes: `TARGET_INFEASIBLE` is 1,
`UNKNOWN_PLAN` and `INVALID_SIZE` are 3, everything else is 2.

### Kept-original successes (`ok: true`, `keptOriginal: true`)

| `method` text                                                                      | When                                                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `kept original (already under target)`                                             | `targetBytes` is set and the input is already at or under it             |
| `kept original (cleanse is lossless — no lossless re-optimization for images yet)` | plan `cleanse` without a target: no lossless step exists yet             |
| `kept original (nothing beat the original within the floor)`                       | plan-only search found no floor-holding candidate smaller than the input |
| `kept original (result was not smaller)`                                           | the winning candidate was the same size or bigger                        |

### Failures (`ok: false`)

| `reason`            | Receipt text (`detail`)                                                                                                                                             | When                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNSUPPORTED_INPUT` | `Not a supported image (expected JPEG, PNG, WebP, or AVIF).`                                                                                                        | magic bytes match none of the four formats                                                                                                                                                                            |
| `UNSUPPORTED_INPUT` | `Animated/multi-frame images are not supported.`                                                                                                                    | sharp reports more than one frame                                                                                                                                                                                     |
| `UNSUPPORTED_INPUT` | `No candidate output format could encode this image.`                                                                                                               | every candidate format failed to encode (a lone failing format is dropped, not fatal)                                                                                                                                 |
| `UNSUPPORTED_INPUT` | `Could not decode image: <message>` or `Could not slim image: <message>`                                                                                            | undecodable bytes (including over the 100-megapixel cap) or an unexpected failure                                                                                                                                     |
| `TARGET_INFEASIBLE` | `Smallest without dropping below the <plan> quality floor is ~<N> bytes. Try a more aggressive plan (keto/crash), a lower floor (--force), ...`                     | the floor, not the ladder, blocked the target. The tail suggests `or a higher target.`, or `a different --format (or --format auto), or a higher target.` when a single format was forced                             |
| `TARGET_INFEASIBLE` | `Can't reach the target even at this plan's most aggressive settings (smallest ~<N> bytes).`                                                                        | even with the floor removed no candidate reaches the target                                                                                                                                                           |
| `TARGET_INFEASIBLE` | `Best result <N> bytes is still over the <T>-byte target.`                                                                                                          | final guard on the chosen bytes                                                                                                                                                                                       |
| `TARGET_INFEASIBLE` | `cleanse is lossless and makes no changes to images yet, so it can’t reach a byte target (lossless re-optimization is deferred). Try --plan balanced/lowcarb/keto.` | plan `cleanse` with a `targetBytes` the input does not already meet                                                                                                                                                   |
| `UNKNOWN_PLAN`      | `Unknown diet plan: "<name>". Try: cleanse, balanced, lowcarb, keto, crash.`                                                                                        | unrecognised plan name                                                                                                                                                                                                |
| `INVALID_SIZE`      | `floor must be between 0 and 1, got <x>` or `targetBytes must be a positive number, got <x>`                                                                        | out-of-range `floor` or non-positive `targetBytes`; with plan `cleanse` a target is refused as the `TARGET_INFEASIBLE` above before any search, and an out-of-range floor is not checked (cleanse keeps the original) |
| `ABORTED`           | `The slim was aborted (cancellation or timeout).`                                                                                                                   | the `signal` aborted; nothing produced                                                                                                                                                                                |

This adapter never produces `SIGNED_PDF` or `ENCRYPTED_PDF` (PDF-only) or `NOT_IMPLEMENTED` (declared, unused).

## Hot-path notes for servers

`slim` is a pure `(bytes, request) => SlimResult` call with no cross-call state, so it is safe to call from many
concurrent requests.

- Multi-format searches (`format: 'auto'`, or `keto` and `crash`) run their candidate formats concurrently.
  Set `serialFormats: true` to run them one at a time: use it when you already parallelize across files or
  requests, so in-flight raster pipelines do not multiply (the CLI folder runner does this). It does not
  change the result: concurrent and serial runs give byte-identical output (a unit test asserts this).
- `fast: true` skips the ladder search and encodes once at the plan's nominal quality. It trades the deeper
  savings of the full search for lower latency; the local perf suite asserts that it is faster, and prints the
  absolute timings.
- To keep a server's event loop free, offload a slim to a worker thread; see
  [`examples/worker-offload`](https://github.com/on-a-diet/onadiet/tree/main/examples/worker-offload).
- Pass `signal: AbortSignal.timeout(ms)` as a deadline on any request path.

## What watches it

| Check                                                 | Where                                                | What it asserts                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FormatAdapter` conformance (from `@onadiet/testkit`) | `tests/adapter.test.ts`                              | kind is set; detect accepts an image and rejects other bytes; `weigh` causes sum to the total; `weigh` of junk throws `OnadietError`; `slim` never grows the file; `slim` of junk returns `ok: false`                                                                                                                                                                               |
| `ImageCodec` conformance                              | `tests/image-codec.test.ts`                          | the multi-format codec passes the shared seam spec                                                                                                                                                                                                                                                                                                                                  |
| Adapter unit tests                                    | `tests/adapter.test.ts`                              | magic-byte detection for all four formats; `weigh` wording and photo/flat estimate; abort (already aborted and mid-search); fast path; serial equals concurrent; format policy (keep, auto picks smallest, explicit, keto/crash switch); feasible target; already-under; floor-hit versus plain infeasible wording; kept original; `cleanse` no-op; unsupported input; alpha safety |
| Codec and lever unit tests                            | `tests/image-codec.test.ts`, `tests/levers.test.ts`  | channel and alpha preservation, flatten-to-white for JPEG, downscale, quality ordering, `resampleRaster`, `extensionFor`; one lever per format, injected format, memoization, SSIM tracks quality                                                                                                                                                                                   |
| Golden corpus                                         | `tests/integration/image-corpus.integration.test.ts` | on a real photo, a flat PNG illustration and an RGBA card: smaller valid output; plan floors hold and `lowcarb` is higher fidelity than `balanced` on the photo; honest floor-naming refusal; monotonic size ladder; the format switch pays off on a flat PNG; `cleanse` keeps the original; inputs never mutated                                                                   |
| Local perf suite (not in CI)                          | `tests/perf/image.perf.test.ts`                      | relative invariants only (fast path faster than the full search); prints absolute timings against a committed baseline file                                                                                                                                                                                                                                                         |

The corpus and its provenance rules are in the
[corpus README](https://github.com/on-a-diet/onadiet/blob/main/packages/image/tests/integration/corpus/README.md).

In CI ([`ci.yml`](https://github.com/on-a-diet/onadiet/blob/main/.github/workflows/ci.yml)):

- the **`check`** job (Node 22 and 24) runs lint, format check, typecheck, the unit tests above, the build and a
  smoke test that imports the built packages under ESM and CommonJS;
- the **`integration`** job runs this package's golden corpus on every run.

Locally: `pnpm --filter @onadiet/image test`, `pnpm --filter @onadiet/image test:integration` and
`pnpm --filter @onadiet/image test:perf`.

## Measured results

Measured on the corpus files by the integration test (indicative: exact bytes move with encoder versions, and
the test asserts invariants and margins rather than exact sizes). Floor-limited minimum per plan; SSIM is the
up-direction figure, where downscaled candidates are resampled back to the original geometry.

| Image (original)               | mode | `lowcarb` (floor 0.96) | `balanced` (0.90)  | `keto` (0.80)         |
| ------------------------------ | ---- | ---------------------- | ------------------ | --------------------- |
| photograph (421 KB JPEG)       | keep | 319 KB, SSIM 0.982     | 189 KB, 0.944      | 38 KB, 0.803 (avif) † |
| flat illustration (1.0 MB PNG) | auto | 25 KB, 0.986 (webp)    | 9 KB, 0.981 (webp) | 4 KB, 0.975 (avif)    |

† `keto` and `crash` switch format implicitly, so the photograph's `keto` cell is AVIF even in `keep` mode; the
mode column governs only the `lowcarb` and `balanced` cells.

On the photograph the floors bind and both bytes and quality fall monotonically across plans. On flat graphics
the format switch dominates and savings run to 95 to 99 percent at SSIM around 0.98. The full table and caveats
are in the [images guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/images.md).

## Source map

| File                 | Role                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `src/adapter.ts`     | `imageAdapter`: sniffing, `weigh`, the `slim` flow, format policy, winner choice, receipt wording |
| `src/levers.ts`      | one core `ImageLever` per candidate format, sharing one source decode, caching encoded bytes      |
| `src/image-codec.ts` | `sharpImageCodec`: decode, flattened RGB decode, four-format encode, resample, pixel cap          |
| `src/index.ts`       | the public exports                                                                                |

## License

Apache-2.0.
