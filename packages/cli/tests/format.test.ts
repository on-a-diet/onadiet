import { describe, expect, it } from 'vitest'
import type { DietSuccess, ReadabilityReport, SlimResult } from '@onadiet/core'
import { formatSlim } from '../src/format'

const slimmedOutcome: DietSuccess = {
  ok: true,
  inputBytes: 1000,
  outputBytes: 400,
  plan: 'balanced',
  method: 'jpeg q70',
  keptOriginal: false,
}
const slimmed: SlimResult = { outcome: slimmedOutcome, output: new Uint8Array(400) }
const kept: SlimResult = {
  outcome: {
    ok: true,
    inputBytes: 1000,
    outputBytes: 1000,
    plan: 'balanced',
    method: 'kept original (no images it can safely re-encode)',
    keptOriginal: true,
  },
  output: null,
}
const failed: SlimResult = {
  outcome: { ok: false, reason: 'TARGET_INFEASIBLE', detail: 'too small' },
  output: null,
}

const actionOf = (result: SlimResult, dryRun: boolean): unknown =>
  (
    JSON.parse(formatSlim('a.pdf', result, 'a-balanced-diet.pdf', { json: true, dryRun })) as {
      action: unknown
    }
  ).action

describe('formatSlim --json action', () => {
  it('reports "plan" for every outcome of a dry run', () => {
    for (const result of [slimmed, kept, failed]) expect(actionOf(result, true)).toBe('plan')
  })

  it('reports "slim" for every outcome of a real run', () => {
    for (const result of [slimmed, kept, failed]) expect(actionOf(result, false)).toBe('slim')
  })
})

describe('formatSlim readability', () => {
  const withReadability = (readability: ReadabilityReport | undefined): SlimResult => ({
    outcome: { ...slimmedOutcome, ...(readability !== undefined ? { readability } : {}) },
    output: new Uint8Array(400),
  })
  const human = (r: SlimResult): string =>
    formatSlim('a.pdf', r, 'a-balanced-diet.pdf', { json: false, dryRun: false })

  it('prints the floor kept and the lowest image', () => {
    expect(human(withReadability({ minPpi: 150, lowestPpi: 168, assumedPlacements: 0 }))).toContain(
      '\n  readability: kept ≥ 150 ppi (lowest image 168 ppi)\n',
    )
  })

  it('says so when the lowest image was already below the minimum', () => {
    expect(human(withReadability({ minPpi: 150, lowestPpi: 59, assumedPlacements: 0 }))).toContain(
      '\n  readability: none downscaled below 150 ppi (lowest image 59 ppi, already below)\n',
    )
  })

  it('compares whole ppi: a lowest image of 150 ppi meets a 150 ppi minimum', () => {
    expect(human(withReadability({ minPpi: 150, lowestPpi: 150, assumedPlacements: 0 }))).toContain(
      'readability: kept ≥ 150 ppi (lowest image 150 ppi)',
    )
  })

  it('says there is no floor when no readability minimum applied', () => {
    expect(human(withReadability({ lowestPpi: 75, assumedPlacements: 0 }))).toContain(
      'readability: no floor; lowest image 75 ppi\n',
    )
  })

  it('appends the assumed-placement count, singular and plural', () => {
    expect(human(withReadability({ minPpi: 120, lowestPpi: 130, assumedPlacements: 1 }))).toContain(
      '(lowest image 130 ppi), 1 placement assumed full-page\n',
    )
    expect(human(withReadability({ minPpi: 120, lowestPpi: 130, assumedPlacements: 3 }))).toContain(
      '(lowest image 130 ppi), 3 placements assumed full-page\n',
    )
  })

  it('prints no line when there is no summary', () => {
    expect(human(withReadability(undefined))).not.toContain('readability')
  })

  it('carries the object as-is in --json', () => {
    const readability = { minPpi: 200, lowestPpi: 210, assumedPlacements: 2 }
    const json = JSON.parse(
      formatSlim('a.pdf', withReadability(readability), 'o.pdf', { json: true, dryRun: false }),
    ) as { readability: unknown }
    expect(json.readability).toEqual(readability)
  })

  it('omits readability from --json when absent', () => {
    expect(formatSlim('a.pdf', slimmed, 'o.pdf', { json: true, dryRun: false })).not.toContain(
      'readability',
    )
  })
})
