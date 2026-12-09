import { describe, expect, it } from 'vitest'
import { findShell } from './shells'

describe('findShell', () => {
  it('returns the first candidate that exists', () => {
    expect(findShell('zsh', ['/a', '/b', '/c'], true, (p) => p !== '/a')).toBe('/b')
  })

  it('is undefined locally when the shell is missing, so its tests skip', () => {
    expect(findShell('zsh', ['/a'], false, () => false)).toBeUndefined()
  })

  it('fails on CI when the shell is missing, naming it', () => {
    expect(() => findShell('zsh', ['/a'], true, () => false)).toThrow(/zsh is required on CI/)
  })
})
