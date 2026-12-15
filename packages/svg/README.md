# @onadiet/svg

> The **SVG format adapter** for [onadiet](https://github.com/on-a-diet/onadiet) — put your SVGs on a diet,
> locally. Part of the `@onadiet/*` engine; you normally use the
> [`onadiet`](https://www.npmjs.com/package/onadiet) CLI (`diet icon.svg`), not this package directly.

## Contents

- [What it does](#what-it-does)
- [Where it sits](#where-it-sits)
- [Install and exports](#install-and-exports)
- [How `slim` works](#how-slim-works)
- [What can and cannot be slimmed](#what-can-and-cannot-be-slimmed)
- [How plans map to svgo](#how-plans-map-to-svgo)
- [What it stores and where](#what-it-stores-and-where)
- [Worked examples](#worked-examples)
- [Every outcome and error](#every-outcome-and-error)
- [What watches it](#what-watches-it)
- [Measured results](#measured-results)
- [Source map](#source-map)
- [License](#license)

## What it does

`@onadiet/svg` implements the [`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core) `FormatAdapter`
seam for SVG vector files. It is three functions on one object, `svgAdapter`:

| Function | Question it answers                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------- |
| `detect` | Is this really an SVG? (structure sniff: the first real element must be `<svg>`, not just the extension) |
| `weigh`  | What is it? (byte size, dimensions and element count)                                                    |
| `slim`   | Make it smaller by running [svgo](https://github.com/svg/svgo) at a plan-derived aggressiveness          |

SVG is a vector format, so this adapter has none of the raster machinery: no decoding to pixels, no SSIM
quality floor, no downscaling, and no size search. The size levers are stripping cruft that does not render
(editor metadata, comments, empty containers) and reducing number precision in paths and attributes. Output is
always SVG text, never a raster. The `cleanse` plan is genuinely lossless: it removes cruft and leaves geometry
untouched.

The safety rules are enforced inside `slim`:

- the adapter never returns a file as big as or bigger than the input;
- a file svgo cannot shrink, or that is already under the target, is kept (`output: null`);
- a file that is not valid UTF-8 is refused rather than silently corrupted;
- `slim` resolves with a typed result for a non-SVG, unparseable or non-UTF-8 input, for an unknown plan or a
  bad byte target, and for cancellation; it never throws.

It is a size tool, not a sanitizer: `<script>` elements and event-handler attributes are preserved (a unit test
locks this). Do not treat the output as safe to embed because it went through onadiet.

## Where it sits

```text
 diet icon.svg                                 your code
        |                                          |
        v                                          v
  +-----------+   detect()    +-------------------------------+
  | onadiet   |-------------> |   @onadiet/svg   svgAdapter   |   this package
  | CLI       |   slim()      |   detect | weigh | slim       |
  +-----------+               +---------------+---------------+
                                              | uses
                          +-------------------+-------------------+
                          v                                       v
                   svgo (optimize)                          @onadiet/core
                   plan -> config                           resolvePlan, throwIfAborted,
                                                            OnadietError
```

`@onadiet/core` is the pure decision engine; this package uses only its plan resolution and error types, not
its size search. Core never depends on this package. The CLI selects an adapter by calling each one's `detect`
(PDF first, then image, then SVG) and does all file reading and writing; this adapter only receives and returns
bytes. See also [`@onadiet/pdf`](https://www.npmjs.com/package/@onadiet/pdf) and
[`@onadiet/image`](https://www.npmjs.com/package/@onadiet/image).

## Install and exports

```bash
npm install @onadiet/svg @onadiet/core
```

Node 22 or newer. The package ships both ESM and CommonJS builds.

| Export          | What it is                                                                           |
| --------------- | ------------------------------------------------------------------------------------ |
| `svgAdapter`    | `FormatAdapter`: `kind: 'svg'`, `detect`, `weigh`, `slim`                            |
| `looksLikeSvg`  | `(bytes) => boolean`, the structure-based detection `detect` uses                    |
| `configForPlan` | `(plan) => svgo Config`, the svgo configuration a plan maps to (advanced)            |
| `optimizeSvg`   | `(svgText, plan) => string`, the bare svgo pass without any safety guards (advanced) |

`optimizeSvg` throws an `OnadietError` (`UNSUPPORTED_INPUT`) when svgo cannot parse the input. It has none of
the never-bigger, target or UTF-8 guards: use `svgAdapter.slim` unless you want the raw optimizer.

## How `slim` works

```text
 input bytes, SlimRequest { plan, targetBytes?, signal? }
      |
      v
 1. SNIFF       skip BOM, XML declaration, DOCTYPE and comments in the first 64 KiB;
      |         the first real element must be <svg>  -> else UNSUPPORTED_INPUT
      v
 2. PLAN        resolvePlan(plan)
      |
      v
 3. SHORT CUT   targetBytes set and input already <= target -> kept original
      |
      v
 4. DECODE      strict UTF-8 decode -> invalid UTF-8 -> UNSUPPORTED_INPUT
      |         (re-encoding is UTF-8, so a lenient decode would corrupt a Latin-1 file)
      v
 5. OPTIMIZE    one svgo pass (multipass) with the plan's configuration
      |         svgo cannot parse -> UNSUPPORTED_INPUT
      |         signal aborted    -> ABORTED
      v
 6. VERIFY      output >= input bytes        -> kept original ("already optimized")
      |         output > targetBytes         -> TARGET_INFEASIBLE (try keto/crash)
      v
   { outcome: { ok: true, keptOriginal: false, method: "svgo balanced", ... }, output }
```

There is no search loop. SVG optimization is deterministic and fast, so a request is one optimize pass at the
plan's setting followed by the guards. If a plan does not reach a target, the adapter says so and points at a
more aggressive plan instead of iterating. The `floor` request field has no meaning for vectors and is ignored.

## What can and cannot be slimmed

| Case                                                      | Result                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Editor exports with metadata, editor namespaces, comments | stripped under every plan, including lossless `cleanse`                                    |
| Paths and attributes with many decimal places             | shrunk by precision reduction under `lowcarb`, `balanced`, `keto`, `crash` (not `cleanse`) |
| An already-minified SVG                                   | kept original; the adapter never writes a bigger file                                      |
| A path-only SVG with no cruft under `cleanse`             | kept original: `cleanse` never touches geometry                                            |
| Non-UTF-8 SVG (for example a declared ISO-8859-1 file)    | refused with `UNSUPPORTED_INPUT`; re-save it as UTF-8                                      |
| HTML or XHTML that merely embeds an `<svg>`               | not detected as an SVG (the root element must be `<svg>`)                                  |
| A very long prolog (more than 64 KiB before the root)     | not detected as an SVG                                                                     |
| `<script>`, event handlers                                | preserved, by design (not a sanitizer)                                                     |
| Embedded raster images inside the SVG                     | untouched; this adapter does not re-encode them                                            |
| Compressed `.svgz`                                        | not detected (the sniff reads text)                                                        |

`detect` and `weigh` decode leniently because they never rewrite bytes. Only `slim` is strict.

## How plans map to svgo

Float precision is the quality knob: higher precision means a larger file closer to the source geometry.

| Plan       | svgo configuration (from `src/optimize.ts`)                             | Effect                                  |
| ---------- | ----------------------------------------------------------------------- | --------------------------------------- |
| `cleanse`  | an explicit list of cruft-only plugins, no `preset-default` (see below) | rendering-identical, geometry untouched |
| `lowcarb`  | `preset-default` at float precision 5                                   | visually lossless                       |
| `balanced` | `preset-default` at float precision 3                                   | the default                             |
| `keto`     | `preset-default` at float precision 2, plus `reusePaths`                | aggressive                              |
| `crash`    | `preset-default` at float precision 1, plus `reusePaths`                | tiny, visible rounding possible         |

All plans run svgo with `multipass` on. The `cleanse` plugin list is `removeComments`, `removeMetadata`,
`removeEditorsNSData`, `removeDoctype`, `removeXMLProcInst`, `cleanupAttrs`, `removeEmptyAttrs`,
`removeEmptyText`, `removeEmptyContainers`, `removeUnusedNS`. `preset-default` is svgo's curated plugin set; its
number and path optimizers are why `cleanse` avoids it (they would round coordinates). The adapter does not
enable svgo's `removeScripts`, `removeViewBox`, `removeDimensions`, `removeTitle` or `removeDesc` beyond what the
preset itself does, because those change behavior, scaling or accessibility.

## What it stores and where

Nothing. `svgAdapter` is a pure byte-in, byte-out adapter:

- It reads no files, writes no files, and opens no network connections. The CLI (or your code) does the file
  I/O; the CLI writes atomically and never over the original.
- It keeps no cache and no state between calls. Within a call it holds the decoded text and svgo's result.
- The input `Uint8Array` is never modified.

## Worked examples

Run these as ES modules (Node 22+, top-level `await`).

### Detect and weigh

```ts
import { readFile } from 'node:fs/promises'
import { looksLikeSvg, svgAdapter } from '@onadiet/svg'

const input = new Uint8Array(await readFile('icon.svg'))

console.log(looksLikeSvg(input)) // true
console.log(svgAdapter.detect(input)) // true, same check

const weight = await svgAdapter.weigh(input)
console.log(weight)
```

Illustrative result shape (invented numbers). An SVG has one cause whose label carries dimensions (from
`width` and `height`, else the `viewBox`) and an element count:

```json
{
  "bytes": 2400,
  "causes": [{ "label": "120×120 svg, 7 elements", "bytes": 2400 }]
}
```

`weigh` throws an `OnadietError` with code `UNSUPPORTED_INPUT` for a non-SVG. It does not report cruft
separately; that split is not computed.

### Slim

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { svgAdapter } from '@onadiet/svg'

const input = new Uint8Array(await readFile('icon.svg'))

const result = await svgAdapter.slim(input, { plan: 'balanced' })

if (result.outcome.ok && result.output !== null) {
  await writeFile('icon-balanced-diet.svg', result.output) // never overwrite the original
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
  "inputBytes": 2400,
  "outputBytes": 680,
  "plan": "balanced",
  "method": "svgo balanced",
  "keptOriginal": false
}
```

Under `cleanse` the `method` is `svgo cleanse (rendering-identical: cruft removed, geometry untouched)`.

### Slim to a byte target

```ts
import { parseSize } from '@onadiet/core'
import { svgAdapter } from '@onadiet/svg'

// `input` as above. If balanced cannot reach 1 KB you get TARGET_INFEASIBLE, not a silent miss.
const result = await svgAdapter.slim(input, {
  plan: 'balanced',
  targetBytes: parseSize('1kb'),
})
```

Request fields this adapter reads: `plan`, `targetBytes`, `signal`. Everything else (`floor`, `allowSigned`,
`format`, `fast`, `serialFormats`) is ignored.

## Every outcome and error

`slim` returns `{ outcome, output }`. When `ok` is true and `keptOriginal` is true, or when `ok` is false,
`output` is `null` and nothing should be written. The CLI prints a failure as `<file>: <REASON> — <detail>` and
a kept original as `<file>: <method> — nothing smaller to write.`; a success reads
`slimmed <file>: <in> → <out> (<N>% off, <method>) → <path>`. CLI exit codes: `TARGET_INFEASIBLE` is 1,
`UNKNOWN_PLAN` and `INVALID_SIZE` are 3, everything else is 2.

### Kept-original successes (`ok: true`, `keptOriginal: true`)

| `method` text                                         | When                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------ |
| `kept original (already under target)`                | `targetBytes` is set and the input is already at or under it |
| `kept original (already optimized — nothing to trim)` | svgo's output was the same size or bigger                    |

### Failures (`ok: false`)

| `reason`            | Receipt text (`detail`)                                                                                                                    | When                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `UNSUPPORTED_INPUT` | `Not an SVG (expected an <svg> root element).`                                                                                             | the sniff finds no `<svg>` root                               |
| `UNSUPPORTED_INPUT` | `SVG is not valid UTF-8 (a legacy/declared non-UTF-8 encoding). Re-save it as UTF-8 and try again.`                                        | strict UTF-8 decode fails                                     |
| `UNSUPPORTED_INPUT` | `Could not parse SVG: <svgo message>` or `Could not optimize SVG: <message>`                                                               | svgo cannot parse the markup, or any other failure            |
| `UNKNOWN_PLAN`      | `Unknown diet plan: "<name>". Try: cleanse, balanced, lowcarb, keto, crash.`                                                               | the plan name is not recognised (checked after the SVG sniff) |
| `INVALID_SIZE`      | `targetBytes must be a positive number, got <x>`                                                                                           | `targetBytes` is zero, negative or not finite                 |
| `TARGET_INFEASIBLE` | `<plan> optimizes this SVG to ~<N> bytes, over the <T>-byte target. Try a more aggressive plan (keto/crash) — SVG can only shrink so far.` | the plan's output is over `targetBytes`                       |
| `ABORTED`           | `The slim was aborted (cancellation or timeout).`                                                                                          | the `signal` aborted before the optimize pass                 |

`weigh` throws `UNSUPPORTED_INPUT` (`Not an SVG (expected an <svg> root element).`) for non-SVG input.

This adapter never produces `SIGNED_PDF`, `ENCRYPTED_PDF` or `NOT_IMPLEMENTED`.

## What watches it

| Check                                                 | Where                                              | What it asserts                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FormatAdapter` conformance (from `@onadiet/testkit`) | `tests/adapter.test.ts`                            | kind is set; detect accepts an SVG and rejects other bytes; `weigh` causes sum to the total; `weigh` of junk throws `OnadietError`; `slim` never grows the file; `slim` of junk returns `ok: false`; an unknown plan returns `UNKNOWN_PLAN` and a non-positive target returns `INVALID_SIZE` (failures, not throws)                                                              |
| Adapter unit tests                                    | `tests/adapter.test.ts`                            | detection with and without an XML declaration or BOM; rejects HTML embedding an `<svg>`; root must be first element; `weigh` wording; abort; plans (balanced, cleanse savings and no-op, crash beats lowcarb); kept original for minified input; feasible target; infeasible target wording; already-under; unsupported input; non-UTF-8 refusal; scripts and handlers preserved |
| Optimizer unit tests                                  | `tests/optimize.test.ts`                           | every plan has a config; shrinks editor exports and keeps valid markup; `cleanse` is rendering-identical and gentler than `balanced`; precision reduces monotonically by plan; typed error on unparseable markup                                                                                                                                                                 |
| Golden corpus                                         | `tests/integration/svg-corpus.integration.test.ts` | on an editor-style export: smaller valid SVG under every plan; `cleanse` strips comment, metadata and editor namespaces but keeps the drawing; monotonic size ladder; impossible target refused with `TARGET_INFEASIBLE`; input never mutated                                                                                                                                    |

The fixture and its provenance are described in the
[corpus README](https://github.com/on-a-diet/onadiet/blob/main/packages/svg/tests/integration/corpus/README.md).

In CI ([`ci.yml`](https://github.com/on-a-diet/onadiet/blob/main/.github/workflows/ci.yml)):

- the **`check`** job (Node 22 and 24) runs lint, format check, typecheck, the unit tests above, the build and a
  smoke test that imports the built packages under ESM and CommonJS;
- the **`integration`** job runs this package's golden corpus on every run.

Locally: `pnpm --filter @onadiet/svg test` and `pnpm --filter @onadiet/svg test:integration`.

## Measured results

Measured on the corpus fixture, a 2.4 KB hand-authored editor-style export (metadata, editor namespaces,
fractional bezier paths), by the golden-corpus run; the test asserts the ordering, not exact bytes:

| Plan       | Saved |
| ---------- | ----- |
| `cleanse`  | 58%   |
| `lowcarb`  | 71%   |
| `balanced` | 72%   |
| `keto`     | 75%   |
| `crash`    | 78%   |

The ladder is monotonic and `cleanse` is lossless. Savings on your files depend on how much cruft and
coordinate precision they carry; the
[images guide](https://github.com/on-a-diet/onadiet/blob/main/docs/guide/images.md) records the same figures.

## Source map

| File              | Role                                                                                |
| ----------------- | ----------------------------------------------------------------------------------- |
| `src/adapter.ts`  | `svgAdapter`: structure sniff, `weigh`, the `slim` flow and guards, receipt wording |
| `src/optimize.ts` | plan-to-svgo configuration table and the thin svgo wrapper                          |
| `src/index.ts`    | the public exports                                                                  |

## License

Apache-2.0.
