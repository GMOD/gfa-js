import { BytePool, Column, StepBlocks, grown, padded } from './columns.ts'
import { NameTable, nameTables } from './names.ts'
import { TagColumnBuilder, decode, isTagAt, parseTags, tagKey } from './tags.ts'

import type { TagColumn, TagValue } from './tags.ts'

export interface GfaOptions {
  sequences?: boolean
  links?: boolean
  paths?: boolean
  segmentTags?: readonly string[]
  onPath?: (
    path: PathInfo,
    steps: Int32Array,
    reversed: Uint8Array,
  ) => boolean | undefined
  strict?: boolean
}

export interface PathInfo {
  kind: 'P' | 'W'
  name: string
  sample: string
  haplotype: string
  contig: string
  start: number
  end: number
}

export type ProblemKind =
  | 'truncated record'
  | 'duplicate segment'
  | 'unsupported record'
  | 'length differs from LN'
  | 'tag type differs'
  | 'bad step'

export interface Problem {
  line: number
  kind: ProblemKind
  record: string
}

export interface Gfa {
  header: Record<string, TagValue>
  segments: {
    count: number
    names: { bytes: Uint8Array; offsets: Float64Array }
    declared: Uint8Array
    declarations: Int32Array
    lengths: Float64Array
    sequences?: { bytes: Uint8Array; starts: Float64Array; ends: Float64Array }
    tags: Record<string, TagColumn>
  }
  links: {
    count: number
    from: Int32Array
    to: Int32Array
    strands: Uint8Array
    // bp of `from` the link's two segments share, 0 where none are stated
    overlaps: Int32Array
  }
  paths: {
    count: number
    kinds: Uint8Array
    names: string[]
    samples: string[]
    haplotypes: string[]
    contigs: string[]
    starts: Float64Array
    ends: Float64Array
    steps: Int32Array[]
    reversed: Uint8Array[]
  }
  problems: Problem[]
  problemCounts: Partial<Record<ProblemKind, number>>
}

export class GfaParseError extends Error {
  line: number
  kind: ProblemKind

  constructor(line: number, kind: ProblemKind, record: string) {
    super(`line ${line}: ${kind} (${record} record)`)
    this.line = line
    this.kind = kind
  }
}

export const PATH_KIND = { P: 0, W: 1 } as const

const TAB = 9
const NEWLINE = 10
const CARRIAGE_RETURN = 13
const HASH = 35
const DOLLAR = 36
const STAR = 42
const PLUS = 43
const COMMA = 44
const MINUS = 45
const SEMICOLON = 59
const LESS = 60
const GREATER = 62
const ZERO = 48
const NINE = 57
const LN = tagKey('LN')
const KEPT_PROBLEMS = 100
const codes = (text: string) => new Set(Array.from(text, c => c.charCodeAt(0)))
const REFERENCE_OPS = codes('MDN=X')
const CIGAR_OPS = codes('MIDNSHP=X')

const RECORD = {
  H: 72,
  S: 83,
  L: 76,
  E: 69,
  W: 87,
  P: 80,
} as const

function fieldEnd(bytes: Uint8Array, start: number, end: number) {
  const tab = bytes.indexOf(TAB, start)
  return tab < 0 || tab > end ? end : tab
}

function isSign(byte: number | undefined) {
  return byte === PLUS || byte === MINUS
}

function isDigits(bytes: Uint8Array, start: number, end: number) {
  let digits = end > start
  for (let i = start; i < end && digits; i++) {
    digits = bytes[i]! >= ZERO && bytes[i]! <= NINE
  }
  return digits
}

function digitsValue(bytes: Uint8Array, start: number, end: number) {
  let value = 0
  for (let i = start; i < end; i++) {
    value = value * 10 + bytes[i]! - ZERO
  }
  return value
}

function coordinate(bytes: Uint8Array, start: number, end: number) {
  return isDigits(bytes, start, end)
    ? digitsValue(bytes, start, end)
    : Number.NaN
}

// The bp a CIGAR covers of its reference, which on an L line is the `from`
// segment; 0 for `*`, a missing field and one that is no CIGAR
function cigarLength(bytes: Uint8Array, start: number, end: number) {
  let length = 0
  let digits = start
  let at = start
  while (at < end && bytes[at] !== TAB) {
    const byte = bytes[at]!
    if (byte < ZERO || byte > NINE) {
      if (at === digits || !CIGAR_OPS.has(byte)) {
        return 0
      }
      length += REFERENCE_OPS.has(byte) ? digitsValue(bytes, digits, at) : 0
      digits = at + 1
    }
    at++
  }
  return digits === at ? length : 0
}

// The bp between an E line's begin and end on its first segment, either of
// which ends in $ where it is the segment's end
function spanLength(bytes: Uint8Array, start: number, end: number) {
  const beginEnd = fieldEnd(bytes, start, end)
  const position = (from: number, to: number) =>
    coordinate(bytes, from, bytes[to - 1] === DOLLAR ? to - 1 : to)
  const length =
    position(beginEnd + 1, fieldEnd(bytes, beginEnd + 1, end)) -
    position(start, beginEnd)
  return length > 0 ? length : 0
}

export class GfaParser {
  private options: GfaOptions
  private names = new NameTable()
  private capacity = 0
  private declared = new Uint8Array(0)
  private declarations = new Column(Int32Array)
  private lengths = new Float64Array(0)
  private sequenceStarts = new Float64Array(0)
  private sequenceEnds = new Float64Array(0)
  private sequencePool = new BytePool()
  private tagColumns = new Map<number, TagColumnBuilder>()
  private header: Record<string, TagValue> = {}

  private linkFrom = new Column(Int32Array)
  private linkTo = new Column(Int32Array)
  private linkStrands = new Column(Uint8Array)
  private linkOverlaps = new Column(Int32Array)

  private pathKinds = new Column(Uint8Array)
  private pathNames: string[] = []
  private pathSamples: string[] = []
  private pathHaplotypes: string[] = []
  private pathContigs: string[] = []
  private pathStarts = new Column(Float64Array)
  private pathEnds = new Column(Float64Array)
  private pathSteps: Int32Array[] = []
  private pathReversed: Uint8Array[] = []
  private blocks = new StepBlocks()
  private scratchSteps = new Int32Array(1024)
  private scratchReversed = new Uint8Array(1024)

  private carry = new Uint8Array(0)
  private carried = 0
  private line = 0
  private problems: Problem[] = []
  private problemCounts: Partial<Record<ProblemKind, number>> = {}

  constructor(options: GfaOptions = {}) {
    this.options = options
    for (const name of options.segmentTags ?? []) {
      this.tagColumns.set(tagKey(name), new TagColumnBuilder(name))
    }
  }

  push(chunk: Uint8Array) {
    let start = 0
    const firstNewline = chunk.indexOf(NEWLINE)
    if (this.carried > 0) {
      const end = firstNewline < 0 ? chunk.length : firstNewline
      this.appendCarry(chunk, 0, end)
      if (firstNewline >= 0) {
        this.record(this.carry, 0, this.carried)
        this.carried = 0
        start = firstNewline + 1
      } else {
        start = chunk.length
      }
    }
    let newline = start === 0 ? firstNewline : chunk.indexOf(NEWLINE, start)
    while (newline >= 0) {
      this.record(chunk, start, newline)
      start = newline + 1
      newline = chunk.indexOf(NEWLINE, start)
    }
    if (start < chunk.length) {
      this.appendCarry(chunk, start, chunk.length)
    }
  }

  finish(): Gfa {
    if (this.carried > 0) {
      this.record(this.carry, 0, this.carried)
      this.carried = 0
    }
    const count = this.names.count
    const tags: Record<string, TagColumn> = {}
    for (const column of this.tagColumns.values()) {
      tags[column.name] = column.done(count)
    }
    const sequences = this.options.sequences
      ? {
          bytes: this.sequencePool.done(),
          starts: padded(Float64Array, this.sequenceStarts, count, -1),
          ends: padded(Float64Array, this.sequenceEnds, count, -1),
        }
      : undefined
    const gfa: Gfa = {
      header: this.header,
      segments: {
        count,
        names: this.names.done(),
        declared: padded(Uint8Array, this.declared, count, 0),
        declarations: this.declarations.done(),
        lengths: padded(Float64Array, this.lengths, count, 0),
        ...(sequences ? { sequences } : {}),
        tags,
      },
      links: {
        count: this.linkFrom.length,
        from: this.linkFrom.done(),
        to: this.linkTo.done(),
        strands: this.linkStrands.done(),
        overlaps: this.linkOverlaps.done(),
      },
      paths: {
        count: this.pathKinds.length,
        kinds: this.pathKinds.done(),
        names: this.pathNames,
        samples: this.pathSamples,
        haplotypes: this.pathHaplotypes,
        contigs: this.pathContigs,
        starts: this.pathStarts.done(),
        ends: this.pathEnds.done(),
        steps: this.pathSteps,
        reversed: this.pathReversed,
      },
      problems: this.problems,
      problemCounts: this.problemCounts,
    }
    nameTables.set(gfa, this.names)
    return gfa
  }

  private appendCarry(chunk: Uint8Array, start: number, end: number) {
    const needed = this.carried + end - start
    if (needed > this.carry.length) {
      this.carry = grown(
        Uint8Array,
        this.carry.subarray(0, this.carried),
        needed,
      )
    }
    this.carry.set(chunk.subarray(start, end), this.carried)
    this.carried = needed
  }

  private record(bytes: Uint8Array, start: number, lineEnd: number) {
    this.line++
    const end =
      lineEnd > start && bytes[lineEnd - 1] === CARRIAGE_RETURN
        ? lineEnd - 1
        : lineEnd
    const type = bytes[start]
    if (end > start && type !== HASH) {
      if (end - start < 2 || bytes[start + 1] !== TAB) {
        this.problem('truncated record', String.fromCharCode(type!))
      } else if (type === RECORD.S) {
        this.segment(bytes, start + 2, end)
      } else if (type === RECORD.L) {
        this.link(bytes, start + 2, end, false)
      } else if (type === RECORD.E) {
        this.link(bytes, start + 2, end, true)
      } else if (type === RECORD.W || type === RECORD.P) {
        this.path(bytes, start + 2, end, type === RECORD.W)
      } else if (type === RECORD.H) {
        Object.assign(this.header, parseTags(decode(bytes, start + 2, end)))
      } else {
        this.problem('unsupported record', String.fromCharCode(type!))
      }
    }
  }

  private problem(kind: ProblemKind, record: string) {
    if (this.options.strict) {
      throw new GfaParseError(this.line, kind, record)
    }
    const seen = this.problemCounts[kind] ?? 0
    this.problemCounts[kind] = seen + 1
    if (seen < KEPT_PROBLEMS) {
      this.problems.push({ line: this.line, kind, record })
    }
  }

  private intern(bytes: Uint8Array, start: number, end: number) {
    const index = this.names.intern(bytes, start, end)
    if (index >= this.capacity) {
      this.capacity = Math.max(index + 1, Math.ceil(this.capacity * 1.5) + 1024)
      this.declared = grown(Uint8Array, this.declared, this.capacity)
      this.lengths = grown(Float64Array, this.lengths, this.capacity)
      if (this.options.sequences) {
        this.sequenceStarts = grown(
          Float64Array,
          this.sequenceStarts,
          this.capacity,
          -1,
        )
        this.sequenceEnds = grown(
          Float64Array,
          this.sequenceEnds,
          this.capacity,
          -1,
        )
      }
    }
    return index
  }

  private segment(bytes: Uint8Array, start: number, end: number) {
    const nameEnd = fieldEnd(bytes, start, end)
    if (nameEnd === start) {
      this.problem('truncated record', 'S')
    } else {
      const index = this.intern(bytes, start, nameEnd)
      if (this.declared[index]) {
        this.problem('duplicate segment', 'S')
      } else {
        this.declared[index] = 1
        this.declarations.push(index)
        this.segmentFields(bytes, index, nameEnd + 1, end)
      }
    }
  }

  private segmentFields(
    bytes: Uint8Array,
    index: number,
    secondStart: number,
    end: number,
  ) {
    const secondEnd =
      secondStart > end ? end : fieldEnd(bytes, secondStart, end)
    const gfa2 = isDigits(bytes, secondStart, secondEnd)
    const sequenceStart = gfa2 ? secondEnd + 1 : secondStart
    const sequenceEnd =
      sequenceStart > end
        ? end
        : gfa2
          ? fieldEnd(bytes, sequenceStart, end)
          : secondEnd
    const sequenceLength = sequenceEnd - sequenceStart
    const absent =
      sequenceLength <= 0 ||
      (sequenceLength === 1 && bytes[sequenceStart] === STAR)
    const statedLength = gfa2
      ? digitsValue(bytes, secondStart, secondEnd)
      : this.segmentTags(bytes, index, sequenceEnd + 1, end)
    if (gfa2) {
      this.segmentTags(bytes, index, sequenceEnd + 1, end)
    }
    if (!absent && statedLength >= 0 && statedLength !== sequenceLength) {
      this.problem('length differs from LN', 'S')
    }
    this.lengths[index] = absent ? Math.max(statedLength, 0) : sequenceLength
    if (this.options.sequences && !absent) {
      const at = this.sequencePool.add(bytes, sequenceStart, sequenceEnd)
      this.sequenceStarts[index] = at
      this.sequenceEnds[index] = at + sequenceLength
    }
  }

  private segmentTags(
    bytes: Uint8Array,
    index: number,
    start: number,
    end: number,
  ) {
    let length = -1
    let at = start
    while (at < end) {
      const tagEnd = fieldEnd(bytes, at, end)
      if (isTagAt(bytes, at, tagEnd)) {
        const key = bytes[at]! * 256 + bytes[at + 1]!
        if (key === LN && isDigits(bytes, at + 5, tagEnd)) {
          length = digitsValue(bytes, at + 5, tagEnd)
        }
        const column = this.tagColumns.get(key)
        if (column && !column.set(index, bytes, at, tagEnd)) {
          this.problem('tag type differs', 'S')
        }
      }
      at = tagEnd + 1
    }
    return length
  }

  private link(bytes: Uint8Array, start: number, end: number, gfa2: boolean) {
    if (this.options.links !== false) {
      const fromStart = gfa2 ? fieldEnd(bytes, start, end) + 1 : start
      const fromEnd = fieldEnd(bytes, fromStart, end)
      const fromNameEnd = gfa2 ? fromEnd - 1 : fromEnd
      const fromSign = gfa2 ? fromNameEnd : fromEnd + 1
      const toStart = gfa2 ? fromEnd + 1 : fieldEnd(bytes, fromSign, end) + 1
      const toEnd = toStart > end ? end : fieldEnd(bytes, toStart, end)
      const toNameEnd = gfa2 ? toEnd - 1 : toEnd
      const toSign = gfa2 ? toNameEnd : toEnd + 1
      const signsAlone =
        gfa2 ||
        (fieldEnd(bytes, fromSign, end) === fromSign + 1 &&
          fieldEnd(bytes, toSign, end) === toSign + 1)
      const complete =
        fromNameEnd > fromStart &&
        toNameEnd > toStart &&
        toSign < end &&
        isSign(bytes[fromSign]) &&
        isSign(bytes[toSign]) &&
        signsAlone
      if (complete) {
        this.linkFrom.push(this.intern(bytes, fromStart, fromNameEnd))
        this.linkTo.push(this.intern(bytes, toStart, toNameEnd))
        this.linkStrands.push(
          (bytes[fromSign] === MINUS ? 1 : 0) |
            (bytes[toSign] === MINUS ? 2 : 0),
        )
        const overlapStart = fieldEnd(bytes, toSign, end) + 1
        this.linkOverlaps.push(
          gfa2
            ? spanLength(bytes, overlapStart, end)
            : cigarLength(bytes, overlapStart, end),
        )
      } else {
        this.problem('truncated record', gfa2 ? 'E' : 'L')
      }
    }
  }

  private path(bytes: Uint8Array, start: number, end: number, walk: boolean) {
    if (this.options.paths !== false || this.options.onPath) {
      const fields: number[] = [start]
      const wanted = walk ? 6 : 2
      let at = start
      while (fields.length <= wanted && at < end) {
        at = fieldEnd(bytes, at, end) + 1
        fields.push(at)
      }
      if (fields.length <= wanted || fields[wanted - 1]! >= end) {
        this.problem('truncated record', walk ? 'W' : 'P')
      } else {
        this.pathFields(bytes, fields, walk, end)
      }
    }
  }

  private pathFields(
    bytes: Uint8Array,
    fields: number[],
    walk: boolean,
    end: number,
  ) {
    const field = (i: number) =>
      decode(bytes, fields[i]!, Math.min(fields[i + 1]! - 1, end))
    const bodyStart = fields[walk ? 5 : 1]!
    const bodyEnd = Math.min(fields[walk ? 6 : 2]! - 1, end)
    const count = walk
      ? this.walkSteps(bytes, bodyStart, bodyEnd)
      : this.linkedSteps(bytes, bodyStart, bodyEnd)
    if (count < 0) {
      this.problem('bad step', walk ? 'W' : 'P')
    } else {
      const sample = walk ? field(0) : ''
      const haplotype = walk ? field(1) : ''
      const contig = walk ? field(2) : ''
      const info: PathInfo = {
        kind: walk ? 'W' : 'P',
        name: walk ? `${sample}#${haplotype}#${contig}` : field(0),
        sample,
        haplotype,
        contig,
        start: walk
          ? coordinate(bytes, fields[3]!, fields[4]! - 1)
          : Number.NaN,
        end: walk ? coordinate(bytes, fields[4]!, fields[5]! - 1) : Number.NaN,
      }
      const steps = this.scratchSteps.subarray(0, count)
      const reversed = this.scratchReversed.subarray(0, count)
      const visited = this.options.onPath?.(info, steps, reversed)
      if (this.options.paths !== false && visited !== false) {
        this.keepPath(info, count)
      }
    }
  }

  private keepPath(info: PathInfo, count: number) {
    const kept = this.blocks.take(
      this.scratchSteps,
      this.scratchReversed,
      count,
    )
    this.pathKinds.push(PATH_KIND[info.kind])
    this.pathNames.push(info.name)
    this.pathSamples.push(info.sample)
    this.pathHaplotypes.push(info.haplotype)
    this.pathContigs.push(info.contig)
    this.pathStarts.push(info.start)
    this.pathEnds.push(info.end)
    this.pathSteps.push(kept.steps)
    this.pathReversed.push(kept.reversed)
  }

  private ensureScratch(count: number) {
    if (count > this.scratchSteps.length) {
      this.scratchSteps = grown(Int32Array, this.scratchSteps, count)
      this.scratchReversed = grown(Uint8Array, this.scratchReversed, count)
    }
  }

  private walkSteps(bytes: Uint8Array, start: number, end: number) {
    let count = 0
    for (let i = start; i < end; i++) {
      const byte = bytes[i]
      count += byte === GREATER || byte === LESS ? 1 : 0
    }
    this.ensureScratch(count)
    let step = 0
    let at = start
    let good = bytes[start] === GREATER || bytes[start] === LESS
    while (good && at < end) {
      const nameStart = at + 1
      let nameEnd = nameStart
      while (
        nameEnd < end &&
        bytes[nameEnd] !== GREATER &&
        bytes[nameEnd] !== LESS
      ) {
        nameEnd++
      }
      good = nameEnd > nameStart
      if (good) {
        this.scratchReversed[step] = bytes[at] === LESS ? 1 : 0
        this.scratchSteps[step] = this.intern(bytes, nameStart, nameEnd)
        step++
      }
      at = nameEnd
    }
    return good ? step : -1
  }

  private linkedSteps(bytes: Uint8Array, start: number, end: number) {
    let count = 1
    for (let i = start; i < end; i++) {
      const byte = bytes[i]
      count += byte === COMMA || byte === SEMICOLON ? 1 : 0
    }
    this.ensureScratch(count)
    let step = 0
    let at = start
    let good = end > start
    while (good && at < end) {
      let stepEnd = at
      while (
        stepEnd < end &&
        bytes[stepEnd] !== COMMA &&
        bytes[stepEnd] !== SEMICOLON
      ) {
        stepEnd++
      }
      const sign = bytes[stepEnd - 1]
      good = stepEnd - at >= 2 && (sign === PLUS || sign === MINUS)
      if (good) {
        this.scratchReversed[step] = sign === MINUS ? 1 : 0
        this.scratchSteps[step] = this.intern(bytes, at, stepEnd - 1)
        step++
      }
      at = stepEnd + 1
    }
    return good && step === count ? step : -1
  }
}
