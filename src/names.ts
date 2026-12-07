import { BytePool, Column } from './columns.ts'

const ZERO = 48
const NINE = 57
const MAX_DIGITS = 15
const PAGE_BITS = 16
const PAGE_SIZE = 1 << PAGE_BITS
const PAGE_MASK = PAGE_SIZE - 1
const PAGED_LIMIT = 2 ** 31
const PAGE_SLACK = 1 << 22

function digitsValue(bytes: Uint8Array, start: number, end: number) {
  const length = end - start
  let value = -1
  if (
    length > 0 &&
    length <= MAX_DIGITS &&
    (bytes[start] !== ZERO || length === 1)
  ) {
    value = 0
    for (let i = start; i < end; i++) {
      const byte = bytes[i]!
      if (byte < ZERO || byte > NINE) {
        value = -1
        break
      }
      value = value * 10 + byte - ZERO
    }
  }
  return value
}

export const nameTables = new WeakMap<object, NameTable>()

export class NameTable {
  count = 0
  private pool = new BytePool()
  private offsets = new Column(Float64Array)
  private hashes = new Column(Int32Array)
  private table = new Int32Array(1 << 16).fill(-1)
  private pages = Array.from<Int32Array | undefined>({
    length: PAGED_LIMIT / PAGE_SIZE,
  })
  private pagedSlots = 0
  private numbersHashed = false

  constructor() {
    this.offsets.push(0)
  }

  intern(bytes: Uint8Array, start: number, end: number) {
    const value = digitsValue(bytes, start, end)
    const paged = value >= 0 && value < PAGED_LIMIT
    const found = paged ? this.pagedIndex(value) : -1
    return found >= 0
      ? found
      : paged
        ? this.internNumber(bytes, start, end, value)
        : this.internHashed(bytes, start, end, value >= 0)
  }

  find(name: string) {
    const bytes = new TextEncoder().encode(name)
    const value = digitsValue(bytes, 0, bytes.length)
    const found =
      value >= 0 && value < PAGED_LIMIT ? this.pagedIndex(value) : -1
    return found >= 0 ? found : this.findHashed(bytes, 0, bytes.length)
  }

  done() {
    return { bytes: this.pool.done(), offsets: this.offsets.done() }
  }

  private pagedIndex(value: number) {
    const page = this.pages[value >>> PAGE_BITS]
    return page ? page[value & PAGE_MASK]! : -1
  }

  private internNumber(
    bytes: Uint8Array,
    start: number,
    end: number,
    value: number,
  ) {
    const hashed = this.numbersHashed
      ? this.findHashed(bytes, start, end)
      : undefined
    const page = hashed === undefined ? this.pageFor(value) : undefined
    return (
      hashed ??
      (page
        ? this.addPaged(bytes, start, end, page, value)
        : this.internHashed(bytes, start, end, true))
    )
  }

  private pageFor(value: number) {
    const number = value >>> PAGE_BITS
    const existing = this.pages[number]
    const affordable =
      this.pagedSlots + PAGE_SIZE <= this.count * 8 + PAGE_SLACK
    const page =
      existing ?? (affordable ? new Int32Array(PAGE_SIZE).fill(-1) : undefined)
    if (page && !existing) {
      this.pages[number] = page
      this.pagedSlots += PAGE_SIZE
    }
    return page
  }

  private addPaged(
    bytes: Uint8Array,
    start: number,
    end: number,
    page: Int32Array,
    value: number,
  ) {
    const index = this.add(bytes, start, end, 0)
    page[value & PAGE_MASK] = index
    return index
  }

  private internHashed(
    bytes: Uint8Array,
    start: number,
    end: number,
    numeric: boolean,
  ) {
    const hash = fnv(bytes, start, end)
    const slot = this.slotOf(bytes, start, end, hash)
    const found = this.table[slot]!
    return found >= 0
      ? found
      : this.addHashed(bytes, start, end, hash, slot, numeric)
  }

  private addHashed(
    bytes: Uint8Array,
    start: number,
    end: number,
    hash: number,
    slot: number,
    numeric: boolean,
  ) {
    if (numeric) {
      this.numbersHashed = true
    }
    const index = this.add(bytes, start, end, hash)
    this.table[slot] = index
    if (this.count * 2 > this.table.length) {
      this.rehash()
    }
    return index
  }

  private findHashed(bytes: Uint8Array, start: number, end: number) {
    const found =
      this.table[this.slotOf(bytes, start, end, fnv(bytes, start, end))]!
    return found >= 0 ? found : undefined
  }

  private slotOf(bytes: Uint8Array, start: number, end: number, hash: number) {
    const mask = this.table.length - 1
    const pool = this.pool.bytes
    const offsets = this.offsets.values
    const hashes = this.hashes.values
    const length = end - start
    let slot = hash & mask
    for (;;) {
      const index = this.table[slot]!
      if (index < 0) {
        break
      }
      if (hashes[index] === hash) {
        const at = offsets[index]!
        if (offsets[index + 1]! - at === length) {
          let j = 0
          while (j < length && pool[at + j] === bytes[start + j]) {
            j++
          }
          if (j === length) {
            break
          }
        }
      }
      slot = (slot + 1) & mask
    }
    return slot
  }

  private add(bytes: Uint8Array, start: number, end: number, hash: number) {
    const at = this.pool.add(bytes, start, end)
    this.offsets.push(at + end - start)
    this.hashes.push(hash)
    return this.count++
  }

  private rehash() {
    const table = new Int32Array(this.table.length * 2).fill(-1)
    const mask = table.length - 1
    for (let slot = 0; slot < this.table.length; slot++) {
      const index = this.table[slot]!
      if (index >= 0) {
        let to = this.hashes.values[index]! & mask
        while (table[to]! >= 0) {
          to = (to + 1) & mask
        }
        table[to] = index
      }
    }
    this.table = table
  }
}

function fnv(bytes: Uint8Array, start: number, end: number) {
  let hash = 0x811c9dc5 | 0
  for (let i = start; i < end; i++) {
    hash = Math.imul(hash ^ bytes[i]!, 0x01000193)
  }
  return hash
}
