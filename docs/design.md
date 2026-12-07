# Design

`@gmod/gfa` reads GFA into typed-array columns, fast enough and lean enough for
whole-chromosome pangenome graphs in a browser or in Node. It parses and nothing
more, as `@gmod/bed` does: it opens no files and inflates nothing, and what a
graph means for drawing (orientation, link dedupe, references, departures) stays
with each consumer.

## Measured

Node 24.22 on a quiet 24-core machine, streamed in 4 MiB chunks, default options
(no sequences, no tags but LN):

| File                                  | Size   | Steps | Time   | Peak RSS |
| ------------------------------------- | ------ | ----- | ------ | -------- |
| kiv2_all.gfa (W lines)                | 63 MB  | 6.1M  | 0.33 s | 160 MB   |
| chr22 MC slice (3.1M S, 4.7M L, 70 W) | 478 MB | 33M   | 2.05 s | 441 MB   |
| chr22 MC graph, whole (P lines)       | 5.9 GB | 630M  | 22.7 s | 3.2 GB   |

For comparison on the 478 MB slice, bandage-core's `parseGFA` took 6.1 s and 5.1
GB, and pantubemap's `GfaGraph` 17 s and 2.3 GB. Neither can open the 5.9 GB
graph: it is past V8's longest string.

## Decisions

- **Bytes in, streamed.** `GfaParser.push` takes chunks of any size, and a whole
  buffer is one chunk. No JS string holds the file, so size is bounded by
  memory, not by V8's string limit. Only a line that crosses a chunk end is
  copied, once.
- **Segment names are what decide speed.** A plain-decimal id indexes a page of
  a lazily allocated table (64Ki entries a page, ids below 2^31); any other name
  goes through FNV-1a over its bytes with open addressing, and no string is made
  while parsing. Pages are capped at 8 slots per segment plus 4Mi, so sparse ids
  fall back to the hash instead of allocating pages. `01` and `1` stay different
  segments. Profiling showed a `Map` or a hash for numeric ids costing 3x the
  whole parse.
- **Steps as two arrays, per path.** `steps: Int32Array` (segment index) and
  `reversed: Uint8Array`, the shape of pantubemap's paths. Each path's arrays
  are views into shared blocks that grow to 16Mi steps; a longer path gets its
  own. No array is ever doubled and copied, which keeps peak memory near the
  final size and keeps every offset within Int32. bandage-core's `GraphTables`
  still converts: it keeps one flat step array with offsets, numbers declared
  segments before undeclared ones where this numbers them by first mention, and
  holds names as strings.
- **Columns are views.** Every column, and every path's steps, views a larger
  buffer (up to 1.5x a column, and a shared block for steps). Copy with
  `slice()` before posting one path to a worker; transferring its `buffer` would
  detach every other path in the same block.
- **Lengths are a `Float64Array`**, so `LN` past 2^31 stays exact.
- **Tags are asked for by name.** `segmentTags: ['SN', 'SO']` makes a column per
  tag: `i`/`f` into a `Float64Array` with NaN where absent, anything else into
  codes over a string table. `LN` is always read for lengths. Keeping raw tag
  bytes for later was rejected: it holds the input alive, which defeats
  streaming.
- **Sequences are off by default**, and when on are copied into one byte pool
  read with `sequenceOf`.
- **Sequence length wins over LN.** A segment with both uses its sequence's
  length and reports `length differs from LN` when they disagree. bandage-core's
  parser lets LN win; check this when migrating it.
- **Lenient, with line numbers.** A broken record is dropped and listed in
  `problems` (the first 100 of each kind; `problemCounts` has every count).
  `strict: true` throws `GfaParseError` at the first.
- **Records:** GFA1 `H`, `S`, `L`, `P` (with GFA 1.2's `;` read as a step
  separator) and `W`; GFA2 `S`, and `E` read as a link. `C`, `J`, `O`, `U`, `F`
  and `G` are reported as unsupported, not skipped silently.
- **`onPath`** sees each path as it is read, and returning `false` drops it;
  with `paths: false` nothing is kept, so a caller can cut a window out of a
  graph too large to hold. Its `steps` and `reversed` are reused for the next
  path: copy what you keep.
- **`segmentIndex` reuses the parser's name table**, so a lookup makes no string
  for any other segment.
- **No decompression and no file opening.** Callers inflate with
  `@gmod/bgzf-filehandle`'s `unzip`, which reads bgzip as well as gzip
  (`DecompressionStream` stops after the first bgzip block in Node 24).
  Streaming inflate would only help multi-GB gzipped files, which belong in
  gfa-to-tabix; in Node, `zlib.createGunzip()` chunks can go to `readGfa`.
- **P line names follow gfa-to-tabix.** `pathRange(name, bp)` reads odgi's
  `:start-end` where the steps span it, vg's `[start]` or `[start-end]` beneath
  it, and a fourth `#` field beneath that, the starts adding up; it refuses what
  gfa-to-tabix refuses. Its test reads every row of gfa-to-tabix's
  `docs/walks-container/dialect/p-names.tsv`, copied to `test/p-names.tsv` from
  gfa-to-tabix 2672d9d; copy it again when that table changes. `pathHaplotype`
  and `pathSample` list a path as that table does.
- **No one-line record parser.** gfa-tabix's rows are BED and its walk files
  binary, so nothing needed one; `parseTags` covers the tag grammar.
- **No wasm.** The same algorithm compiled from C ran no faster than this in V8;
  only native code was about 2x faster.

## Not yet

- A builder and writer, so gfa-tabix and gbz-base can hand tables over instead
  of writing GFA text for bandage-core to parse again.
- A range reader over a whole GFA belongs in `@gmod/gfa-tabix`, beside
  `WalkFile`, built on this package: gfa-tabix already owns `GraphTables`, the
  range options, budgets and departures. Its cuts should be checked against a
  walk file of the same graph, window by window.
- Migration: bandage-core first (one columnar route for every GFA, retiring
  `parseGFA` and `convertGFAToGraph`, where a load spends most of its time),
  then pantubemap's `GfaGraph` (whose 400 MiB cap must rise to gain anything).
