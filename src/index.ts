import { nameTables } from './names.ts'
import { GfaParser } from './parser.ts'
import { decode } from './tags.ts'

import type { Gfa, GfaOptions } from './parser.ts'

export { GfaParseError, GfaParser, PATH_KIND } from './parser.ts'
export { parseTags } from './tags.ts'
export { pathHaplotype, pathRange, pathSample } from './pathNames.ts'
export type { PathRange, PathRefusal } from './pathNames.ts'
export type {
  Gfa,
  GfaOptions,
  PathInfo,
  Problem,
  ProblemKind,
} from './parser.ts'
export type { TagColumn, TagValue } from './tags.ts'

export type GfaSource =
  ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | Iterable<Uint8Array>

export function parseGfa(input: Uint8Array | string, options?: GfaOptions) {
  const parser = new GfaParser(options)
  parser.push(
    typeof input === 'string' ? new TextEncoder().encode(input) : input,
  )
  return parser.finish()
}

export async function readGfa(source: GfaSource, options?: GfaOptions) {
  const parser = new GfaParser(options)
  if ('getReader' in source) {
    const reader = source.getReader()
    try {
      let result = await reader.read()
      while (!result.done) {
        parser.push(result.value)
        result = await reader.read()
      }
    } catch (error) {
      // so a refused file is not downloaded further. Not awaited: on one branch
      // of a tee() or a cloned response, cancel waits for the other branch. It
      // rejects on an errored stream, whose error is already thrown.
      void reader.cancel(error).catch(() => undefined)
      throw error
    }
  } else {
    for await (const chunk of source) {
      parser.push(chunk)
    }
  }
  return parser.finish()
}

export function segmentName(gfa: Gfa, index: number) {
  const { bytes, offsets } = gfa.segments.names
  return decode(bytes, offsets[index]!, offsets[index + 1]!)
}

const indexes = new WeakMap<Gfa, Map<string, number>>()

export function segmentIndex(gfa: Gfa, name: string) {
  const table = nameTables.get(gfa)
  return table ? table.find(name) : segmentIndexFromNames(gfa, name)
}

function segmentIndexFromNames(gfa: Gfa, name: string) {
  let index = indexes.get(gfa)
  if (!index) {
    index = new Map()
    for (let i = 0; i < gfa.segments.count; i++) {
      index.set(segmentName(gfa, i), i)
    }
    indexes.set(gfa, index)
  }
  return index.get(name)
}

export function sequenceOf(gfa: Gfa, index: number) {
  const sequences = gfa.segments.sequences
  const start = sequences?.starts[index] ?? -1
  return sequences && start >= 0
    ? decode(sequences.bytes, start, sequences.ends[index]!)
    : undefined
}

export function pathLength(gfa: Gfa, index: number) {
  const lengths = gfa.segments.lengths
  let bp = 0
  for (const step of gfa.paths.steps[index] ?? []) {
    bp += lengths[step]!
  }
  return bp
}
