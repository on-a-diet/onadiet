import { describe, expect, it, vi } from 'vitest'
import { pdfAdapter } from '../src/index'
import type * as placement from '../src/placement'
import { measurePlacements } from '../src/placement'
import { makePdfWithImage, photoJpeg } from './helpers'

vi.mock('../src/placement', async (original) => {
  const actual = await original<typeof placement>()
  return { ...actual, measurePlacements: vi.fn(actual.measurePlacements) }
})

describe('pdfAdapter.slim — when placements are measured', () => {
  it('does not measure for cleanse, which never re-encodes and reports no readability', async () => {
    vi.mocked(measurePlacements).mockClear()
    await pdfAdapter.slim(await makePdfWithImage(await photoJpeg(600, 600)), { plan: 'cleanse' })
    expect(measurePlacements).not.toHaveBeenCalled()
  })

  it('measures for a plan that re-encodes', async () => {
    vi.mocked(measurePlacements).mockClear()
    await pdfAdapter.slim(await makePdfWithImage(await photoJpeg(600, 600)), { plan: 'balanced' })
    expect(measurePlacements).toHaveBeenCalledTimes(1)
  })
})
