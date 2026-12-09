# @onadiet/testkit

**Private, never published.** Shared test utilities for the onadiet workspace. This README is for contributors
(people and agents) writing or reviewing tests; it is not part of the public API and no npm page exists for it.

## Contents

- [What it is and where it sits](#what-it-is-and-where-it-sits)
- [How a package uses it](#how-a-package-uses-it)
- [The conformance suites](#the-conformance-suites)
- [Worked example: adding a new adapter](#worked-example-adding-a-new-adapter)
- [Fixtures](#fixtures)
- [Perf helpers](#perf-helpers)
- [What it stores and where](#what-it-stores-and-where)
- [Failures and what they mean](#failures-and-what-they-mean)
- [What watches it](#what-watches-it)
- [Source map](#source-map)
- [License](#license)

## What it is and where it sits

onadiet's engine, [`@onadiet/core`](https://www.npmjs.com/package/@onadiet/core), is defined by pluggable
seams: `FormatAdapter` (one per file format), `ImageCodec` (encode and decode pixels) and `QualityMetric`
(score how close two images are). The project rule is that each seam has a **conformance suite** that every
implementation must pass, so a new adapter, codec or metric cannot quietly diverge from the contract. This
package holds those suites, plus a few deterministic fixtures and helpers the tests share.

```text
                  @onadiet/core            defines the seams (types) and the pure engine
                        ^
                        |  depends on (only dependency)
                  @onadiet/testkit         conformance suites + fixtures + perf helpers
                        ^
        +---------------+----------------+
        |               |                |
  @onadiet/pdf   @onadiet/image    @onadiet/svg     (and the CLI's perf suite)
   tests only      tests only        tests only     devDependency, never a runtime import
```

- It is a `devDependency` of the packages that use it and is never imported from `src/` code.
- It is **source-only**: `private: true`, `exports` points at `./src/index.ts`, and there is no build step, so
  the other packages' test runners (vitest) import the TypeScript directly. `vitest` is a peer dependency.
- It depends only on `@onadiet/core`. The reverse is not allowed: core cannot depend on testkit (that would be
  circular), which is why core keeps its own inline raster fixtures and why the `QualityMetric` suite for the
  shared SSIM metric is run from `@onadiet/pdf` instead (it has testkit).

## How a package uses it

Add `"@onadiet/testkit": "workspace:*"` to `devDependencies`, then call a suite at the top level of a test file
(not inside an `it`): each suite registers its own `describe` block with the shared tests.

| Package          | Suites it runs                                            | Where                                      |
| ---------------- | --------------------------------------------------------- | ------------------------------------------ |
| `@onadiet/pdf`   | `runFormatAdapterConformance`                             | `packages/pdf/tests/adapter.test.ts`       |
| `@onadiet/pdf`   | `runImageCodecConformance`, `runQualityMetricConformance` | `packages/pdf/tests/image-codec.test.ts`   |
| `@onadiet/image` | `runFormatAdapterConformance`                             | `packages/image/tests/adapter.test.ts`     |
| `@onadiet/image` | `runImageCodecConformance`                                | `packages/image/tests/image-codec.test.ts` |
| `@onadiet/svg`   | `runFormatAdapterConformance`                             | `packages/svg/tests/adapter.test.ts`       |
| image and CLI    | perf helpers                                              | `tests/perf/*.perf.test.ts` in each        |

## The conformance suites

All three are exported from `src/conformance.ts`. The title of each `describe` block is
`<Seam> conformance: <name>`, where `name` is the label you pass.

### `runQualityMetricConformance(name, metric)`

For any `QualityMetric`. Uses a 32 by 32 gradient raster and a copy shifted by a constant.

| Test                              | What it asserts                                                   |
| --------------------------------- | ----------------------------------------------------------------- |
| has a kind                        | `metric.kind` is a non-empty string                               |
| scores identical images as 1      | `measure(img, img)` is exactly `1`                                |
| scores a degraded image in [0, 1) | a shifted copy scores at least 0 and below 1                      |
| is symmetric                      | `measure(a, b)` equals `measure(b, a)` to 10 decimal places       |
| rejects mismatched dimensions     | measuring a 32x32 against a 16x16 raster throws an `OnadietError` |

### `runImageCodecConformance(name, codec, sampleEncoded)`

For any `ImageCodec`. `sampleEncoded` is an async function returning real encoded bytes the codec can decode
(for example a generated JPEG or PNG).

| Test                                  | What it asserts                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| has a kind                            | `codec.kind` is a non-empty string                                                            |
| decodes to a coherent raster          | width and height positive, channels at least 1, `pixels.length === width * height * channels` |
| round-trips dimensions at scale 1     | encode at quality 80, scale 1, then decode: same width and height as the source               |
| produces fewer bytes at lower quality | quality 30 encodes to fewer bytes than quality 90 (so the sample must be compressible)        |
| downscales when scale < 1             | encode at scale 0.5 then decode: narrower than the source                                     |

The suite always passes `recodeToJpeg: false` and no `format`, so it exercises each codec's default output.

### `runFormatAdapterConformance(name, adapter, makeValid, invalid)`

For any `FormatAdapter`. `makeValid` is an async function returning a valid, reasonably compressible input in
the adapter's format; `invalid` is bytes the adapter must reject.

| Test                                                                                 | What it asserts                                                                                                                                  |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| has a kind                                                                           | `adapter.kind` is a non-empty string                                                                                                             |
| detects its own format and rejects others                                            | `detect(valid)` is true, `detect(invalid)` is false                                                                                              |
| weighs a valid input into causes that sum to the total                               | `weigh(valid).bytes` equals the input length; the cause bytes sum to it; none is negative; at least one cause                                    |
| rejects weighing an unsupported input with a typed OnadietError                      | `weigh(invalid)` rejects with an `OnadietError` (the "typed errors, never raw throws" rule)                                                      |
| slims a valid input to a SlimResult that never grows the file                        | `slim(valid, { plan: 'balanced' })` returns a result whose `outcome.ok` is a boolean, and if `output` is non-null it is no larger than the input |
| returns an honest failure (not a throw) when slimming an unsupported input           | `slim(invalid, { plan: 'balanced' })` has `ok: false` and `output: null`, and does not throw                                                     |
| returns an UNKNOWN_PLAN failure (not a throw) for a plan it does not know            | `slim(valid, { plan: 'not-a-plan' })` has `ok: false`, `reason: 'UNKNOWN_PLAN'` and `output: null`, and does not throw                           |
| returns an INVALID_SIZE failure (not a throw) for a byte target that is not positive | `slim(valid, { plan: 'balanced', targetBytes: 0 })` has `ok: false`, `reason: 'INVALID_SIZE'` and `output: null`, and does not throw             |

The suite is intentionally generic: it does not demand that a particular input shrinks, only that the contract
holds. Format-specific behavior (signed PDFs, alpha, UTF-8, floors) belongs in the adapter's own tests.

## Worked example: adding a new adapter

Suppose you add `@onadiet/foo` with `fooAdapter`. In `packages/foo/tests/adapter.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { runFormatAdapterConformance } from '@onadiet/testkit'
import { fooAdapter } from '../src/index'
import { makeSampleFoo } from './helpers'

// The shared contract, same spec every adapter passes. Call it at the top level, not inside an `it`.
runFormatAdapterConformance(
  'foo', // label: shows up as "FormatAdapter conformance: foo"
  fooAdapter,
  async () => makeSampleFoo(), // a valid, compressible input in foo's format
  new TextEncoder().encode('this is not a foo file'), // bytes that must be rejected
)

// Format-specific behavior goes in ordinary tests beside it.
describe('fooAdapter.slim', () => {
  it('keeps the original when it cannot be beaten', async () => {
    const input = await makeSampleFoo()
    const result = await fooAdapter.slim(input, { plan: 'lowcarb' })
    expect(result.outcome.ok).toBe(true)
  })
})
```

Checklist: add `"@onadiet/testkit": "workspace:*"` to the new package's `devDependencies`; pick `makeValid` so
a `balanced` slim can really work on it (an incompressible fixture still passes, but proves less); and if the
package ships its own `ImageCodec` or `QualityMetric`, run those suites too.

## Fixtures

From `src/rasters.ts`: deterministic, I/O-free `RasterImage` builders. No randomness, no clock, no sharp, so a
failure always reproduces.

| Export                         | What it returns                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `gradientRaster(w, h)`         | a smooth 3-channel RGB gradient: red follows `(x + y) & 255`, green `(x * 2) & 255`, blue `(y * 2) & 255`                |
| `perturbRaster(raster, delta)` | a copy with every sample shifted by `delta` and clamped to 0..255, a uniform perturbation whose quality score is below 1 |

```ts
import { gradientRaster, perturbRaster } from '@onadiet/testkit'

const reference = gradientRaster(32, 32)
const worse = perturbRaster(reference, 40)
```

Real-file fixtures (the golden corpora) are not here: each adapter keeps its own under
`tests/integration/corpus/` with a README recording provenance and licensing.

## Perf helpers

From `src/perf.ts`, for the local `test:perf` suites in the image and CLI packages. These are deliberately not
wired into CI: the numbers depend on the machine, so a per-PR gate would be flaky. The suites assert only
robust relative invariants (for example fast path faster than full search) and print the absolutes next to a
committed baseline file; they never fail on an absolute threshold.

| Export                               | What it does                                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `measure(fn)`                        | runs the async `fn` (`() => Promise<unknown>`) once and returns `{ ms, peakRssBytes }`; peak RSS is sampled every 15 ms during the call                   |
| `mib(bytes)`                         | bytes to MiB, rounded to one decimal                                                                                                                      |
| `reportPerf(title, rows, baseline?)` | prints an aligned table of `{ label, ms, note? }` rows to the console, with a signed percent delta against a `label to ms` baseline map when one is given |
| `PerfSample`, `PerfRow`              | the types for the above                                                                                                                                   |

Warm the code path once before measuring if first-call startup would skew the number.

## What it stores and where

Nothing. There is no state, no cache, no file I/O and no network. The raster builders are pure functions that
allocate and return a new `Uint8Array`. `measure` starts a timer and clears it in a `finally`; the sampler is
`unref`'d so it can never keep a test process alive. The package has no build output.

## Failures and what they mean

The suites do not define their own error codes; they assert behavior of the implementation under test using
vitest `expect`. A failing test reads as `<Seam> conformance: <name> > <test title>`. Common meanings:

| Failing test title                                              | What it tells you                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `rejects weighing an unsupported input ...`                     | `weigh` threw a raw error (or resolved) instead of an `OnadietError`; map failures to a typed code |
| `returns an honest failure ...`                                 | `slim` threw, or returned `ok: true` or non-null output for an input it should refuse              |
| `weighs a valid input into causes that sum to the total`        | `weigh` causes do not add up to `bytes`, or `bytes` is not the input length                        |
| `slims a valid input to a SlimResult that never grows the file` | `slim` returned output larger than the input                                                       |
| `produces fewer bytes at lower quality`                         | the codec ignores quality, or the sample is too small or flat for quality to matter                |
| `rejects mismatched dimensions`                                 | the metric compared rasters of different sizes instead of throwing `OnadietError`                  |

## What watches it

- **Type checking:** `pnpm --filter @onadiet/testkit typecheck` runs `tsc --noEmit`; the root `typecheck` step
  in the **`check`** job of
  [`ci.yml`](https://github.com/on-a-diet/onadiet/blob/main/.github/workflows/ci.yml) covers it on Node 22 and 24.
- **Exercised by its consumers:** the suites run as part of the `pdf`, `image` and `svg` unit tests in the same
  `check` job. A change to a suite therefore fails those packages' tests if an implementation no longer
  conforms, which is the test that the suites themselves work.
- **Not covered:** the testkit has no tests of its own. Its behavior is verified through the three adapters and
  two codecs that run it, so when you change a suite, run the tests of every package in the table above.

## Source map

| File                 | Role                                                    |
| -------------------- | ------------------------------------------------------- |
| `src/conformance.ts` | the three conformance suites                            |
| `src/rasters.ts`     | `gradientRaster`, `perturbRaster`                       |
| `src/perf.ts`        | `measure`, `mib`, `reportPerf`, `PerfSample`, `PerfRow` |
| `src/index.ts`       | re-exports all of the above                             |

## License

Apache-2.0.
