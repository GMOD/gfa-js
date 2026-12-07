export type PathRefusal = 'end' | 'empty' | 'overflow'

export type PathRange =
  { path: string; start: number; end: number } | { refused: PathRefusal }

interface Suffix {
  at: number
  start: bigint
  end: bigint | undefined
}

const U64_LIMIT = 2n ** 64n

const number = (digits: string) =>
  /^\d{1,19}$/.test(digits) ? BigInt(digits) : undefined

function suffix(name: string, open: string): Suffix | undefined {
  const at = name.lastIndexOf(open)
  const rest = name.slice(at + 1)
  const dash = rest.indexOf('-')
  const start =
    at < 0 ? undefined : number(dash < 0 ? rest : rest.slice(0, dash))
  const end = dash < 0 ? undefined : number(rest.slice(dash + 1))
  return start === undefined || (dash >= 0 && end === undefined)
    ? undefined
    : { at, start, end }
}

function hashCount(name: string) {
  let count = 0
  for (const char of name) {
    count += char === '#' ? 1 : 0
  }
  return count
}

export function pathRange(name: string, bp: number): PathRange {
  const length = BigInt(bp)
  const spans = (range: Suffix) =>
    range.end !== undefined && range.end - range.start === length
  const colonSuffix = suffix(name, ':')
  const colon =
    colonSuffix && bp > 0 && spans(colonSuffix) ? colonSuffix : undefined
  const uncut = colon ? name.slice(0, colon.at) : name
  const bracket = uncut.endsWith(']')
    ? suffix(uncut.slice(0, -1), '[')
    : undefined
  const whole = bracket ? uncut.slice(0, bracket.at) : uncut
  const fourthSuffix = hashCount(whole) === 3 ? suffix(whole, '#') : undefined
  const fourth =
    fourthSuffix && fourthSuffix.end === undefined ? fourthSuffix : undefined
  const path = fourth ? whole.slice(0, fourth.at) : whole
  const start =
    (colon?.start ?? 0n) + (bracket?.start ?? 0n) + (fourth?.start ?? 0n)
  const statedEnd =
    bracket !== undefined &&
    colon === undefined &&
    bracket.end !== undefined &&
    !spans(bracket)
  return statedEnd
    ? { refused: 'end' }
    : name === '' || path === ''
      ? { refused: 'empty' }
      : start >= U64_LIMIT
        ? { refused: 'overflow' }
        : { path, start: Number(start), end: Number(start) + bp }
}

export function pathSample(path: string) {
  const hash = path.indexOf('#')
  return hash < 0 ? path : path.slice(0, hash)
}

export function pathHaplotype(path: string) {
  const first = path.indexOf('#')
  const second = first < 0 ? -1 : path.indexOf('#', first + 1)
  return second < 0 ? pathSample(path) : path.slice(0, second)
}
