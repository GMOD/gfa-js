import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { parseGfa, pathHaplotype, pathLength, pathRange } from '../src/index.ts'

const table = readFileSync(new URL('p-names.tsv', import.meta.url), 'utf8')
  .split('\n')
  .slice(1)
  .filter(row => row.includes('\t'))
  .map(row => row.split('\t'))

describe('pathRange', () => {
  it('reads every row of the table gfa-to-tabix reads its P line names by', () => {
    expect(table.length).toBeGreaterThan(60)
    for (const [name = '', bp = '', path, start, haplotype] of table) {
      const range = pathRange(name, Number(bp))
      const read =
        'refused' in range
          ? ['refused', range.refused, '.']
          : [range.path, String(range.start), pathHaplotype(range.path)]
      expect(read, `${name} of ${bp} bp`).toEqual([path, start, haplotype])
    }
  })

  it('ends a range at its start plus the bp of its steps', () => {
    expect(pathRange('H#1#c[100-116]', 16)).toEqual({
      path: 'H#1#c',
      start: 100,
      end: 116,
    })
  })

  it('refuses starts that add up past 2^64', () => {
    expect(
      pathRange('H#1#c#9999999999999999999[9999999999999999999]', 6),
    ).toEqual({
      refused: 'overflow',
    })
  })
})

describe('pathLength', () => {
  it('adds up the lengths of a path’s segments, segments declared after it included', () => {
    const gfa = parseGfa('P\tH#1#c[100-106]\ta+,b-\t*\nS\ta\tACGT\nS\tb\tGG\n')
    expect(pathLength(gfa, 0)).toBe(6)
    expect(pathRange(gfa.paths.names[0]!, pathLength(gfa, 0))).toEqual({
      path: 'H#1#c',
      start: 100,
      end: 106,
    })
  })
})
