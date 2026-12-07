interface TypedArray<T> {
  length: number
  [index: number]: number
  set(array: ArrayLike<number>, offset?: number): void
  fill(value: number, start?: number): T
  subarray(begin?: number, end?: number): T
}

type TypedArrayClass<T extends TypedArray<T>> = new (length: number) => T

export function grown<T extends TypedArray<T>>(
  Type: TypedArrayClass<T>,
  array: T,
  needed: number,
  fill?: number,
) {
  const next = new Type(Math.max(needed, Math.ceil(array.length * 1.5) + 16))
  next.set(array)
  if (fill !== undefined) {
    next.fill(fill, array.length)
  }
  return next
}

export function padded<T extends TypedArray<T>>(
  Type: TypedArrayClass<T>,
  array: T,
  length: number,
  fill: number,
) {
  return length > array.length
    ? grown(Type, array, length, fill).subarray(0, length)
    : array.subarray(0, length)
}

export class Column<T extends TypedArray<T>> {
  values: T
  length = 0
  private Type: TypedArrayClass<T>

  constructor(Type: TypedArrayClass<T>, capacity = 1024) {
    this.Type = Type
    this.values = new Type(capacity)
  }

  push(value: number) {
    if (this.length === this.values.length) {
      this.values = grown(this.Type, this.values, this.length + 1)
    }
    this.values[this.length++] = value
  }

  done() {
    return this.values.subarray(0, this.length)
  }
}

export class BytePool {
  bytes: Uint8Array
  length = 0

  constructor(capacity = 1 << 16) {
    this.bytes = new Uint8Array(capacity)
  }

  add(source: Uint8Array, start: number, end: number) {
    const at = this.length
    const needed = at + end - start
    if (needed > this.bytes.length) {
      this.bytes = grown(Uint8Array, this.bytes, needed)
    }
    this.bytes.set(source.subarray(start, end), at)
    this.length = needed
    return at
  }

  done() {
    return this.bytes.subarray(0, this.length)
  }
}

const FIRST_BLOCK = 1 << 16
const LARGEST_BLOCK = 1 << 24

export class StepBlocks {
  private steps = new Int32Array(FIRST_BLOCK)
  private reversed = new Uint8Array(FIRST_BLOCK)
  private used = 0

  take(steps: Int32Array, reversed: Uint8Array, count: number) {
    if (count > this.steps.length - this.used) {
      const size = Math.min(this.steps.length * 2, LARGEST_BLOCK)
      const own = count > size / 4
      const blockSize = own ? count : size
      const nextSteps = new Int32Array(blockSize)
      const nextReversed = new Uint8Array(blockSize)
      if (!own) {
        this.steps = nextSteps
        this.reversed = nextReversed
        this.used = count
      }
      return this.fill(nextSteps, nextReversed, 0, steps, reversed, count)
    } else {
      const at = this.used
      this.used += count
      return this.fill(this.steps, this.reversed, at, steps, reversed, count)
    }
  }

  private fill(
    blockSteps: Int32Array,
    blockReversed: Uint8Array,
    at: number,
    steps: Int32Array,
    reversed: Uint8Array,
    count: number,
  ) {
    blockSteps.set(steps.subarray(0, count), at)
    blockReversed.set(reversed.subarray(0, count), at)
    return {
      steps: blockSteps.subarray(at, at + count),
      reversed: blockReversed.subarray(at, at + count),
    }
  }
}
