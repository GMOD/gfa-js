import { closeSync, openSync, readSync, statSync } from 'node:fs'

import { GfaParser } from '../src/index.ts'

const [file, ...flags] = process.argv.slice(2)
if (!file) {
  throw new Error(
    'usage: pnpm bench:parse <file.gfa> [sequences] [nolinks] [nopaths] [tags=SN,SO]',
  )
}
const tagFlag = flags.find(flag => flag.startsWith('tags='))
const parser = new GfaParser({
  sequences: flags.includes('sequences'),
  links: !flags.includes('nolinks'),
  paths: !flags.includes('nopaths'),
  segmentTags: tagFlag ? tagFlag.slice(5).split(',') : [],
})

const chunkSize = 1 << 22
const started = performance.now()
const fd = openSync(file, 'r')
let read = chunkSize
while (read > 0) {
  const chunk = new Uint8Array(chunkSize)
  read = readSync(fd, chunk)
  parser.push(chunk.subarray(0, read))
}
closeSync(fd)
const gfa = parser.finish()
const ms = performance.now() - started

const steps = gfa.paths.steps.reduce((sum, path) => sum + path.length, 0)
const bytes = statSync(file).size
const memory = process.memoryUsage()
process.stdout.write(
  JSON.stringify({
    file,
    flags,
    ms: Math.round(ms),
    mbPerSecond: Math.round(bytes / 1048576 / (ms / 1000)),
    segments: gfa.segments.count,
    links: gfa.links.count,
    paths: gfa.paths.count,
    steps,
    nsPerStep: steps > 0 ? +((ms * 1e6) / steps).toFixed(1) : undefined,
    problems: gfa.problemCounts,
    rssMB: Math.round(memory.rss / 1048576),
    arrayBuffersMB: Math.round(memory.arrayBuffers / 1048576),
  }) + '\n',
)
