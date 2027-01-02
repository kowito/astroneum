/**
 * Numbers as text. `str.tostring` and `str.format` do not round alike: the first
 * rounds the digits one sees (2.675 is 2.68), the second the exact value behind
 * them, with ties to the even digit (2.675 is really 2.67499..., so 2.67).
 */

/** Digits before and after the point of a number that is not negative. */
type Digits = [whole: string, fraction: string]

const UNITS: Array<[size: number, unit: string]> = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]

/** The shortest digits that read back as the same number, and the place of the point. */
function shortest (v: number): [digits: string, point: number] {
  const [mantissa, exponent] = v.toExponential().split('e')
  return [mantissa.replace('.', ''), Number(exponent) + 1]
}

function plain (v: number): Digits {
  const [digits, point] = v === 0 ? ['', 0] : shortest(v)
  return [
    point > 0 ? digits.slice(0, point).padEnd(point, '0') : '0',
    point > 0 ? digits.slice(point) : '0'.repeat(-point) + digits
  ]
}

/** Is the number behind the digits larger (1) or smaller (-1) than they say? */
function hidden (v: number): number {
  const [seen, place] = v.toExponential().split('e')
  const [exact, exactPlace] = v.toExponential(100).split('e')
  // 1e23 is really 9.99...e22.
  if (place !== exactPlace) return -1
  const digits = seen.replace('.', '').padEnd(101, '0')
  const all = exact.replace('.', '')
  return all === digits ? 0 : all > digits ? 1 : -1
}

/** Is a lone 5 after the digits rounded up? */
function tieUp (v: number, kept: string): boolean {
  // A 5 right below the last place of a small number is not seen as a tie, but as less.
  if (v < 1e-3 && !/[1-9]/.test(kept)) return false
  const more = hidden(v)
  return more === 0 ? /[13579]$/.test(kept) : more > 0
}

/** Round to a number of decimals; `exact` is the way of `str.format`. */
function round (v: number, decimals: number, exact: boolean): Digits {
  const [whole, fraction] = plain(v)
  if (fraction.length <= decimals) return [whole, fraction.padEnd(decimals, '0')]
  const kept = fraction.slice(0, decimals)
  const rest = fraction.slice(decimals)
  const up = exact && rest === '5' ? tieUp(v, whole + kept) : rest >= '5'
  if (!up) return [whole, kept]
  const all = String(BigInt(whole + kept) + 1n).padStart(whole.length + decimals, '0')
  return [all.slice(0, all.length - decimals), all.slice(all.length - decimals)]
}

// ---------------------------------------------------------------------------
// Masks
// ---------------------------------------------------------------------------

/** One side of a mask such as '$#,##0.00;($#,##0.00)'. */
interface Mask {
  prefix: string
  suffix: string
  /** Digits that are always there, before and after the point. */
  whole: number
  least: number
  /** Decimals at most. */
  most: number
  /** Digits between the commas; 0 for none. */
  group: number
}

function parseSide (side: string): Mask {
  // Text in quotes is not part of the mask, and two quotes are one.
  const chars: Array<[char: string, mask: boolean]> = []
  let quoted = false
  for (let i = 0; i < side.length; i++) {
    if (side[i] !== "'") chars.push([side[i], !quoted && '#0.,'.includes(side[i])])
    else if (side[i + 1] === "'") { chars.push(["'", false]); i++ } else quoted = !quoted
  }
  const textOf = (part: typeof chars): string => part.map(c => c[0]).join('')
  const from = chars.findIndex(c => c[1])
  if (from < 0) return { prefix: textOf(chars), suffix: '', whole: 0, least: 0, most: 0, group: 0 }
  let to = chars.length
  while (!chars[to - 1][1]) to--
  const [whole, fraction = ''] = textOf(chars.slice(from, to)).split('.')
  const zeros = (s: string): number => s.split('0').length - 1
  const comma = whole.lastIndexOf(',')
  return {
    prefix: textOf(chars.slice(0, from)),
    suffix: textOf(chars.slice(to)),
    whole: zeros(whole),
    least: zeros(fraction),
    most: Math.min(fraction.length, 100),
    group: comma < 0 ? 0 : whole.length - comma - 1
  }
}

const masks = new Map<string, [positive: Mask, negative: Mask]>()

function parseMask (text: string): [positive: Mask, negative: Mask] {
  let mask = masks.get(text)
  if (mask === undefined) {
    const [first, second] = text.split(';')
    const positive = parseSide(first)
    mask = [positive, second === undefined ? { ...positive, prefix: `-${positive.prefix}` } : parseSide(second)]
    if (masks.size > 1000) masks.clear()
    masks.set(text, mask)
  }
  return mask
}

function grouped (digits: string, size: number): string {
  let result = digits
  for (let i = digits.length - size; i > 0; i -= size) result = `${result.slice(0, i)},${result.slice(i)}`
  return result
}

/** Format with a mask like '#.##', '0.000' or '#,###.00'. `exact` is the way of `str.format`. */
export function formatNumber (v: number, text: string, exact = false): string {
  const sides = parseMask(text)
  const negative = v < 0 || (exact && Object.is(v, -0))
  let mask = sides[negative ? 1 : 0]
  if (!Number.isFinite(v)) return Number.isNaN(v) || !exact ? 'NaN' : `${mask.prefix}∞${mask.suffix}`
  let [whole, fraction] = round(Math.abs(v), mask.most, exact)
  while (fraction.length > mask.least && fraction.endsWith('0')) fraction = fraction.slice(0, -1)
  // What was rounded to zero has no sign, except in `str.format`.
  if (negative && !exact && !/[1-9]/.test(whole + fraction)) mask = sides[0]
  whole = whole.padStart(mask.whole, '0')
  if (mask.whole === 0 && mask.least > 0 && whole === '0') whole = ''
  if (mask.group > 0) whole = grouped(whole, mask.group)
  return `${mask.prefix}${whole}${fraction === '' ? '' : `.${fraction}`}${mask.suffix}`
}

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

/** `str.tostring` without a format: up to ten decimals, and an exponent for very large and very small numbers. */
export function plainNumber (v: number): string {
  if (!Number.isFinite(v)) return 'NaN'
  const size = Math.abs(v)
  if (size === 0) return '0'
  const sign = v < 0 ? '-' : ''
  if (size > 1e-21 && size < 1e21) {
    const [whole, fraction] = round(size, 10, true)
    const decimals = fraction.replace(/0+$/, '')
    const text = decimals === '' ? whole : `${whole}.${decimals}`
    return text === '0' ? text : sign + text
  }
  const [digits, point] = shortest(size)
  let kept = BigInt(digits.slice(0, 11).padEnd(11, '0'))
  const rest = digits.slice(11)
  if (rest === '5' ? tieUp(size, digits.slice(0, 11)) : rest >= '5') kept += 1n
  const mantissa = String(kept)
  const decimals = mantissa.slice(1).replace(/0+$/, '')
  return `${sign}${mantissa[0]}${decimals === '' ? '' : `.${decimals}`}E${point - 1 + mantissa.length - 11}`
}

/** A price in whole ticks, with the decimals of a tick. */
export function tickText (v: number, tick: number): string {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : v < 0 ? '-Infinity' : 'Infinity'
  const ticks = Math.abs(v / tick)
  const count = Math.min(2 ** 63, ticks % 1 >= 0.5 ? Math.floor(ticks) + 1 : Math.floor(ticks))
  const decimals = plain(tick)[1].length
  return formatNumber(Math.sign(v) * count * tick, decimals === 0 ? '0' : `0.${'0'.repeat(decimals)}`)
}

export function percentText (v: number): string {
  return `${formatNumber(v, '0.00')}%`
}

export function volumeText (v: number): string {
  if (Math.abs(v) === Infinity) return 'NaNT'
  const size = Math.abs(v)
  const unit = UNITS.find(([from]) => size >= from)
  return unit === undefined ? formatNumber(v, '#') : formatNumber(v / unit[0], '#.###') + unit[1]
}

/** A number of a float array in `str.format`, which always has a decimal. */
export function floatText (v: number): string {
  if (Number.isNaN(v)) return 'NaN'
  const sign = v < 0 || Object.is(v, -0) ? '-' : ''
  const size = Math.abs(v)
  if (size === Infinity) return `${sign}Infinity`
  if (size === 0 || (size >= 1e-3 && size < 1e7)) {
    const [whole, fraction] = plain(size)
    return `${sign}${whole}.${fraction === '' ? '0' : fraction}`
  }
  const [digits, point] = shortest(size)
  return `${sign}${digits[0]}.${digits.slice(1) === '' ? '0' : digits.slice(1)}E${point - 1}`
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface Placeholder { index: string, kind: string, style: string }

const messages = new Map<string, Array<string | Placeholder>>()

/**
 * Split the pattern of `str.format` into text and `{0,number,#.##}` placeholders.
 * A quote starts text in which braces mean nothing, until the next quote or the
 * end; two quotes are one. Null when a placeholder is not closed.
 */
export function parseMessage (pattern: string): Array<string | Placeholder> | null {
  const known = messages.get(pattern)
  if (known !== undefined) return known
  const parts: Array<string | Placeholder> = []
  let text = ''
  let quoted = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === "'") {
      if (pattern[i + 1] === "'") { text += c; i++ } else quoted = !quoted
    } else if (c !== '{' || quoted) text += c
    else {
      const fields = ['']
      let depth = 0
      let inner = false
      for (i++; ; i++) {
        const d = pattern[i]
        if (d === undefined) return null
        if (d === "'") inner = !inner
        else if (!inner) {
          if (d === '}' && depth-- === 0) break
          if (d === '{') depth++
          if (d === ',' && fields.length < 3) { fields.push(''); continue }
          if (d === ' ' && fields.length === 2 && fields[1] === '') continue
        }
        fields[fields.length - 1] += d
      }
      if (text !== '') parts.push(text)
      text = ''
      parts.push({ index: fields[0], kind: fields[1] ?? '', style: fields[2] ?? '' })
    }
  }
  if (text !== '') parts.push(text)
  if (messages.size > 1000) messages.clear()
  messages.set(pattern, parts)
  return parts
}

/** A number in a placeholder, in one of the named styles or with a mask. */
export function styledNumber (v: number, style: string): string {
  switch (style.trim().toLowerCase()) {
    case '': return formatNumber(v, '#,##0.###', true)
    case 'integer': return formatNumber(v, '#,##0', true)
    case 'percent': return Number.isNaN(v) ? 'NaN' : formatNumber(v * 100, '#,##0%', true)
    case 'currency': return formatNumber(v, '$#,##0.00', true)
  }
  return formatNumber(v, style, true)
}
