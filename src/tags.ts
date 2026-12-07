import { grown, padded } from './columns.ts'

export type TagColumn =
  | { type: 'number'; values: Float64Array }
  | { type: 'string'; codes: Int32Array; values: string[] }

export type TagValue = string | number

const COLON = 58
const LOWER_I = 105
const LOWER_F = 102

const latin1 = new TextDecoder('latin1')
const utf8 = new TextDecoder()

export function decode(bytes: Uint8Array, start: number, end: number) {
  let ascii = true
  for (let i = start; i < end; i++) {
    if (bytes[i]! >= 0x80) {
      ascii = false
      break
    }
  }
  return (ascii ? latin1 : utf8).decode(bytes.subarray(start, end))
}

export function tagValue(type: string, value: string): TagValue {
  return type === 'i' || type === 'f' ? Number(value) : value
}

export function parseTags(fields: string | readonly string[]) {
  const tags: Record<string, TagValue> = {}
  for (const field of typeof fields === 'string'
    ? fields.split('\t')
    : fields) {
    if (field.length >= 5 && field[2] === ':' && field[4] === ':') {
      tags[field.slice(0, 2)] = tagValue(field[3]!, field.slice(5))
    }
  }
  return tags
}

export function tagKey(name: string) {
  return name.charCodeAt(0) * 256 + name.charCodeAt(1)
}

export function isTagAt(bytes: Uint8Array, start: number, end: number) {
  return (
    end - start >= 5 && bytes[start + 2] === COLON && bytes[start + 4] === COLON
  )
}

export function isNumberType(byte: number) {
  return byte === LOWER_I || byte === LOWER_F
}

export class TagColumnBuilder {
  name: string
  private numbers: Float64Array | undefined
  private codes: Int32Array | undefined
  private strings: string[] = []
  private byString = new Map<string, number>()

  constructor(name: string) {
    this.name = name
  }

  set(row: number, bytes: Uint8Array, start: number, end: number) {
    const type = bytes[start + 3]!
    const text = decode(bytes, start + 5, end)
    if (isNumberType(type) && !this.codes) {
      this.setNumber(row, Number(text))
    } else if (!this.numbers) {
      this.setString(row, text)
    }
    return isNumberType(type) ? !this.codes : !this.numbers
  }

  done(rows: number): TagColumn {
    return this.numbers
      ? {
          type: 'number',
          values: padded(Float64Array, this.numbers, rows, Number.NaN),
        }
      : {
          type: 'string',
          codes: padded(Int32Array, this.codes ?? new Int32Array(0), rows, -1),
          values: this.strings,
        }
  }

  private setNumber(row: number, value: number) {
    if (!this.numbers || row >= this.numbers.length) {
      this.numbers = grown(
        Float64Array,
        this.numbers ?? new Float64Array(0),
        row + 1,
        Number.NaN,
      )
    }
    this.numbers[row] = value
  }

  private setString(row: number, value: string) {
    if (!this.codes || row >= this.codes.length) {
      this.codes = grown(
        Int32Array,
        this.codes ?? new Int32Array(0),
        row + 1,
        -1,
      )
    }
    let code = this.byString.get(value)
    if (code === undefined) {
      code = this.strings.length
      this.strings.push(value)
      this.byString.set(value, code)
    }
    this.codes[row] = code
  }
}
