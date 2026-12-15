# @onadiet/pdf

> The **PDF format adapter** for [onadiet](https://github.com/on-a-diet/onadiet) — put your PDFs on a diet,
> locally. Part of the `@onadiet/*` engine; you normally use the [`onadiet`](https://www.npmjs.com/package/onadiet)
> CLI (`diet report.pdf --to 5mb`), not this package directly.

## Contents

- [What it does](#what-it-does)
- [Where it sits](#where-it-sits)
- [Install and exports](#install-and-exports)
- [How `slim` works](#how-slim-works)
- [What can and cannot be slimmed](#what-can-and-cannot-be-slimmed)
- [What it stores and where](#what-it-stores-and-where)
- [Worked examples](#worked-examples)
- [Every outcome and error](#every-outcome-and-error)
- [What watches it](#what-watches-it)
- [Measured results](#measured-results)
- [Source map](#source-map)
- [License](#license)

## What it does

`@onadiet/pdf` implements the [`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core) `FormatAdapter`
seam for PDF files. It is three functions on one object, `pdfAdapter`:

| Function | Question it answers                                                         |
| -------- | --------------------------------------------------------------------------- |
| `detect` | Is this a PDF? (looks for a `%PDF-` header in the first 1,024 bytes)        |
| `weigh`  | Where are the bytes? (embedded images versus everything else)               |
| `slim`   | Make it smaller: hit a byte target, or slim as far as a quality plan allows |

The size comes out of **embedded raster images only**. Each eligible image is decoded, re-encoded as a JPEG
at a lower quality and/or smaller pixel size, scored against the original with SSIM (a perceptual similarity
score from 0 to 1), and written back into the same place in the document. Text, fonts, vector graphics, page
structure and every image the adapter does not understand are left exactly as they were.

Output is **standard PDF with JPEG (`DCTDecode`) images**. JPEG is the one lossy image filter that is valid
inside a PDF (WebP and AVIF cannot live in one), so that is the only thing this adapter ever writes. The pixel
work is done by [sharp](https://sharp.pixelplumbing.com/)/mozjpeg and the document is parsed and saved by
[pdf-lib](https://pdf-lib.js.org/) (MIT). Nothing is uploaded and no copyleft engine is bundled.

The safety rules are enforced inside `slim`, not left to the caller:

- an encrypted PDF is refused;
- a digitally signed PDF is refused unless the caller passes `allowSigned: true`;
- the adapter never returns a file that is as big as or bigger than the input;
- a file that already meets the target is returned untouched (`output: null`);
- `slim` always resolves with a typed result and never throws for a bad input, a bad request or a
  cancellation.

## Where it sits

```text
 diet report.pdf --to 5mb                      your code
        |                                          |
        v                                          v
  +-----------+   detect()    +------------------------------+
  | onadiet   |-------------> |  @onadiet/pdf   pdfAdapter   |   this package
  | CLI       |   slim()      |  detect | weigh | slim       |
  +-----------+               +--------------+---------------+
                                             | uses
                     +-----------------------+-----------------------+
                     v                       v                       v
              pdf-lib (parse,          sharp/mozjpeg           @onadiet/core
              find, replace,           (decode, encode,        resolvePlan, ladderForPlan,
              save)                    resample)               provisionalFloor, searchSize,
                                                               ssimMetric, OnadietError
```

`@onadiet/core` is the pure decision engine: it knows nothing about PDFs or pixels, and drives each image only
through an injected `ImageLever`. This package supplies the PDF-specific parts: finding images, a JPEG codec
(`ImageCodec`), the SSIM `QualityMetric` re-exported from core, and the replace-in-place step. Core never
depends on this package. The CLI picks an adapter by calling each one's `detect` (PDF first, then image, then
SVG) and performs all file reading and writing; this adapter only receives and returns bytes. For the sibling
adapters see [`@onadiet/image`](https://www.npmjs.com/package/@onadiet/image) and
[`@onadiet/svg`](https://www.npmjs.com/package/@onadiet/svg).

## Install and exports

```bash
npm install @onadiet/pdf @onadiet/core
```

Node 22 or newer. The package ships both ESM and CommonJS builds.

| Export             | What it is                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `pdfAdapter`       | `FormatAdapter`: `kind: 'pdf'`, `detect`, `weigh`, `slim`                                     |
| `sharpImageCodec`  | `ImageCodec` (`kind: 'sharp-jpeg'`): decode any sharp-readable image, encode JPEG via mozjpeg |
| `ssimMetric`       | `QualityMetric`: mean SSIM over 8x8 luma blocks (re-exported from `@onadiet/core`)            |
| `PDF_ADAPTER_KIND` | the constant `'pdf'`                                                                          |

The low-level pdf-lib helpers (`findImages`, `imageByteTotal`, `replaceImageWithJpeg`, `hasSignature`) are
deliberately not exported: they would leak pdf-lib types onto consumers.

## How `slim` works

```text
 input bytes, SlimRequest { plan, targetBytes?, floor?, allowSigned?, fast?, signal? }
      |
      v
 1. LOAD        header check -> pdf-lib parse -> encrypted?
      |            no %PDF- header / parse error  -> UNSUPPORTED_INPUT
      |            encrypted                      -> ENCRYPTED_PDF
      v
 2. SIGN GUARD  signature present and allowSigned !== true -> SIGNED_PDF
      |
      v
 3. PLAN        resolvePlan(plan) -> ladder (qualities x scales) and quality floor
      |         (request.floor overrides the plan's SSIM floor; floor 0 is floorless
      |          and also lifts the plan's minimum ppi, the readability floor)
      v
 4. FIND        every image XObject; keep only the eligible ones (next section)
      |         decode each eligible image once to a raster (kept for step 7)
      v
 5. SEARCH      core searchSize over one lever per image. A lever re-encodes at a
      |         (quality, scale) point, decodes it back, resamples to the original
      |         size and scores SSIM. Evaluations are memoized per quality:scale.
      |         The search keeps only points whose SSIM >= floor and whose effective
      |         resolution (image ppi x scale) is >= the plan's minimum ppi (scale 1 is
      |         always allowed), and (with a target)
      |         greedily takes the largest saving until the total fits.
      v
      +-- already-under        -> kept original ("already under target")
      +-- infeasible-floor-hit -> TARGET_INFEASIBLE (names the quality and readability floors)
      +-- infeasible           -> TARGET_INFEASIBLE (even the most aggressive point misses)
      |
      v  (under-target or slimmed-plan-only)
 6. APPLY       re-encode each chosen image, replace its stream in place
      |         (Width/Height/Length/BitsPerComponent/Filter=DCTDecode/ColorSpace set,
      |          SMask/DecodeParms/Decode dropped)
      |         nothing applied, no eligible image  -> kept original
      |                                   ("no images it can safely re-encode")
      |         nothing applied, eligible images    -> kept original
      |                                   ("couldn't make the existing images smaller
      |                                    within the plan's settings")
      |         (this check runs before saving)
      v
 7. VERIFY      doc.save(updateFieldAppearances: false), then two checks:
      |         output >= input bytes            -> kept original ("result was not smaller")
      |         over targetBytes                  -> TARGET_INFEASIBLE
      v
   { outcome: { ok: true, keptOriginal: false, ... }, output: Uint8Array }
```

Notes on the steps:

- **The search is the core's, not this package's.** The ladder and floor come from the plan (see the plan
  table in the [PDF guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/pdf.md)). `cleanse` has an
  empty quality ladder and a floor of 1, so on a PDF it never re-encodes anything and reports one of the two
  "nothing applied" kept-original reasons: `kept original (no images it can safely re-encode)` when no image
  is eligible, otherwise `kept original (couldn't make the existing images smaller within the plan's settings)`.
- **`fast: true`** evaluates only each image's gentlest ladder point (one encode and SSIM per image) and
  verifies the floor, instead of walking the whole ladder. It is ignored when `targetBytes` is set.
- **`signal`** (an `AbortSignal`) is checked after the file is parsed, before each image is decoded, between
  ladder evaluations and between applied images. An abort becomes an `ABORTED` result and nothing is produced.
- **Cost order matters:** every eligible image is decoded before the already-under-target check, so even a
  no-op `slim` on a large deck pays for the decodes.
- **Pixel cap:** decoding refuses images whose decoded size would exceed 100 megapixels, so a small file that
  claims huge dimensions cannot balloon memory.
- **Transparency in the codec:** the JPEG encoder composites alpha onto white (it cannot store transparency),
  and keeps grayscale sources as one channel so a grayscale scan does not triple in size.

## What can and cannot be slimmed

An image is slimmed only when re-encoding it provably cannot change what the page shows other than through the
measured quality loss. The rule lives in `isSimplySlimmable` in `src/pdf-images.ts`:

| An image is slimmable when ALL of these hold                                                            | Why                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| it is an image XObject stream (`/Subtype /Image`)                                                       | the only place a page's pictures live in this model                                                                                       |
| its `/Filter` is the name `DCTDecode` or the one-element array `[ /DCTDecode ]` (a plain JPEG)          | chained filters and other codecs are not round-tripped; many producers write the array form                                               |
| it has no decode parameters: `/DecodeParms` is absent, `null`, or `[ null ]`                            | a real parameters dictionary (for example `ColorTransform`) changes how a viewer decodes the JPEG, and the codec would not honour it      |
| its `/ColorSpace` is `DeviceRGB`, `DeviceGray`, or `[ /ICCBased stream ]` with the stream's `/N` 3 or 1 | the colour-space entry is kept exactly as it is (the same profile object), so the samples keep their meaning; the profile is never parsed |
| if it has `/BitsPerComponent`, that is 8                                                                | the codec reads and writes 8-bit samples only                                                                                             |
| the JPEG has as many channels as its colour space declares                                              | a gray JPEG under an RGB colour space (or the reverse) is malformed, so it is skipped after decode                                        |
| it has no `/SMask` (soft mask), no `/Mask`, and no `/Decode` remap                                      | re-encoding would lose transparency or invert colours                                                                                     |
| it decodes to 1 or 3 channels                                                                           | anything else is skipped after decode                                                                                                     |
| it decodes at all                                                                                       | an unreadable (corrupt) image is skipped, not an error                                                                                    |

Everything else is left **byte for byte**, including: Flate-compressed (lossless) images, ICC-based CMYK
(`/N 4`), Indexed, Separation, DeviceN, Lab and CalRGB/CalGray images, images with soft masks or colour-key masks, inline images (`BI`/`ID`/`EI` in a content
stream), fonts, text, vector art and document structure. `weigh` counts every image XObject stream as
"embedded images" (including the ones `slim` will not touch), so the `weigh` split is an upper bound on what
can be saved, not a promise. Inline images are not XObjects and fall into the "other" bucket.

What this means in practice:

- A scan or photo deck whose pictures are plain JPEGs shrinks a lot.
- A text-only or vector-only PDF has nothing to slim. With a plan only, you get
  `kept original (no images it can safely re-encode)`; with a byte target below its size you get
  `TARGET_INFEASIBLE`.
- A mixed file (some Flate or masked images) shrinks by the slimmable fraction only, and the rest still counts
  toward the size the target must reach.
- The floor, not the target, is usually what stops a hard request. The receipt says which one.

## What it stores and where

Nothing. `pdfAdapter` is a pure byte-in, byte-out adapter:

- It reads no files, writes no files, and opens no network connections. The CLI (or your code) does the file
  I/O, and the CLI writes the result atomically and never over the original.
- It keeps no cache between calls. The only memory is per call: the decoded rasters of the eligible images
  (needed again at the apply step) and a per-image memo of encode results keyed by `quality:scale`. All of it
  is garbage once `slim` returns.
- The input `Uint8Array` is never modified. A fresh `Uint8Array` is returned as `output`.

Because every eligible image's raster is held at once, peak memory on a very image-heavy file scales with the
total decoded pixel count.

## Worked examples

Run these as ES modules (Node 22+, top-level `await`).

### Detect and weigh

```ts
import { readFile } from 'node:fs/promises'
import { pdfAdapter } from '@onadiet/pdf'

const input = new Uint8Array(await readFile('report.pdf'))

if (!pdfAdapter.detect(input)) throw new Error('not a PDF')

const weight = await pdfAdapter.weigh(input)
console.log(weight)
```

Illustrative result shape (the numbers here are made up; `weigh` reports the real ones):

```json
{
  "bytes": 9023477,
  "causes": [
    { "label": "embedded images", "bytes": 8200000 },
    { "label": "other (structure, fonts, text)", "bytes": 823477 }
  ]
}
```

`weigh` rejects (throws an `OnadietError`) for a non-PDF (`UNSUPPORTED_INPUT`), for a PDF that pdf-lib cannot
parse (`UNSUPPORTED_INPUT`, `Could not parse PDF: ...`), and for an encrypted PDF (`ENCRYPTED_PDF`). Unlike `slim`, it does not return a result object.

### Slim to a byte target

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { parseSize } from '@onadiet/core'
import { pdfAdapter } from '@onadiet/pdf'

const input = new Uint8Array(await readFile('report.pdf'))

const result = await pdfAdapter.slim(input, {
  plan: 'balanced',
  targetBytes: parseSize('5mb'),
})

if (result.outcome.ok && result.output !== null) {
  await writeFile('report-balanced-diet.pdf', result.output) // never overwrite the original
  console.log(result.outcome)
} else if (result.outcome.ok) {
  console.log('nothing to write:', result.outcome.method) // kept the original
} else {
  console.error(result.outcome.reason, result.outcome.detail)
}
```

Illustrative success shape (invented numbers):

```json
{
  "ok": true,
  "inputBytes": 9023477,
  "outputBytes": 4811230,
  "plan": "balanced",
  "method": "re-encoded 143 images: q85, q80@85%, q75",
  "keptOriginal": false
}
```

The `method` string lists each distinct operating point used: `q<quality>` and, when downscaled,
`@<percent>%` of the original width.

### Slim to a plan only, cancellable, with an override

```ts
import { pdfAdapter } from '@onadiet/pdf'

// `input` as above. No targetBytes: slim as far as the plan's quality floor allows.
const result = await pdfAdapter.slim(input, {
  plan: 'lowcarb', // visually-lossless floor
  signal: AbortSignal.timeout(30_000), // stop after 30 s with ABORTED
})

// A signed PDF is refused unless you opt in (re-saving invalidates the signature):
const signed = await pdfAdapter.slim(input, { plan: 'balanced', allowSigned: true })
```

**Readability floor.** On top of the SSIM floor, no page image is downscaled below a per-plan minimum effective
resolution: `lowcarb` 200 ppi, `balanced` 150, `keto` 120, `cleanse` and `crash` none. The adapter reads each
page's content stream to learn the size every image is drawn at (an image never drawn, or on a page whose content
it cannot read, is assumed to fill its page: the larger of its MediaBox and CropBox, which is the figure the receipt
reports). A page image is downscaled only when every drawing of it was measured; otherwise it is re-encoded at full
size. Anything doubtful counts as unreadable: an unsupported filter, a malformed `cm` or `Do`, a name over 127
bytes, nesting or work past the per-page or per-document budgets, or a page whose own objects are the wrong type
(which makes every image in the document assumed). The page tree is walked iteratively with a visited set, a depth
cap of 32 and a cap of 10,000 pages; a shared subtree, a cycle, a cap or a malformed node assumes every image, as does
exhausting the document-wide work budget (which meters scanned bytes, inflate attempts, page-tree nodes, resource
entries and reachable-image iterations). Resolution is compared and reported in whole ppi. The pixel size is read
from the decoded image, never from its dictionary: an image whose dictionary disagrees with its pixels is left
untouched on every plan. Scale 1 is always allowed, so an image already below the minimum is only re-encoded. Known limit: images drawn only inside annotation appearances, tiling patterns, Type3 glyphs or soft-mask groups are not walked, so one used only there is assumed to fill its page, and one also drawn normally takes the size it is drawn at normally. Measurement hands control back to the event loop regularly, so a `signal` (such as `AbortSignal.timeout`) cancels it mid-way. A successful slim reports `outcome.readability` (`minPpi`, absent when no readability floor applied: the `crash` plan or a floorless request (`floor: 0`, `--force`); `lowestPpi`
among the re-encoded images, in whole ppi; and `assumedPlacements`). The full description is in the
[PDF guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/pdf.md#the-readability-floor).

Request fields this adapter reads: `plan`, `targetBytes`, `floor` (the SSIM floor; `0` also lifts the readability floor), `allowSigned`, `fast`, `signal`. `format` and
`serialFormats` are for the image adapter and are ignored here.

## Every outcome and error

`slim` returns `{ outcome, output }`. When `outcome.ok` is true and `keptOriginal` is true, or when `ok` is
false, `output` is `null` and nothing should be written. The CLI prints a failure as
`<file>: <REASON> — <detail>` and a kept original as `<file>: <method> — nothing smaller to write.`; a success
reads `slimmed <file>: <in> → <out> (<N>% off, <method>) → <path>`. CLI exit codes: `TARGET_INFEASIBLE` is 1,
`UNKNOWN_PLAN` and `INVALID_SIZE` are 3, `SIGNED_PDF` is 4, everything else is 2.

### Kept-original successes (`ok: true`, `keptOriginal: true`)

| `method` text                                                                          | When                                                                                                                                                                   |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kept original (already under target)`                                                 | the whole file is already at or under `targetBytes`                                                                                                                    |
| `kept original (no images it can safely re-encode)`                                    | no image in the file is eligible and decodable (see the eligibility table), so nothing could be re-encoded                                                             |
| `kept original (couldn't make the existing images smaller within the plan's settings)` | eligible images exist, but no candidate was both smaller than the original and above the floor; this is also what `cleanse` reports on a file that has eligible images |
| `kept original (result was not smaller)`                                               | the rebuilt file came out the same size or bigger, so it is discarded                                                                                                  |

### Failures (`ok: false`)

| `reason`            | Receipt text (`detail`)                                                                                                                                                                                                                                      | When                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `UNSUPPORTED_INPUT` | `Not a PDF (no %PDF- header).`                                                                                                                                                                                                                               | no `%PDF-` in the first 1,024 bytes                                                                               |
| `UNSUPPORTED_INPUT` | `Could not parse PDF: <parser message>`                                                                                                                                                                                                                      | pdf-lib cannot parse it                                                                                           |
| `UNSUPPORTED_INPUT` | `Could not decode image: <message>` or `Could not slim PDF: <message>`                                                                                                                                                                                       | an unexpected failure while applying changes (images that fail to decode during the scan are skipped, not failed) |
| `ENCRYPTED_PDF`     | `Encrypted/password-protected PDF.`                                                                                                                                                                                                                          | the document is encrypted                                                                                         |
| `SIGNED_PDF`        | `Signed PDF — re-saving would invalidate the signature. Pass allowSigned to override.`                                                                                                                                                                       | signature detected and `allowSigned` is not `true`                                                                |
| `TARGET_INFEASIBLE` | `Smallest while holding the <plan> quality floor and keeping small print readable (≥ <P> ppi) is ~<N> bytes. Try a more aggressive plan (keto/crash), no floor (--force), or a higher target.` (the ppi clause is omitted when no readability floor applies) | a floor, not the ladder, blocked the target: dropping the SSIM and readability floors would have reached it       |
| `TARGET_INFEASIBLE` | `Can't reach the target even at this plan's most aggressive settings (smallest ~<N> bytes).`                                                                                                                                                                 | even without the floor the plan's ladder cannot reach the target (or the file has no slimmable images)            |
| `TARGET_INFEASIBLE` | `Best result <N> bytes is still over the <T>-byte target.`                                                                                                                                                                                                   | the rebuilt file, after the real save, is over the target                                                         |
| `UNKNOWN_PLAN`      | `Unknown diet plan: "<name>". Try: cleanse, balanced, lowcarb, keto, crash.`                                                                                                                                                                                 | the plan name is not recognised                                                                                   |
| `INVALID_SIZE`      | `floor must be between 0 and 1, got <x>` or `targetBytes must be a positive number, got <x>`                                                                                                                                                                 | an out-of-range `floor` or a non-positive `targetBytes`                                                           |
| `ABORTED`           | `The slim was aborted (cancellation or timeout).`                                                                                                                                                                                                            | the `signal` aborted at any check point; nothing is produced                                                      |

Signature detection is deliberately cautious: any of the AcroForm `SigFlags` "signatures exist" bit, an
AcroForm field of type `/Sig` (searched through nested `/Kids`, depth-limited), or a document `/Perms` entry
counts as signed. When unsure it refuses.

`NOT_IMPLEMENTED` is a declared error code that this adapter never produces.

## What watches it

| Check                                                 | Where                                                                                                 | What it asserts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FormatAdapter` conformance (from `@onadiet/testkit`) | `tests/adapter.test.ts`                                                                               | kind is set; detect accepts a PDF and rejects other bytes; `weigh` causes sum to the total; `weigh` of junk throws `OnadietError`; `slim` never grows the file; `slim` of junk returns `ok: false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ImageCodec` and `QualityMetric` conformance          | `tests/image-codec.test.ts`                                                                           | the JPEG codec and `ssimMetric` pass the shared seam spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Placement reader (readability floor)                  | `tests/placement.test.ts`, `tests/content-stream.test.ts`                                             | exact ppi from `cm`; nested forms with `/Matrix`; rotation; several drawings (lowest wins); full-page assumption for undrawn images; fallback for an oversize, malformed, unsupported-filter or recursive stream; malformed `cm`/`Do` and over-long names fail closed; page-level read errors poison every image; per-page and one document-wide work budget (shared dictionaries, many reachable images, poisoned pages, a huge `/Matrix`, failed inflates); iterative page-tree walk (shared subtree, cycle, depth and page caps, inherited attributes); an assumed or missing placement is re-encoded at full size only; an overflowing drawn size is 0 ppi; cm and form-matrix composition order; inline images, strings and comments never mistaken for drawings                                                                                                                                                                                                                                                             |
| Adapter unit tests                                    | `tests/adapter.test.ts`, `tests/slim.test.ts`                                                         | `detect` after leading junk; error mapping (non-PDF, encrypted, parse failure); byte target hit; plan-only slimming; floor really binds; grayscale stays grayscale; multi-image; signed refused / `allowSigned`; encrypted refused; infeasible target; already-under; text-only kept; soft-masked image skipped; abort; invalid floor and unknown plan map to failures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Image enumeration, signature and lever tests          | `tests/pdf-images.test.ts`, `tests/levers.test.ts`, `tests/image-codec.test.ts`, `tests/slim.test.ts` | enumeration finds an image with its dimensions and byte size; a plain `DCTDecode` image is slimmable and a soft-masked one is not; the array filter form `[ /DCTDecode ]` is accepted; ICC-based RGB (`/N 3`) and gray (`/N 1`) images are accepted and slimmed with the colour-space object unchanged, while `/N 4`, Indexed, Separation, Lab and Cal colour spaces, an ICC image with decode parameters, and a bit depth other than 8 are rejected; decoding returns the stored samples even when the JPEG embeds its own profile; CMYK JPEG data under a gray or RGB colour space, and a gray JPEG under DeviceRGB, are left untouched; a filter chain and real decode parameters (plain or array form) are rejected; a signed PDF is detected by `SigFlags` and a plain one is not; one lever per slimmable image, soft-masked images skipped, evaluations memoized. Signature detection through `/Sig` fields, `/Kids` and `/Perms`, the `/Mask` and `/Decode` variants, and the decode-failure path have no dedicated test. |
| Replace-in-place probe                                | `tests/integration/image-replace.probe.test.ts`                                                       | on a generated one-image PDF, replacing the image stream by hand (sharp and pdf-lib, not through `slim`) gives a smaller, re-parseable PDF with the same page count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Golden corpus                                         | `tests/integration/golden-corpus.integration.test.ts`                                                 | on a real 60-page, 224-image public deck: smaller and structurally intact; honest floor-naming refusal; a more aggressive plan reaches a target the default cannot; plan floors bind monotonically; non-slimmable images left byte for byte; `cleanse` keeps the original; input never mutated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The corpus and its provenance rules are described in the
[corpus README](https://github.com/on-a-diet/onadiet/blob/main/packages/pdf/tests/integration/corpus/README.md).

In CI ([`ci.yml`](https://github.com/on-a-diet/onadiet/blob/main/.github/workflows/ci.yml)):

- the **`check`** job (Node 22 and 24) runs lint, format check, typecheck, the unit tests above, the build and a
  smoke test that imports the built packages under ESM and CommonJS (so a broken `sharp` native install fails
  there);
- the **`integration`** job runs the golden corpus. The full PDF deck is path-gated: it runs when
  `packages/pdf/**`, `packages/core/**`, the lockfile or the workflow changes, and always on `main`. The CLI
  folder corpus exercises this adapter end to end on every run.

Locally: `pnpm --filter @onadiet/pdf test` and `pnpm --filter @onadiet/pdf test:integration`.

## Measured results

These come from the golden-corpus run on the real 224-image deck (measured, not promised; the test asserts
ordering and margins, not exact bytes). Floor-limited, plan-only savings of the whole file:

| Plan       | SSIM floor | Saved                    |
| ---------- | ---------- | ------------------------ |
| `cleanse`  | 1.0        | about 0% (kept original) |
| `lowcarb`  | 0.96       | about 6%                 |
| `balanced` | 0.90       | about 37%                |
| `keto`     | 0.80       | about 48%                |
| `crash`    | none       | about 64%                |

The integration test asserts the `cleanse` no-op and the ordering `lowcarb` > `balanced` > `keto`; the `cleanse`
and `crash` endpoints are recorded measurements only. More detail is in the
[PDF guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/pdf.md). Savings on your own files depend
on how many of their images are plain JPEGs.

## Source map

| File                    | Role                                                                             |
| ----------------------- | -------------------------------------------------------------------------------- |
| `src/adapter.ts`        | `pdfAdapter`: header scan, load and guards, the `slim` flow, receipt wording     |
| `src/pdf-images.ts`     | find image XObjects, the eligibility rule, replace-in-place, signature detection |
| `src/levers.ts`         | builds one core `ImageLever` per eligible image (decode once, memoized evaluate) |
| `src/placement.ts`      | reads page content streams to find each image's drawn size, so its effective ppi |
| `src/content-stream.ts` | bounded content-stream tokenizer behind the placement reader                     |
| `src/image-codec.ts`    | `sharpImageCodec`: JPEG-only sharp/mozjpeg codec, pixel cap, resample            |
| `src/index.ts`          | the public exports                                                               |

## License

Apache-2.0.
