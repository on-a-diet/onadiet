import { describe, expect, it } from 'vitest'
import { ContentStreamError, scanOperators } from '../src/content-stream'

const ops = (text: string | Uint8Array): { operator: string; operands: unknown[] }[] =>
  [...scanOperators(typeof text === 'string' ? Buffer.from(text, 'latin1') : text)].map((o) => ({
    operator: o.operator,
    operands: [...o.operands],
  }))

describe('scanOperators', () => {
  it('reads numbers, names and operators, clearing operands after each operator', () => {
    expect(ops('1 0 0 1 10.5 -.5 cm /Im0 Do')).toEqual([
      { operator: 'cm', operands: [1, 0, 0, 1, 10.5, -0.5] },
      { operator: 'Do', operands: [{ name: 'Im0' }] },
    ])
  })

  it('decodes #xx escapes in names', () => {
    expect(ops('/A#20B Do')).toEqual([{ operator: 'Do', operands: [{ name: 'A B' }] }])
  })

  it('skips comments, nested literal strings with escapes, hex strings, arrays and dictionaries', () => {
    const text =
      '% /X Do\n(a (nested) \\) /X Do) Tj <2f58 446f> Tj [ (x) 1 /N ] TJ << /K (v) /A [1 2] >> BDC q'
    expect(ops(text).map((o) => o.operator)).toEqual(['Tj', 'Tj', 'TJ', 'BDC', 'q'])
  })

  it('skips inline image data even when it contains operators', () => {
    const data = Buffer.from('q 9 0 0 9 0 0 cm /Im0 Do Q', 'latin1')
    const bytes = Buffer.concat([
      Buffer.from('q BI /W 2 /H 2 /CS /G /BPC 8 ID ', 'latin1'),
      data,
      Buffer.from('\nEI Q /Im1 Do', 'latin1'),
    ])
    expect(ops(bytes).map((o) => o.operator)).toEqual(['q', 'Q', 'Do'])
  })

  it('does not end inline data at an EI inside a longer word', () => {
    const bytes = Buffer.from('BI /W 1 ID \nxx EIX yy\nEI Q', 'latin1')
    expect(ops(bytes).map((o) => o.operator)).toEqual(['Q'])
  })

  it('throws on an unterminated string, dictionary, array or inline image', () => {
    for (const bad of ['(abc', '<< /A 1', '[ 1 2', '<abc', 'BI /W 1 ID xxxx', 'BI /W 1']) {
      expect(() => ops(bad), bad).toThrow(ContentStreamError)
    }
  })

  it('throws on runaway nesting instead of overflowing the stack', () => {
    expect(() => ops('['.repeat(10_000))).toThrow(ContentStreamError)
  })

  it('counts operands beyond its cap without keeping them', () => {
    const [first] = [...scanOperators(Buffer.from(`${'1 '.repeat(500)}cm`))]
    expect(first?.operandCount).toBe(500)
    expect(first?.operands.length).toBeLessThan(500)
  })
})
