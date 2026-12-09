import { describe, expect, it } from 'vitest'
import type { SlimResult } from '@onadiet/core'
import { formatSlim } from '../src/format'

const slimmed: SlimResult = {
  outcome: {
    ok: true,
    inputBytes: 1000,
    outputBytes: 400,
    plan: 'balanced',
    method: 'jpeg q70',
    keptOriginal: false,
  },
  output: new Uint8Array(400),
}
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
    JSON.parse(formatSlim('a.pdf', result, 'a.diet.pdf', { json: true, dryRun })) as {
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
