import { describe, expect, it } from 'vitest'

import {
  GfaParseError,
  GfaParser,
  parseGfa,
  parseTags,
  readGfa,
  segmentIndex,
  segmentName,
  sequenceOf,
} from '../src/index.ts'

import type { Gfa, GfaOptions } from '../src/index.ts'

const lines = (...rows: string[]) => rows.join('\n') + '\n'

function names(gfa: Gfa) {
  return Array.from({ length: gfa.segments.count }, (_, i) =>
    segmentName(gfa, i),
  )
}

function pathView(gfa: Gfa, i: number) {
  return Array.from(
    gfa.paths.steps[i]!,
    (step, k) =>
      `${gfa.paths.reversed[i]![k] ? '<' : '>'}${segmentName(gfa, step)}`,
  ).join('')
}

function linkView(gfa: Gfa) {
  return Array.from(gfa.links.from, (from, i) => {
    const strands = gfa.links.strands[i]!
    return `${segmentName(gfa, from)}${strands & 1 ? '-' : '+'} ${segmentName(gfa, gfa.links.to[i]!)}${strands & 2 ? '-' : '+'}`
  })
}

function summary(gfa: Gfa) {
  return {
    header: gfa.header,
    names: names(gfa),
    declared: Array.from(gfa.segments.declared),
    lengths: Array.from(gfa.segments.lengths),
    links: linkView(gfa),
    paths: Array.from({ length: gfa.paths.count }, (_, i) => ({
      name: gfa.paths.names[i],
      kind: gfa.paths.kinds[i],
      start: gfa.paths.starts[i],
      end: gfa.paths.ends[i],
      steps: pathView(gfa, i),
    })),
    problems: gfa.problems,
  }
}

const graph = lines(
  'H\tVN:Z:1.1\trv:i:2',
  'S\t1\tACGT\tSN:Z:chr1\tSO:i:0',
  'S\t2\t*\tLN:i:7\tSN:Z:chr1\tSO:i:4',
  'S\t3\tGG',
  'L\t1\t+\t2\t-\t0M',
  'L\t2\t-\t3\t+\t*\tRC:i:4',
  'W\tHG01\t1\tchr1\t10\t23\t>1<2>3',
  'W\tHG01\t2\tchr1\t*\t*\t>1>3',
  'P\tref\t1+,2-,3+\t*',
)

describe('parseGfa', () => {
  it('reads segments, links, walks and paths into columns', () => {
    expect(summary(parseGfa(graph))).toEqual({
      header: { VN: '1.1', rv: 2 },
      names: ['1', '2', '3'],
      declared: [1, 1, 1],
      lengths: [4, 7, 2],
      links: ['1+ 2-', '2- 3+'],
      paths: [
        { name: 'HG01#1#chr1', kind: 1, start: 10, end: 23, steps: '>1<2>3' },
        {
          name: 'HG01#2#chr1',
          kind: 1,
          start: Number.NaN,
          end: Number.NaN,
          steps: '>1>3',
        },
        {
          name: 'ref',
          kind: 0,
          start: Number.NaN,
          end: Number.NaN,
          steps: '>1<2>3',
        },
      ],
      problems: [],
    })
  })

  it('gives the same graph for every split of the input into two chunks', () => {
    const bytes = new TextEncoder().encode(graph)
    const whole = summary(parseGfa(bytes))
    for (let at = 0; at <= bytes.length; at++) {
      const parser = new GfaParser()
      parser.push(bytes.slice(0, at))
      parser.push(bytes.slice(at))
      expect(summary(parser.finish())).toEqual(whole)
    }
  })

  it('reads a file fed one byte at a time', () => {
    const bytes = new TextEncoder().encode(graph)
    const parser = new GfaParser()
    for (let i = 0; i < bytes.length; i++) {
      parser.push(bytes.subarray(i, i + 1))
    }
    expect(summary(parser.finish())).toEqual(summary(parseGfa(graph)))
  })

  it('reads a last line with no newline, CRLF line ends, comments and blank lines', () => {
    const gfa = parseGfa('# made by hand\r\n\r\nS\ta\tACG\r\nS\tb\tT\tLN:i:1')
    expect(names(gfa)).toEqual(['a', 'b'])
    expect(Array.from(gfa.segments.lengths)).toEqual([3, 1])
    expect(gfa.problems).toEqual([])
  })

  it('keeps names that look numeric but are not the same number apart', () => {
    const gfa = parseGfa(
      lines('S\t1\tA', 'S\t01\tC', 'S\t001\tG', 'L\t01\t+\t1\t+\t*'),
    )
    expect(names(gfa)).toEqual(['1', '01', '001'])
    expect(linkView(gfa)).toEqual(['01+ 1+'])
  })

  it('finds numeric ids that arrive far apart and out of order', () => {
    const ids = [5, 9_000_000_000, 3, 1 << 30, 6, 4, 9_000_000_001]
    const gfa = parseGfa(
      lines(
        ...ids.map(id => `S\t${id}\tA`),
        `W\ts\t0\tc\t0\t7\t${ids.map(id => `>${id}`).join('')}`,
      ),
    )
    expect(names(gfa)).toEqual(ids.map(String))
    expect(pathView(gfa, 0)).toEqual(ids.map(id => `>${id}`).join(''))
  })

  it('finds sparse numeric ids once the dense pages run out', () => {
    const ids = Array.from({ length: 300 }, (_, i) => (i * 7 + 1) * 2 ** 20 + i)
    const walk = [...ids]
      .reverse()
      .map(id => `<${id}`)
      .join('')
    const gfa = parseGfa(
      lines(...ids.map(id => `S\t${id}\tA`), `W\ts\t0\tc\t0\t300\t${walk}`),
    )
    expect(gfa.segments.count).toBe(300)
    expect(pathView(gfa, 0)).toBe(walk)
    expect(segmentIndex(gfa, String(ids[299]))).toBe(299)
  })

  it('keeps every path intact across step blocks', () => {
    let seed = 7
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    const sizes = [20_000, 20_000, 20_000, 20_000, 20_000, 20_000, 3, 200_000]
    for (let i = 0; i < 40; i++) {
      sizes.push(1 + random(30_000))
    }
    const walks = sizes.map(size =>
      Array.from(
        { length: size },
        () => `${random(2) ? '<' : '>'}${1 + random(500)}`,
      ).join(''),
    )
    const gfa = parseGfa(
      lines(...walks.map((walk, i) => `W\ts${i}\t0\tc\t0\t1\t${walk}`)),
    )
    expect(gfa.paths.count).toBe(walks.length)
    walks.forEach((walk, i) => {
      expect(pathView(gfa, i)).toBe(walk)
    })
  })

  it('interns many string names through rehashing', () => {
    const count = 100_000
    const segments = Array.from({ length: count }, (_, i) => `S\tseg${i}\tA`)
    const steps = Array.from(
      { length: count },
      (_, i) => `seg${count - 1 - i}+`,
    )
    const gfa = parseGfa(lines(...segments, `P\tall\t${steps.join(',')}\t*`))
    expect(gfa.segments.count).toBe(count)
    expect(segmentName(gfa, gfa.paths.steps[0]![0]!)).toBe(`seg${count - 1}`)
    expect(segmentIndex(gfa, 'seg77')).toBe(77)
  })

  it('reads names outside ASCII', () => {
    const gfa = parseGfa(
      lines('S\tnœud\tA', 'S\t節\tC', 'L\tnœud\t+\t節\t-\t*'),
    )
    expect(names(gfa)).toEqual(['nœud', '節'])
    expect(linkView(gfa)).toEqual(['nœud+ 節-'])
  })

  it('lists segments in the order their S lines come', () => {
    const gfa = parseGfa(
      lines('S\ta\tA', 'L\ta\t+\tc\t+\t*', 'S\tb\tA', 'S\tc\tA'),
    )
    expect(names(gfa)).toEqual(['a', 'c', 'b'])
    expect(
      Array.from(gfa.segments.declarations, i => segmentName(gfa, i)),
    ).toEqual(['a', 'b', 'c'])
  })

  it('marks segments that links and walks name but no S line declares', () => {
    const gfa = parseGfa(
      lines('S\ta\tA', 'L\ta\t+\tb\t+\t*', 'W\ts\t0\tc\t0\t1\t>a>c'),
    )
    expect(names(gfa)).toEqual(['a', 'b', 'c'])
    expect(Array.from(gfa.segments.declared)).toEqual([1, 0, 0])
  })

  it('splits P bodies on the jumps of GFA 1.2 as well as on commas', () => {
    expect(pathView(parseGfa(lines('P\tp\ta+;b-,c+\t*')), 0)).toBe('>a<b>c')
  })

  it('reads GFA2 segments and edges', () => {
    const gfa = parseGfa(
      lines(
        'H\tVN:Z:2.0',
        'S\ts1\t4\tACGT',
        'S\ts2\t9\t*',
        'E\te1\ts1+\ts2-\t3\t4$\t0\t1\t1M',
        'E\t*\ts2-\ts1+\t0\t1\t3\t4$\t*',
        'E\t*\ts2-\ts1+\t2\t9$\t0\t4$\t*',
        'E\t*\ts2+\ts1+\t9$\t9$\t0\t0\t*',
        'E\t*\ts1+\ts2+',
      ),
    )
    expect(Array.from(gfa.links.overlaps)).toEqual([1, 1, 7, 0, 0])
    expect(Array.from(gfa.segments.lengths)).toEqual([4, 9])
    expect(linkView(gfa)).toEqual([
      's1+ s2-',
      's2- s1+',
      's2- s1+',
      's2+ s1+',
      's1+ s2+',
    ])
  })
})

describe('options', () => {
  it('keeps sequences only when asked', () => {
    expect(parseGfa(graph).segments.sequences).toBeUndefined()
    const gfa = parseGfa(graph, { sequences: true })
    expect([0, 1, 2].map(i => sequenceOf(gfa, i))).toEqual([
      'ACGT',
      undefined,
      'GG',
    ])
  })

  it('keeps the segment tags asked for as columns', () => {
    const gfa = parseGfa(graph, { segmentTags: ['SN', 'SO', 'XX'] })
    const { SN, SO, XX } = gfa.segments.tags
    expect(SN).toEqual({
      type: 'string',
      codes: Int32Array.from([0, 0, -1]),
      values: ['chr1'],
    })
    expect(SO).toEqual({
      type: 'number',
      values: Float64Array.from([0, 4, Number.NaN]),
    })
    expect(XX).toEqual({
      type: 'string',
      codes: new Int32Array(3).fill(-1),
      values: [],
    })
  })

  it('keeps lengths and integer tags past 32 bits, and negative ones', () => {
    const gfa = parseGfa(
      lines('S\ta\t*\tLN:i:3000000000\tdv:i:-12', 'S\tb\t5000000000\t*'),
      { segmentTags: ['dv'] },
    )
    expect(Array.from(gfa.segments.lengths)).toEqual([3e9, 5e9])
    expect(gfa.segments.tags.dv).toEqual({
      type: 'number',
      values: Float64Array.from([-12, Number.NaN]),
    })
  })

  it('finds segments by name, numeric or not, and misses unknown ones', () => {
    const gfa = parseGfa(lines('S\t7\tA', 'S\tx7\tC', 'S\t9000000000\tG'))
    expect(segmentIndex(gfa, '7')).toBe(0)
    expect(segmentIndex(gfa, 'x7')).toBe(1)
    expect(segmentIndex(gfa, '9000000000')).toBe(2)
    expect(segmentIndex(gfa, '8')).toBeUndefined()
    expect(segmentIndex(gfa, '07')).toBeUndefined()
  })

  it('reports a tag whose type changes between segments', () => {
    const gfa = parseGfa(lines('S\ta\tA\tdp:i:3', 'S\tb\tA\tdp:Z:many'), {
      segmentTags: ['dp'],
    })
    expect(gfa.segments.tags.dp).toEqual({
      type: 'number',
      values: Float64Array.from([3, Number.NaN]),
    })
    expect(gfa.problems).toEqual([
      { line: 2, kind: 'tag type differs', record: 'S' },
    ])
  })

  it('skips links and paths when told to', () => {
    const gfa = parseGfa(graph, { links: false, paths: false })
    expect(gfa.links.count).toBe(0)
    expect(gfa.paths.count).toBe(0)
    expect(gfa.segments.count).toBe(3)
  })

  it('shows each path to onPath and keeps only those it does not refuse', () => {
    const seen: string[] = []
    const options: GfaOptions = {
      onPath: (path, steps) => {
        seen.push(`${path.name}:${steps.length}`)
        return path.kind === 'W'
      },
    }
    const gfa = parseGfa(graph, options)
    expect(seen).toEqual(['HG01#1#chr1:3', 'HG01#2#chr1:2', 'ref:3'])
    expect(gfa.paths.names).toEqual(['HG01#1#chr1', 'HG01#2#chr1'])
  })

  it('visits paths without keeping any when paths is false', () => {
    let steps = 0
    const gfa = parseGfa(graph, {
      paths: false,
      onPath: (_path, pathSteps) => {
        steps += pathSteps.length
      },
    })
    expect(steps).toBe(8)
    expect(gfa.paths.count).toBe(0)
  })
})

describe('problems', () => {
  const broken = lines(
    'S\ta\tACGT\tLN:i:5',
    'S\ta\tA',
    'S',
    'L\ta\t+\tb',
    'W\ts\t0\tc\t0\t1',
    'W\ts\t0\tc\t0\t1\ta>b',
    'P\tp\ta+,b\t*',
    'C\ta\t+\tb\t+\t0\t*',
    'S\tb\tA',
  )

  it('keeps reading past broken records and says where each was', () => {
    const gfa = parseGfa(broken)
    expect(names(gfa)).toEqual(['a', 'b'])
    expect(Array.from(gfa.segments.lengths)).toEqual([4, 1])
    expect(gfa.problems).toEqual([
      { line: 1, kind: 'length differs from LN', record: 'S' },
      { line: 2, kind: 'duplicate segment', record: 'S' },
      { line: 3, kind: 'truncated record', record: 'S' },
      { line: 4, kind: 'truncated record', record: 'L' },
      { line: 5, kind: 'truncated record', record: 'W' },
      { line: 6, kind: 'bad step', record: 'W' },
      { line: 7, kind: 'bad step', record: 'P' },
      { line: 8, kind: 'unsupported record', record: 'C' },
    ])
  })

  it('refuses links whose orientations are missing or not + or -', () => {
    const gfa = parseGfa(
      lines(
        'L\ta\tb\t+\t*',
        'L\ta\t+\tb\tx\t*',
        'L\ta\t+-\tb\t+\t*',
        'E\te\tab\tcd\t0\t1\t0\t1\t*',
        'L\ta\t+\tb\t-\t*',
      ),
    )
    expect(linkView(gfa)).toEqual(['a+ b-'])
    expect(gfa.problemCounts).toEqual({ 'truncated record': 4 })
  })

  it('reads the bp of the from segment each L line overlap covers', () => {
    const overlaps = [
      '500M',
      '0M',
      '*',
      '10M2I3D5M',
      '4=1X2N9S',
      '12',
      'M',
      '7M3',
      '5Q',
      '47M\tRC:i:4',
    ]
    const gfa = parseGfa(
      lines(...overlaps.map(o => `L\ta\t+\tb\t-\t${o}`), 'L\ta\t+\tb\t-'),
    )
    expect(Array.from(gfa.links.overlaps)).toEqual([
      500, 0, 0, 18, 7, 0, 0, 0, 0, 47, 0,
    ])
  })

  it('counts every problem but keeps the first hundred of a kind', () => {
    const gfa = parseGfa(
      lines(...Array.from({ length: 150 }, () => 'J\ta\t+\tb\t+\t*')),
    )
    expect(gfa.problems).toHaveLength(100)
    expect(gfa.problemCounts).toEqual({ 'unsupported record': 150 })
  })

  it('throws at the first problem when strict', () => {
    expect(() => parseGfa(broken, { strict: true })).toThrow(GfaParseError)
    expect(() => parseGfa(broken, { strict: true })).toThrow(
      'line 1: length differs from LN (S record)',
    )
  })

  it.each([',', ';'])('rejects a path ending with %s', separator => {
    const input = lines(
      'S\t1\t*',
      'S\t2\t*',
      `P\tbad\t1+${separator}\t*`,
      `P\tok\t1+${separator}2-\t*`,
    )
    const parsed = parseGfa(input)
    expect(parsed.paths.names).toEqual(['ok'])
    expect(parsed.problems).toEqual([
      { line: 3, kind: 'bad step', record: 'P' },
    ])
    expect(() => parseGfa(input, { strict: true })).toThrow(
      'line 3: bad step (P record)',
    )
  })
})

describe('readGfa', () => {
  it('reads a ReadableStream in chunks', async () => {
    const bytes = new TextEncoder().encode(graph)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) {
          controller.enqueue(bytes.slice(at, at + 7))
        }
        controller.close()
      },
    })
    expect(summary(await readGfa(stream))).toEqual(summary(parseGfa(graph)))
  })

  it('cancels a ReadableStream whose file it refuses', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('J\ta\n'))
      },
      cancel() {
        cancelled = true
      },
    })
    await expect(readGfa(stream, { strict: true })).rejects.toThrow(
      GfaParseError,
    )
    expect(cancelled).toBe(true)
  })

  it('throws for a refused file while the other branch of a tee is open', async () => {
    const [stream] = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('J\ta\n'))
      },
    }).tee()
    await expect(readGfa(stream, { strict: true })).rejects.toThrow(
      GfaParseError,
    )
  })

  it('reads an iterable of chunks', async () => {
    const bytes = new TextEncoder().encode(graph)
    const gfa = await readGfa([bytes.slice(0, 40), bytes.slice(40)])
    expect(summary(gfa)).toEqual(summary(parseGfa(graph)))
  })
})

describe('parseTags', () => {
  it('types values by their tag type and keeps colons in values', () => {
    expect(
      parseTags('SN:Z:chr1:1-100\tSO:i:42\tdp:f:0.5\tbad\tXX:A:c'),
    ).toEqual({
      SN: 'chr1:1-100',
      SO: 42,
      dp: 0.5,
      XX: 'c',
    })
  })
})
