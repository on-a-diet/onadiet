/**
 * A small, bounded PDF content-stream tokenizer.
 *
 * {@link scanOperators} walks the bytes of a content stream and reports each operator with the operands that
 * preceded it. It understands comments, literal and hex strings, arrays, dictionaries, names, numbers and
 * inline images (whose binary data is skipped), and nothing else — it never builds a document or executes
 * anything. Malformed input throws a {@link ContentStreamError}; callers treat that as "could not read".
 */

/**
 * A name operand (`/Im0`), decoded from its `#xx` escapes. A name past {@link MAX_NAME_LENGTH} decoded bytes
 * is invalid: it is flagged `tooLong` and carries no usable `name`.
 */
export interface NameOperand {
  readonly name: string
  readonly tooLong?: true
}

/** The PDF limit on a name's length in bytes, counting each `#xx` escape as one byte. */
export const MAX_NAME_LENGTH = 127

/** One operand: a number, a name, or `null` for anything else (strings, arrays, dictionaries, booleans). */
export type Operand = number | NameOperand | null

/** The content stream could not be tokenized (unterminated construct, runaway nesting, unmatched inline image). */
export class ContentStreamError extends Error {
  override readonly name = 'ContentStreamError'
}

/** Nesting limit for arrays and dictionaries; deeper input is treated as malformed. */
const MAX_NESTING = 64
/** Operands kept per operator; more are counted but dropped, which later makes the operator unusable. */
const MAX_OPERANDS = 64
/**
 * Operands allowed before an operator. No real operator takes more than a few dozen; a longer run is
 * malformed, and stopping there keeps the time between two operators (where the caller can pause) short.
 */
export const MAX_PENDING_OPERANDS = 4096
const MAX_KEYWORD = 64

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/

function isWhitespace(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32
}

function isDelimiter(byte: number): boolean {
  // ( ) < > [ ] { } / %
  return (
    byte === 40 ||
    byte === 41 ||
    byte === 60 ||
    byte === 62 ||
    byte === 91 ||
    byte === 93 ||
    byte === 123 ||
    byte === 125 ||
    byte === 47 ||
    byte === 37
  )
}

function isRegular(byte: number): boolean {
  return !isWhitespace(byte) && !isDelimiter(byte)
}

function hexValue(byte: number | undefined): number {
  if (byte === undefined) return -1
  if (byte >= 48 && byte <= 57) return byte - 48
  if (byte >= 65 && byte <= 70) return byte - 55
  if (byte >= 97 && byte <= 102) return byte - 87
  return -1
}

/** One operator and the operands that preceded it. `operandCount` counts every operand, kept or not. */
export interface ScannedOperator {
  readonly operator: string
  readonly operands: readonly Operand[]
  readonly operandCount: number
}

/**
 * Yield every operator in `bytes`, in order. Inline images (`BI … ID … EI`) are skipped and yield no
 * operator. Throws {@link ContentStreamError} on malformed input.
 */
export function* scanOperators(bytes: Uint8Array): Generator<ScannedOperator> {
  const end = bytes.length
  let pos = 0
  let operands: Operand[] = []
  let operandCount = 0

  const skipSpace = (): void => {
    while (pos < end) {
      const byte = bytes[pos] as number
      if (isWhitespace(byte)) {
        pos += 1
      } else if (byte === 37) {
        while (pos < end && bytes[pos] !== 10 && bytes[pos] !== 13) pos += 1
      } else {
        return
      }
    }
  }

  const readRegular = (): string => {
    const start = pos
    while (pos < end && isRegular(bytes[pos] as number)) pos += 1
    return pos - start > MAX_KEYWORD
      ? '?'
      : Buffer.from(bytes.subarray(start, pos)).toString('latin1')
  }

  const skipLiteralString = (): void => {
    let depth = 0
    while (pos < end) {
      const byte = bytes[pos] as number
      pos += 1
      if (byte === 92) {
        pos += 1 // backslash: the next byte is escaped
      } else if (byte === 40) {
        depth += 1
      } else if (byte === 41) {
        depth -= 1
        if (depth === 0) return
      }
    }
    throw new ContentStreamError('unterminated string')
  }

  const readName = (): NameOperand => {
    pos += 1 // the slash
    const start = pos
    while (pos < end && isRegular(bytes[pos] as number)) pos += 1
    let name = ''
    let length = 0
    for (let i = start; i < pos; i += 1) {
      const byte = bytes[i] as number
      const hi = byte === 35 ? hexValue(bytes[i + 1]) : -1
      const lo = byte === 35 ? hexValue(bytes[i + 2]) : -1
      length += 1
      if (length > MAX_NAME_LENGTH) return { name: '', tooLong: true } // nothing more is built
      if (hi >= 0 && lo >= 0) {
        name += String.fromCharCode(hi * 16 + lo)
        i += 2
      } else {
        name += String.fromCharCode(byte)
      }
    }
    return { name }
  }

  // Reads one object at `pos`; returns undefined when the next token is a keyword (left unread).
  const readObject = (depth: number): Operand | undefined => {
    if (depth > MAX_NESTING) throw new ContentStreamError('nesting too deep')
    skipSpace()
    if (pos >= end) return undefined
    const byte = bytes[pos] as number
    if (byte === 47) return readName()
    if (byte === 40) {
      skipLiteralString()
      return null
    }
    if (byte === 60 && bytes[pos + 1] === 60) {
      pos += 2
      for (;;) {
        skipSpace()
        if (pos >= end) throw new ContentStreamError('unterminated dictionary')
        if (bytes[pos] === 62 && bytes[pos + 1] === 62) {
          pos += 2
          return null
        }
        if (readObject(depth + 1) === undefined) readRegular() // stray keyword (true, false, null) or junk
      }
    }
    if (byte === 60) {
      while (pos < end && bytes[pos] !== 62) pos += 1
      if (pos >= end) throw new ContentStreamError('unterminated hex string')
      pos += 1
      return null
    }
    if (byte === 91) {
      pos += 1
      for (;;) {
        skipSpace()
        if (pos >= end) throw new ContentStreamError('unterminated array')
        if (bytes[pos] === 93) {
          pos += 1
          return null
        }
        if (readObject(depth + 1) === undefined) readRegular()
      }
    }
    if (byte === 93 || byte === 62 || byte === 41 || byte === 123 || byte === 125) {
      pos += 1 // stray closing delimiter: ignore it
      return null
    }
    return undefined
  }

  const skipInlineImage = (): void => {
    // Dictionary part: key/value tokens up to the ID keyword.
    for (;;) {
      skipSpace()
      if (pos >= end) throw new ContentStreamError('inline image without ID')
      if (readObject(1) !== undefined) continue
      const word = readRegular()
      if (word === 'ID') break
      if (word === 'EI') return // BI … EI with no data
    }
    let dataStart = pos
    if (dataStart < end && isWhitespace(bytes[dataStart] as number)) dataStart += 1
    // The binary data ends at whitespace + EI + (whitespace | delimiter | end of stream).
    for (let p = dataStart - 1; p + 2 < end; p += 1) {
      if (p < pos || !isWhitespace(bytes[p] as number)) continue
      if (bytes[p + 1] !== 69 || bytes[p + 2] !== 73) continue
      const after = bytes[p + 3]
      if (after === undefined || isWhitespace(after) || isDelimiter(after)) {
        pos = p + 3
        return
      }
    }
    throw new ContentStreamError('inline image without EI')
  }

  for (;;) {
    const operand = readObject(0)
    if (operand !== undefined) {
      operandCount += 1
      if (operandCount > MAX_PENDING_OPERANDS) throw new ContentStreamError('too many operands')
      if (operands.length < MAX_OPERANDS) operands.push(operand)
      continue
    }
    skipSpace()
    if (pos >= end) return
    const word = readRegular()
    if (NUMBER.test(word)) {
      operandCount += 1
      if (operandCount > MAX_PENDING_OPERANDS) throw new ContentStreamError('too many operands')
      if (operands.length < MAX_OPERANDS) operands.push(Number(word))
      continue
    }
    if (word === 'BI') {
      skipInlineImage()
    } else if (word === 'true' || word === 'false' || word === 'null') {
      operandCount += 1
      if (operandCount > MAX_PENDING_OPERANDS) throw new ContentStreamError('too many operands')
      if (operands.length < MAX_OPERANDS) operands.push(null)
      continue
    } else {
      yield { operator: word, operands, operandCount }
    }
    operands = []
    operandCount = 0
  }
}
