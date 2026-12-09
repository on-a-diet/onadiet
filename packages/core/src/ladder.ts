/**
 * Plan → degrade-ladder + quality-floor derivation.
 *
 * Turns a {@link PlanSpec} into the {@link Ladder} the size-search walks and the SSIM floor it must hold.
 *
 * **VALIDATED against the PDF golden corpus.** These floors were reasoned starting points, then
 * measured on a real 9 MB / 224-image deck — each plan's floor-limited slim came out at
 * `cleanse` 0% off (lossless no-op in v0.1) · `lowcarb` ~6% · `balanced` ~37% · `keto` ~48% · `crash` ~64%
 * (with the readability floor below applied; most of that deck's slide images sit under the minimum
 * resolution already, so they are re-encoded but not downscaled), a clean monotonic progression, so the
 * numbers stand. The integration test enforces the core ordering
 * (`lowcarb` > `balanced` > `keto`) plus the `cleanse` no-op; the `cleanse`/`crash` endpoints above are
 * measured, not asserted. See [the PDF guide](../../../docs/guide/pdf.md) and that test.
 *
 * **RE-MEASURED on standalone images.** The same table is shared with `@onadiet/image`, so it
 * was re-measured on a real photo + flat graphic + RGBA card. Each plan HOLDS its floor and BINDS SENSIBLY on
 * the photo (up-direction SSIM, i.e. counting downscale cost): `lowcarb` 0.982 (≥ 0.96) @ ~24% smaller,
 * `balanced` 0.944 (≥ 0.90) @ ~55%, `keto` 0.814 (just above 0.80) @ ~88% — bytes AND quality monotonic
 * across plans. So there's no reason to move the thresholds. (This confirms the floors are *enforced* and
 * *behave sensibly on real content* — it does not claim the numbers are provably optimal.) The floor is
 * codec-agnostic, so the format-switch lever (WebP/AVIF) changes the *savings*, not the guaranteed quality.
 *
 * **Readability floor (PDF only).** On top of the SSIM floor, a PDF page image is never downscaled below a
 * per-plan effective resolution (`lowcarb` 200 ppi, `balanced` 150, `keto` 120; `cleanse`/`crash` none). It was
 * measured on 6-pt print drawn from full-page 300-ppi scans: 200 ppi and up looks identical, 150 slightly soft,
 * 120 fuzzy with digits still clear, 100 smudges digits, 75 is unreadable. Mean SSIM alone cannot see that loss
 * because fine print is a tiny share of the page. The image adapter does not apply it.
 *
 * See [the images guide](../../../docs/guide/images.md) and the image golden-corpus integration test.
 */
import { OnadietError } from './types'
import type { DietPlan } from './types'
import type { PlanSpec } from './plans'
import type { Ladder } from './seams'

/** A plan's provisional tuning: its degrade ladder plus the SSIM floor the search must hold. */
export interface PlanTuning {
  readonly ladder: Ladder
  /** Minimum SSIM to hold, `0..1`. `0` = floorless (accepts any loss). */
  readonly floor: number
  /**
   * Minimum effective resolution (pixels per inch where the image is displayed) a PDF page image may be
   * downscaled to, so small print stays legible. Absent = no readability limit (`cleanse` never re-encodes,
   * `crash` is floorless by contract).
   */
  readonly minPpi?: number
}

// Provisional per-plan tuning. cleanse is lossless (no lossy ladder); crash is floorless (accepts loss).
const TUNING: Readonly<Record<DietPlan, PlanTuning>> = {
  cleanse: {
    // Lossless: never re-encode lossily — structural savings only, handled outside the image search.
    ladder: { quality: [], scale: [1], allowRecodeToJpeg: false },
    floor: 1,
  },
  balanced: {
    ladder: { quality: [85, 80, 75, 70], scale: [1, 0.85, 0.7, 0.5], allowRecodeToJpeg: true },
    floor: 0.9,
    minPpi: 150,
  },
  lowcarb: {
    // Visually-lossless: strict floor, gentle ladder.
    ladder: { quality: [92, 88, 85], scale: [1, 0.85], allowRecodeToJpeg: true },
    floor: 0.96,
    minPpi: 200,
  },
  keto: {
    ladder: { quality: [80, 70, 60, 50], scale: [1, 0.7, 0.5, 0.35], allowRecodeToJpeg: true },
    floor: 0.8,
    minPpi: 120,
  },
  crash: {
    // Floorless: chase the target, accept visible loss (still standard formats out).
    ladder: { quality: [70, 55, 40, 30], scale: [1, 0.6, 0.4, 0.25], allowRecodeToJpeg: true },
    floor: 0,
  },
}

/** The provisional tuning (ladder + floor) for a plan. */
export function tuningForPlan(spec: PlanSpec): PlanTuning {
  const tuning = TUNING[spec.plan]
  if (tuning === undefined) {
    throw new OnadietError('UNKNOWN_PLAN', `No ladder tuning for plan: "${spec.plan}".`)
  }
  return tuning
}

/** The degrade ladder for a plan. */
export function ladderForPlan(spec: PlanSpec): Ladder {
  return tuningForPlan(spec).ladder
}

/** The provisional SSIM floor for a plan. */
export function provisionalFloor(spec: PlanSpec): number {
  return tuningForPlan(spec).floor
}

/**
 * The minimum effective resolution (ppi) a PDF page image may be downscaled to, or `undefined` for none: the
 * plan has no minimum (`cleanse`, `crash`), or the request is floorless (`floor === 0`, what `--force` sends).
 * Any other `floor` overrides only the SSIM floor and leaves the plan's minimum in place.
 */
export function readabilityFloor(spec: PlanSpec, floor?: number): number | undefined {
  return floor === 0 ? undefined : tuningForPlan(spec).minPpi
}
