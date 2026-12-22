# @gmod/gfa

Fast streaming GFA (Graphical Fragment Assembly) parser into typed-array
columns. It reads files past V8's longest string: a 5.9 GB chromosome graph with
630M path steps parses in about 23 s in Node.

## For larger graphs, index instead of parsing

This package reads a whole GFA into memory. Past a few hundred megabytes,
especially in a browser, index the graph once with
[gfa-to-tabix](https://github.com/GMOD/gfa-to-tabix) and read only the region
you need with [@gmod/gfa-tabix](https://github.com/GMOD/gfa-tabix-js):

```bash
gfa-to-tabix build graph.gfa.gz --reference GRCh38 -o graph --walks
```

@gmod/gfa-tabix then fetches any region's nodes, links and haplotype walks from
a static web host without downloading the whole graph. That is how JBrowse and
the graph viewers built on it handle whole-genome pangenomes.

## Usage

```ts
import { parseGfa, readGfa, segmentName } from '@gmod/gfa'

const gfa = parseGfa(bytes, { segmentTags: ['SN', 'SO'] })
// or, streamed: await readGfa(file.stream())

for (let i = 0; i < gfa.paths.count; i++) {
  const steps = gfa.paths.steps[i]
  const reversed = gfa.paths.reversed[i]
  console.log(gfa.paths.names[i], steps.length, segmentName(gfa, steps[0]))
}
```

- `segments`: `lengths`, `declared` and the asked-for tag columns, indexed by
  segment, which is the order the file first names them; `declarations` lists
  them in the order their S lines come; names through `segmentName` and
  `segmentIndex`, sequences (with `sequences: true`) through `sequenceOf`
- `links`: `from`, `to`, `strands` (bit 1: from reversed, bit 2: to reversed)
  and `overlaps`, the bp at the end of `from` that the start of `to` repeats, 0
  for `*`; where the CIGAR has insertions or deletions, `to` repeats a different
  number
- `paths`: P and W lines, each as `steps` (segment indexes) and `reversed`;
  `onPath` sees each as it is read, in arrays reused for the next one
- `pathRange(name, pathLength(gfa, i))`: where a P line sits on its path, from
  odgi's `:start-end`, vg's `[start-end]` or a fourth `#` field, read as
  gfa-to-tabix reads them
- `problems`: records that could not be read, with line numbers; `strict: true`
  throws instead

Gzipped or bgzipped files are inflated by the caller, e.g. with
`@gmod/bgzf-filehandle`.

See [docs/design.md](docs/design.md) for the decisions and measurements.
