## [1.2.1](https://github.com/GMOD/gfa-js/compare/v1.2.0...v1.2.1) (2026-12-26)

### Other Changes

- ReadGfa cancels a ReadableStream when parsing throws, as for-await does an iterable, so a file strict mode refuses is not downloaded further ([b26a2c0](https://github.com/GMOD/gfa-js/commit/b26a2c0ebad9935411960209cff657ec64fdd05f))

## [1.2.0](https://github.com/GMOD/gfa-js/compare/v1.1.0...v1.2.0) (2026-12-22)

### Features

- Links.overlaps holds the bp of the from segment each L line's CIGAR or E line's positions cover, 0 for *, so a reader can tell where a path's segments share sequence and its summed length counts it twice ([0b08c75](https://github.com/GMOD/gfa-js/commit/0b08c7538df4e4496f404b9c689f483453620b16))

## [1.1.0](https://github.com/GMOD/gfa-js/compare/v1.0.0...v1.1.0) (2026-12-07)

### Other Changes

- Segments.declarations lists segment indexes in the order their S lines come, so a reader that numbers declared segments by their S lines, as bandage-core does, can, where segment indexes follow the order the file first names each segment ([765011e](https://github.com/GMOD/gfa-js/commit/765011eb5b2a30472f3f4b6ef2937887d3241cbd))

## [1.0.0](https://github.com/GMOD/gfa-js/tree/v1.0.0) (2026-12-07)

### Other Changes

- A streaming GFA parser that reads bytes into typed-array columns: segments, links, and P and W paths as segment indexes with orientations, with the tags a caller names kept as columns. Numeric segment ids index lazily allocated pages and other names an FNV hash over their bytes, so no string is made while parsing, and path steps land in shared blocks rather than doubled arrays. On a 478 MB chr22 Minigraph-Cactus slice it parses in 2.05 s at 441 MB peak, where bandage-core's parseGFA takes 6.1 s and 5.1 GB, and it reads the whole 5.9 GB graph (630M steps) in 22.7 s at 3.2 GB, which no string-based parser can open. docs/design.md has the decisions and measurements; the README points larger graphs at gfa-to-tabix and @gmod/gfa-tabix ([d10f474](https://github.com/GMOD/gfa-js/commit/d10f47496802b604c78b381d3860d47ba3686279))
- A path that starts a new step block keeps its steps: the block's used count was left at 0, so the next path was written over it, which garbled 6 of kiv2_all.gfa's 465 paths and 4 of the chr22 slice's 70; both now match a plain line-by-line parse, and a test of many long random walks checks every step. Lengths are a Float64Array, so LN past 2^31 stays exact; L and E lines without a lone + or - orientation are refused as truncated instead of naming a segment +; integer tags are read from bytes, negative ones too; segmentIndex looks a name up in the parser's own table instead of building a string for every segment; and the page table is sized up front so a first id near 2^31 keeps it fast. The design note now says bandage-core's GraphTables still converts, that columns view larger buffers, that onPath's arrays are reused, and that the package stays parse-only like @gmod/bed, with a whole-GFA range reader planned for @gmod/gfa-tabix ([b484be3](https://github.com/GMOD/gfa-js/commit/b484be3f985506b8692320132262ab7ebc7e580f))
- PathRange reads where a P line sits on its path as gfa-to-tabix's read_path_name does: odgi's :start-end where its steps span it, vg's [start] or [start-end] beneath it, and a fourth # field beneath that, the starts adding up, refusing a [start-end] its steps don't end at, a name that is only a start, and starts past 2^64. Its test reads every row of gfa-to-tabix's p-names.tsv, copied from gfa-to-tabix 2672d9d, and pathHaplotype and pathSample list a path as that table does; pathLength adds up a path's segment lengths for it, segments declared after the path included ([0e4fd48](https://github.com/GMOD/gfa-js/commit/0e4fd48f8c80a590cf8644a14499978e3bb5d76d))

