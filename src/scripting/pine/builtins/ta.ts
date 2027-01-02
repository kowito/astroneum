import { Hist, type Runtime } from '../runtime'
import { EPSILON, NA, PineArray, PineError, isNa, type Value } from '../values'
import { def, length, type Builtin, type Builtins } from './define'

// These functions follow TradingView to the last digit, which takes its way of
// calculating and not only its formulas: the order of the operations, where it
// allows for rounding errors, and what it does with na. Most windows skip na
// values: they hold the last `length` values that are not na, and a bar without
// a value repeats the result of the bar before.

/** Called again on the same bar, as in a loop, such a function starts from where it was when the bar began. */
const defBar = (params: string | string[], fn: Builtin['fn'], init?: (steady: boolean) => Value): Builtin => ({ ...def(params, fn, init), rewinds: true })

/** A length that is na gives na in these functions, and is a mistake in the others. */
const optionalLength = (v: number): number => isNa(v) ? NA : length(v)

const finite = (v: number): boolean => v - v === 0

// --- sums and averages -----------------------------------------------------

/** A running sum that keeps track of its rounding errors (Neumaier). */
interface Sum { w: Hist, s: number, c: number, len: number }
const newSum = (): Sum => ({ w: new Hist(), s: 0, c: 0, len: 0 })

function add (m: Sum, v: number): void {
  const t = m.s + v
  m.c += Math.abs(m.s) >= Math.abs(v) ? (m.s - t) + v : (v - t) + m.s
  m.s = t
}

/** Sum of the last `len` values that are not na. */
function sum (m: Sum, v: number, len: number): number {
  const { w } = m
  const enters = finite(v)
  const shift = enters ? 1 : 0
  if (enters) w.push(v)
  const count = w.a.length
  const before = m.len
  const now = Math.min(count, len)
  if (enters || before !== now) {
    const at = (offset: number): number => w.a[count - 1 - offset]
    if (before + shift > now) {
      // The oldest values leave one by one.
      for (let k = before - 1 + shift; k > now; k--) add(m, -at(k))
    } else {
      // A longer window takes older values back in, down to the one that leaves next.
      const end = enters && now < count ? now + 1 : now
      for (let k = before + shift; k < end; k++) add(m, at(k))
    }
    if (now < count && (enters || before > now)) add(m, -at(now))
    if (enters) add(m, v)
    m.len = now
  }
  return now >= len ? m.s + m.c : NA
}

const mean = (m: Sum, v: number, len: number): number => sum(m, v, len) / len

interface Spread { v: Sum, sq: Sum }
const newSpread = (): Spread => ({ v: newSum(), sq: newSum() })

function variance (s: Spread, v: number, len: number, biased = true): number {
  const p = sum(s.v, v, len)
  const q = sum(s.sq, v * v, len)
  if (isNa(p) || isNa(q) || (!biased && len === 1)) return NA
  const m = p / len
  return Math.max(0, biased ? q / len - m * m : q / (len - 1) - p * m / (len - 1))
}

/** Exponential average, starting from the simple average of the first `len` values. Bars without a value are na. */
interface Average { last: number, seed: Sum }
const average = (): Average => ({ last: NA, seed: newSum() })

function smooth (s: Average, v: number, len: number, step: (last: number) => number): number {
  if (isNa(v)) return NA
  s.last = isNa(s.last) ? mean(s.seed, v, len) : step(s.last)
  return s.last
}

const ema = (s: Average, v: number, len: number): number => smooth(s, v, len, last => last + 2 / (len + 1) * (v - last))
const rma = (s: Average, v: number, len: number): number => smooth(s, v, len, last => (last * (len - 1) + v) / len)

/** Weighted average. In this one a bar without a value counts as one that repeats the value before. */
interface Weighted { h: Hist, n: number }
const newWeighted = (): Weighted => ({ h: new Hist(), n: 0 })

function wma (s: Weighted, v: number, len: number): number {
  const { h } = s
  h.push(isNa(v) ? h.back(1) : v)
  if (isNa(v) || ++s.n < len) return NA
  let total = 0
  let norm = 0
  for (let i = 1; i <= len; i++) {
    const term = h.back(len + 1 - i) * i
    const next = total + term
    // What is left when two numbers cancel out is a rounding error.
    total = Math.abs(next) <= EPSILON * Math.max(1, Math.abs(total) + Math.abs(term)) ? 0 : next
    norm += i
  }
  return total / norm
}

// --- bars ------------------------------------------------------------------

function trueRange (rt: Runtime, i: number, handleNa: boolean): number {
  const { high, low, close } = rt.bars
  if (i === 0) return handleNa ? high[0] - low[0] : NA
  return Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]))
}

/** Did a new day begin with bar `i`? */
function isNewDay (rt: Runtime, i: number): boolean {
  return i === 0 || rt.tradingDay(i) !== rt.tradingDay(i - 1)
}

/** Change of a value since the bars `len` calls ago. */
function changed (h: Hist, v: number, len = 1): number {
  h.push(v)
  return v - h.back(len + 1)
}

// --- highest and lowest ----------------------------------------------------

/** The values a call was given, with the bars it got them on, and where the extreme of its window is. */
interface Extreme { v: Hist, bars: Hist, at: number, len: number }
const newExtreme = (): Extreme => ({ v: new Hist(), bars: new Hist(), at: -1, len: 0 })

/** Find the extreme of the last `len` values that are not na; the newest one when there are equals. */
function extreme (rt: Runtime, s: Extreme, v: number, len: number, sign: 1 | -1): boolean {
  const { a } = s.v
  const bars = s.bars.a
  if (!isNa(v)) {
    if (bars[bars.length - 1] === rt.bar) {
      a[a.length - 1] = v
      s.at = -1
    } else {
      a.push(v)
      bars.push(rt.bar)
      if (s.at >= 0 && (v - a[s.at]) * sign >= 0) s.at = a.length - 1
    }
  }
  const from = Math.max(0, a.length - len)
  if (s.at < from || len > s.len) {
    s.at = a.length - 1
    for (let i = a.length - 2; i >= from; i--) if ((a[i] - a[s.at]) * sign > 0) s.at = i
  }
  s.len = len
  return rt.bar >= len - 1 && s.at >= 0
}

const extremeValue = (rt: Runtime, s: Extreme, v: number, len: number, sign: 1 | -1): number => extreme(rt, s, v, len, sign) ? s.v.a[s.at] : NA

const extremeOf = (sign: 1 | -1, column: 'high' | 'low', bars: boolean): Builtin => def(['source, length', 'length'], (rt, args, s) => {
  const [src, len]: number[] = args.length === 2 ? args : [rt.bars[column][rt.bar], args[0]]
  const found = extreme(rt, s, src, length(len), sign)
  return !found ? NA : bars ? s.bars.a[s.at] - rt.bar : s.v.a[s.at]
}, newExtreme)

const pivot = (sign: 1 | -1, column: 'high' | 'low'): Builtin => def(['source, leftbars, rightbars', 'leftbars, rightbars'], (rt, args, s) => {
  const [src, left, right]: number[] = args.length === 3 ? args : [rt.bars[column][rt.bar], ...args]
  const after = length(right, 'rightbars', 0)
  const found = !isNa(src) && extreme(rt, s, src, length(left, 'leftbars', 0) + after + 1, sign)
  return found && s.bars.a[s.at] === rt.bar - after ? s.v.a[s.at] : NA
}, newExtreme)

interface Range { hi: Extreme, lo: Extreme }
const newRange = (): Range => ({ hi: newExtreme(), lo: newExtreme() })

// --- ranks -----------------------------------------------------------------

export function sorted (values: number[]): number[] {
  return values.filter(v => !isNa(v)).sort((a, b) => a - b)
}

export function medianOf (values: number[]): number {
  const s = sorted(values)
  if (s.length === 0) return NA
  const mid = s.length >> 1
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** The most frequent value; the smallest of them when there are several. */
export function modeOf (values: number[]): number {
  let best = NA
  let bestCount = 0
  let count = 0
  const s = sorted(values)
  s.forEach((v, i) => {
    count = i > 0 && s[i - 1] === v ? count + 1 : 1
    if (count > bestCount) { best = v; bestCount = count }
  })
  return best
}

/** Check a percentage. */
function percent (v: number): number {
  if (!(v >= 0 && v <= 100)) throw new PineError(`'percentage' must be from 0 to 100, but it is ${v}`)
  return v
}

export function nearestRank (ranks: number[], percentage: number): number {
  const n = ranks.length
  return n === 0 ? NA : ranks[Math.min(n, Math.max(1, Math.ceil(percent(isNa(percentage) ? 0 : percentage) * n / 100))) - 1]
}

export function interpolatedRank (ranks: number[], percentage: number): number {
  const n = ranks.length
  if (n === 0 || isNa(percentage)) return NA
  let at = n * percent(percentage) / 100 + 0.5
  if (Math.abs(at - Math.round(at)) < 1e-9) at = Math.round(at)
  if (at <= 1) return ranks[0]
  if (at >= n) return ranks[n - 1]
  const lo = Math.floor(at)
  const part = at - lo
  // Between two values there is nothing to find once there is an na among them.
  return part === 0 ? ranks[lo - 1] : isNa(ranks[n - 1]) ? NA : ranks[lo - 1] * (1 - part) + ranks[lo] * part
}

/** A window of values in the order they came in, and the same values by size. */
interface Ranked { h: Hist, bar: number, window: number[], ranks: number[] }

/** First position for which `before` does not hold any more. */
function search (ranks: number[], before: (v: number) => boolean): number {
  let lo = 0
  let hi = ranks.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (before(ranks[mid])) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Values closer than EPSILON are equal, and a new one goes in front of its equals.
// An na is passed by every search, so it stays at the end it came in from.
const insert = (ranks: number[], v: number): void => { ranks.splice(search(ranks, x => isNa(v) || isNa(x) || x - v < -EPSILON), 0, v) }

function remove (ranks: number[], v: number): void {
  const same = (x: number): boolean => isNa(v) ? isNa(x) : Math.abs(v - x) <= EPSILON
  let at = isNa(v) ? ranks.findIndex(isNa) : search(ranks, x => isNa(x) || v - x >= -EPSILON) - 1
  if (!same(ranks[at])) {
    for (let i = ranks.length - 1; i >= 0; i--) if (same(ranks[i])) { at = i; break }
  }
  ranks.splice(Math.max(0, at), 1)
}

const percentile = (select: (ranks: number[], percentage: number) => number): Builtin => def('source, length, percentage', (rt, [src, len, percentage], s: Ranked) => {
  const n = optionalLength(len)
  if (s.bar === rt.bar) s.h.a.pop()
  s.h.push(src)
  s.bar = rt.bar
  if (isNa(n)) return NA
  const { window, ranks } = s
  window.push(src)
  insert(ranks, src)
  // A window that is too short is filled up with the values of the bars before.
  for (let i = window.length + 1; window.length < n; i++) {
    const old: number = s.h.back(i)
    window.unshift(old)
    if (isNa(old)) ranks.unshift(old)
    else insert(ranks, old)
  }
  while (window.length > n) remove(ranks, window.shift()!)
  return rt.bar < n - 1 ? NA : select(ranks, percentage)
}, () => ({ h: new Hist(), bar: -1, window: [], ranks: [] }))

/** Median or mode of the last `length` values that are not na. */
const typical = (f: (values: number[]) => number): Builtin => defBar('source, length', (_, [src, len], s) => {
  const n = optionalLength(len)
  if (!isNa(src)) {
    s.h.push(src)
    s.len = n
  }
  const size: number = s.len
  const { a } = s.h
  return isNa(n) || a.length < n || a.length < size ? NA : f(a.slice(a.length - size))
}, () => ({ h: new Hist(), len: NA }))

// --- crosses and trends ----------------------------------------------------

const cross = (over: boolean): Builtin => defBar('source1, source2', (_, [a, b], s) => {
  if (isNa(a) || isNa(b)) return NA
  const d = over ? a - b : b - a
  const now = s.ready === true && d > 0
  s.ready = d <= 0
  return now
}, () => ({ ready: false }))

/** Is the source above (or below) the value before it for the last `length` values? */
const trending = (sign: 1 | -1): Builtin => defBar('source, length', (_, [src, len], s) => {
  const n = length(len)
  if (!isNa(s.last)) s.n = (src - s.last) * sign > EPSILON ? s.n + 1 : 0
  s.last = src
  return s.n >= n
}, () => ({ last: NA, n: 0 }))

// --- linear regression -----------------------------------------------------

function regression (ys: number[], offset: number): number {
  const n = ys.length
  let x = 0, sx = 0, sxx = 0, sy = 0, sxy = 0
  for (const y of ys) {
    x++
    sx += x
    sxx += x * x
    sy += y
    sxy += y * x
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx)
  return sy / n - slope * sx / n + slope + slope * (n - 1 - offset)
}

// --- volume ----------------------------------------------------------------

/** Volume index that only moves on bars whose volume rose (or fell). */
const volumeIndex = (sign: 1 | -1) => (rt: Runtime, s: { v: number }, i: number): number => {
  const { close, volume } = rt.bars
  const prev = close[i - 1]
  if (i > 0 && (volume[i] - volume[i - 1]) * sign > 0 && prev !== 0) s.v += (close[i] - prev) / prev * s.v
  return s.v
}

/** Running total over the bars; a bar without a value is na and adds nothing. */
const total = (name: string, value: (rt: Runtime, i: number) => number) => (rt: Runtime, i: number): number => rt.shared(name, i, () => ({ sum: 0 }), (_, s, k) => {
  const v = value(rt, k)
  if (!finite(v)) return NA
  return s.sum += v
})

interface Vwap { pv: number, v: number, pv2: number, started: boolean }
const newVwap = (): Vwap => ({ pv: 0, v: 0, pv2: 0, started: false })

function vwap (s: Vwap, src: number, volume: number, reset: boolean): number {
  if (isNa(src)) return NA
  if (reset) Object.assign(s, { pv: 0, v: 0, pv2: 0, started: true })
  if (!s.started) return NA
  s.pv += src * volume
  s.v += volume
  s.pv2 += src * src * volume
  return s.pv / s.v
}

const distribution = ({ bars: b }: Runtime, i: number): number => {
  const v = ((b.close[i] - b.low[i]) - (b.high[i] - b.close[i])) / (b.high[i] - b.low[i]) * b.volume[i]
  return finite(v) ? v : 0
}
const typicalPrice = ({ bars: b }: Runtime, i: number): number => (b.high[i] + b.low[i] + b.close[i]) / 3

/** Variables of the `ta` namespace, as functions of the bar index. */
export const taSeries: Record<string, (rt: Runtime, i: number) => number> = {
  'ta.tr': (rt, i) => i < 0 ? NA : trueRange(rt, i, false),
  'ta.obv': total('ta.obv', ({ bars: b }, i) => i === 0 ? NA : b.volume[i] * Math.sign(b.close[i] - b.close[i - 1])),
  'ta.pvi': (rt, i) => rt.shared('pvi', i, () => ({ v: 1 }), volumeIndex(1)),
  'ta.nvi': (rt, i) => rt.shared('nvi', i, () => ({ v: 1 }), volumeIndex(-1)),
  'ta.accdist': total('ta.accdist', distribution),
  'ta.pvt': total('ta.pvt', ({ bars: b }, i) => i === 0 ? NA : (b.close[i] - b.close[i - 1]) / b.close[i - 1] * b.volume[i]),
  'ta.wad': total('ta.wad', ({ bars: b }, i) => {
    const prev = b.close[i - 1]
    return b.close[i] > prev ? b.close[i] - Math.min(b.low[i], prev) : b.close[i] < prev ? b.close[i] - Math.max(b.high[i], prev) : 0
  }),
  'ta.wvad': ({ bars: b }, i) => i < 0 ? NA : (b.close[i] - b.open[i]) / (b.high[i] - b.low[i]) * b.volume[i],
  'ta.iii': ({ bars: b }, i) => i < 0 ? NA : (2 * b.close[i] - b.high[i] - b.low[i]) / ((b.high[i] - b.low[i]) * b.volume[i]),
  'ta.vwap': (rt, i) => rt.shared('vwap', i, newVwap, (_, s, k) => vwap(s, typicalPrice(rt, k), rt.bars.volume[k], isNewDay(rt, k)))
}

/** The two of them that a function of the script calculates for itself, from the bars it is called on. */
export const ownSeries: Record<string, Builtin> = {
  'ta.accdist': defBar('', (rt, _, s) => s.sum += distribution(rt, rt.bar), () => ({ sum: 0 })),
  'ta.vwap': defBar('', (rt, _, s) => vwap(s, typicalPrice(rt, rt.bar), rt.bars.volume[rt.bar], isNewDay(rt, rt.bar)), newVwap)
}

// --- functions -------------------------------------------------------------

const change = defBar('source, length?', (_, [src, len = 1], s) => {
  const n = length(len)
  s.h.push(src)
  const old = s.h.back(n + 1)
  if (typeof src !== 'boolean') return src - old
  return isNa(old) ? NA : src !== old
}, () => ({ h: new Hist() }))

const bollinger = (s: { mid: Sum, dev: Spread }, src: number, len: number, mult: number): number[] => {
  const n = length(len)
  const dev = mult * Math.sqrt(variance(s.dev, src, n))
  const mid = mean(s.mid, src, n)
  return [mid, mid + dev, mid - dev]
}
const newBollinger = (): { mid: Sum, dev: Spread } => ({ mid: newSum(), dev: newSpread() })

function deviation (s: { h: Hist, mid: Sum }, src: number, len: number): { mid: number, dev: number } {
  s.h.push(src)
  const mid = mean(s.mid, src, len)
  let all = 0
  for (let i = 1; i <= len; i++) all += Math.abs(s.h.back(i) - mid)
  return { mid, dev: all / len }
}
const newDeviation = (): { h: Hist, mid: Sum } => ({ h: new Hist(), mid: newSum() })

function keltner (rt: Runtime, s: { mid: Average, range: Average }, src: number, len: number, mult: number, useTr: Value): number[] {
  const n = length(len)
  const mid = ema(s.mid, src, n)
  const range = ema(s.range, useTr === false ? rt.bars.high[rt.bar] - rt.bars.low[rt.bar] : trueRange(rt, rt.bar, false), n) * mult
  return [mid, mid + range, mid - range]
}
const newKeltner = (): { mid: Average, range: Average } => ({ mid: average(), range: average() })

export const ta: Builtins = {
  'ta.sma': defBar('source, length', (_, [src, len], s) => mean(s, src, length(len)), newSum),
  'ta.ema': defBar('source, length', (_, [src, len], s) => ema(s, src, length(len)), average),
  'ta.rma': defBar('source, length', (_, [src, len], s) => rma(s, src, length(len)), average),
  'ta.wma': defBar('source, length', (_, [src, len], s) => wma(s, src, length(len)), newWeighted),
  'ta.swma': defBar('source', (_, [src], s) => {
    s.h.push(src)
    return (src + 2 * s.h.back(2) + 2 * s.h.back(3) + s.h.back(4)) / 6
  }, () => ({ h: new Hist() })),
  'ta.hma': defBar('source, length', (_, [src, len], s) => {
    if (isNa(src)) return NA
    const n = length(len)
    const half = wma(s.a, src, Math.max(1, n >> 1))
    const whole = wma(s.b, src, n)
    return isNa(half) || isNa(whole) ? NA : wma(s.c, 2 * half - whole, Math.floor(Math.sqrt(n)))
  }, () => ({ a: newWeighted(), b: newWeighted(), c: newWeighted() })),
  'ta.alma': defBar('series, length, offset?, sigma?, floor?', (_, [src, len, offset = 0.85, sigma = 6, floor], s) => {
    const n = length(len)
    s.h.push(src)
    if (isNa(src)) return NA
    if (s.weights === null) {
      const at = offset * (n - 1)
      const m = floor === true ? Math.floor(at) : at
      const width = n / sigma
      const raw = Array.from({ length: n }, (__, i) => Math.exp(-1 * ((i - m) * (i - m)) / (2 * (width * width))))
      const norm = raw.reduce((a, b) => a + b, 0)
      s.weights = raw.map(w => w / norm)
    }
    const weights: number[] = s.weights
    return weights.reduce((all, w, i) => all + s.h.back(weights.length - i) * w, 0)
  }, () => ({ h: new Hist(), weights: null })),
  'ta.vwma': defBar('source, length', (rt, [src, len], s) => {
    const n = length(len)
    const volume = rt.bars.volume[rt.bar]
    return mean(s.pv, src * volume, n) / mean(s.v, volume, n)
  }, () => ({ pv: newSum(), v: newSum() })),
  'ta.vwap': defBar('source, anchor?, stdev_mult?', (rt, [src, anchor, mult], s: Vwap) => {
    const mid = vwap(s, src, rt.bars.volume[rt.bar], anchor === undefined ? isNewDay(rt, rt.bar) : anchor === true)
    if (mult === undefined) return mid
    const dev = mult * Math.sqrt(Math.max(0, s.pv2 / s.v - mid * mid))
    return [mid, mid + dev, mid - dev]
  }, newVwap),
  'ta.linreg': defBar('source, length, offset', (rt, [src, len, offset], s) => {
    const n = length(len)
    const { bar } = rt
    const shift = Math.trunc(offset)
    if (s.ring === null) {
      // One value per bar; a bar without a call repeats the one before.
      const h: Hist = s.h
      if (h.a.length === 0) s.from = bar
      while (h.a.length < bar - s.from) h.push(h.back(1))
      h.push(src)
      return bar - n + 1 < s.from ? NA : regression(h.a.slice(h.a.length - n), shift)
    }
    // With a length that never changes there is one place for each bar of the window
    // and one more. Without a call nothing is written, so what was there is used again.
    if (s.ring.length <= n) s.ring = Array.from({ length: n + 1 }, (_, i) => s.ring[i] ?? 0)
    const ring: number[] = s.ring
    ring[bar % ring.length] = src
    if (bar < n - 1) return NA
    return regression(Array.from({ length: n }, (_, i) => ring[(bar - n + 1 + i) % ring.length]), shift)
  }, steady => ({ h: new Hist(), from: 0, ring: steady ? [] : null })),
  'ta.median': typical(medianOf),
  'ta.mode': typical(modeOf),
  'ta.range': def('source, length', (rt, [src, len], s: Range) => {
    const n = length(len)
    return isNa(src) ? NA : extremeValue(rt, s.hi, src, n, 1) - extremeValue(rt, s.lo, src, n, -1)
  }, newRange),
  'ta.dev': defBar('source, length', (_, [src, len], s) => deviation(s, src, length(len)).dev, newDeviation),
  'ta.cci': defBar('source, length', (_, [src, len], s) => {
    const { mid, dev } = deviation(s, src, length(len))
    return (src - mid) / (0.015 * dev)
  }, newDeviation),
  'ta.cog': defBar('source, length', (_, [src, len], s) => {
    const n = length(len)
    const all = sum(s.sum, src, n)
    const { w } = s.sum as Sum
    if (isNa(all) || isNa(src)) return w.a.length < n ? NA : s.last
    let num = 0
    for (let i = 1; i <= n; i++) num += w.back(i) * i
    return s.last = -num / all
  }, () => ({ sum: newSum(), last: NA })),
  'ta.stdev': defBar('source, length, biased?', (_, [src, len, biased], s) => Math.sqrt(variance(s, src, length(len), biased)), newSpread),
  'ta.variance': defBar('source, length, biased?', (_, [src, len, biased], s) => variance(s, src, length(len), biased), newSpread),

  'ta.rsi': defBar('source, length', (_, [src, len], s) => {
    const n = length(len)
    if (isNa(src)) return NA
    const prev = s.prev
    s.prev = src
    if (isNa(prev)) return NA
    const up = rma(s.up, Math.max(src - prev, 0), n)
    const down = rma(s.down, Math.max(prev - src, 0), n)
    return down <= EPSILON ? 100 : up <= EPSILON ? 0 : 100 - 100 / (1 + up / down)
  }, () => ({ prev: NA, up: average(), down: average() })),
  'ta.macd': defBar('source, fastlen, slowlen, siglen', (_, [src, fast, slow, signal], s) => {
    const line = ema(s.fast, src, length(fast, 'fastlen')) - ema(s.slow, src, length(slow, 'slowlen'))
    const sig = ema(s.signal, line, length(signal, 'siglen'))
    return [line, sig, line - sig]
  }, () => ({ fast: average(), slow: average(), signal: average() })),
  'ta.tsi': defBar('source, short_length, long_length', (_, [src, short, long], s) => {
    const a = length(short, 'short_length')
    const b = length(long, 'long_length')
    if (isNa(src)) return NA
    const d = changed(s.h, src)
    return ema(s.a2, ema(s.a1, d, b), a) / ema(s.b2, ema(s.b1, Math.abs(d), b), a)
  }, () => ({ h: new Hist(), a1: average(), a2: average(), b1: average(), b2: average() })),
  'ta.cmo': defBar('series, length', (_, [src, len], s) => {
    const n = length(len)
    const d = changed(s.h, src)
    if (isNa(d)) return NA
    const rises = d >= -EPSILON
    const a = sum(s.up, rises ? d : 0, n)
    const b = sum(s.down, rises ? 0 : -d, n)
    return 100 * (a - b) / (a + b)
  }, () => ({ h: new Hist(), up: newSum(), down: newSum() })),
  'ta.mfi': defBar('series, length', (rt, [src, len], s) => {
    const n = length(len)
    if (isNa(src)) return NA
    const d = changed(s.h, src)
    const volume = rt.bars.volume[rt.bar]
    const up = sum(s.up, volume * (d <= EPSILON ? 0 : src), n)
    const down = sum(s.down, volume * (d >= -EPSILON ? 0 : src), n)
    return Math.abs(down) <= EPSILON ? 100 : 100 - 100 / (1 + (Math.abs(up) <= EPSILON ? 0 : up) / down)
  }, () => ({ h: new Hist(), up: newSum(), down: newSum() })),
  'ta.stoch': def('source, high, low, length', (rt, [src, high, low, len], s: Range) => {
    const n = length(len)
    if (isNa(src) || isNa(high) || isNa(low)) return NA
    const top = extremeValue(rt, s.hi, high, n, 1)
    const bottom = extremeValue(rt, s.lo, low, n, -1)
    return 100 * (src - bottom) / (top - bottom)
  }, newRange),
  'ta.wpr': def('length', (rt, [len], s: Range) => {
    const n = length(len)
    const top = extremeValue(rt, s.hi, rt.bars.high[rt.bar], n, 1)
    const bottom = extremeValue(rt, s.lo, rt.bars.low[rt.bar], n, -1)
    return 100 * (rt.bars.close[rt.bar] - top) / (top - bottom)
  }, newRange),
  'ta.change': change,
  'ta.mom': { ...change, params: change.params.map(list => list.map(p => ({ ...p, optional: false }))) },
  'ta.roc': defBar('source, length', (_, [src, len], s) => {
    const n = length(len)
    return 100 * changed(s.h, src, n) / s.h.back(n + 1)
  }, () => ({ h: new Hist() })),

  'ta.atr': defBar('length', (rt, [len], s) => rma(s, trueRange(rt, rt.bar, true), length(len)), average),
  'ta.tr': def('handle_na?', (rt, [handleNa]) => trueRange(rt, rt.bar, handleNa === true)),
  'ta.bb': defBar('series, length, mult', (_, [src, len, mult], s) => bollinger(s, src, len, mult), newBollinger),
  'ta.bbw': defBar('series, length, mult', (_, [src, len, mult], s) => {
    const [mid, top, bottom] = bollinger(s, src, len, mult)
    return mid === 0 ? NA : (top - bottom) / mid * 100
  }, newBollinger),
  'ta.kc': defBar('series, length, mult, useTrueRange?', (rt, [src, len, mult, useTr], s) => keltner(rt, s, src, len, mult, useTr), newKeltner),
  'ta.kcw': defBar('series, length, mult, useTrueRange?', (rt, [src, len, mult, useTr], s) => {
    const [mid, top, bottom] = keltner(rt, s, src, len, mult, useTr)
    return mid === 0 ? NA : (top - bottom) / mid
  }, newKeltner),
  'ta.supertrend': defBar('factor, atrPeriod', (rt, [factor, period], s) => {
    const n = length(period, 'atrPeriod')
    const first = s.factor === null
    // The factor of the first call stays.
    if (first) s.factor = factor
    const { high, low, close } = rt.bars
    const i = rt.bar
    const atr = rma(s.atr, trueRange(rt, i, true), n)
    const middle = (high[i] + low[i]) / 2
    const prevLower: number = isNa(s.lower) ? 0 : s.lower
    const prevUpper: number = isNa(s.upper) ? 0 : s.upper
    let lower = middle - s.factor * atr
    let upper = middle + s.factor * atr
    if (!(lower > prevLower || close[i - 1] < prevLower)) lower = prevLower
    if (!(upper < prevUpper || close[i - 1] > prevUpper)) upper = prevUpper
    const direction = first || i < n ? 1 : s.trend === prevUpper ? (close[i] > upper ? -1 : 1) : close[i] < lower ? 1 : -1
    const trend = direction === -1 ? lower : upper
    Object.assign(s, { lower, upper, trend })
    return [trend, direction]
  }, () => ({ factor: null, atr: average(), lower: NA, upper: NA, trend: NA })),
  'ta.sar': defBar('start, inc, max', (rt, [start, inc, max], s) => {
    // It looks back at the bars it was called on, so after a bar without a call it stays na.
    const calls: Hist = s.calls
    const i = rt.bar
    calls.push(i)
    const back = (column: number[], n: number): number => column[calls.back(n + 1)] ?? NA
    const { high, low, close } = rt.bars
    let first = false
    if (i === 1) {
      s.below = close[i] - back(close, 1) > EPSILON
      s.best = s.below ? high[i] : low[i]
      s.sar = back(s.below ? low : high, 1)
      s.k = start
      first = true
    }
    s.sar += s.k * (s.best - s.sar)
    if (s.below ? s.sar - low[i] > EPSILON : high[i] - s.sar > EPSILON) {
      s.sar = s.below ? Math.max(high[i], s.best) : Math.min(low[i], s.best)
      s.below = !s.below
      s.best = s.below ? high[i] : low[i]
      s.k = start
      first = true
    }
    if (!first && (s.below ? high[i] - s.best > EPSILON : s.best - low[i] > EPSILON)) {
      s.best = s.below ? high[i] : low[i]
      s.k = Math.min(s.k + inc, max)
    }
    for (let k = 1; k <= (i > 1 ? 2 : 1); k++) s.sar = s.below ? Math.min(s.sar, back(low, k)) : Math.max(s.sar, back(high, k))
    return s.sar
  }, () => ({ calls: new Hist(), sar: NA, best: NA, k: NA, below: false })),
  'ta.dmi': defBar('diLength, adxSmoothing', (rt, [len, smoothing], s) => {
    const n = length(len, 'diLength')
    const up = changed(s.high, rt.bars.high[rt.bar])
    const down = -changed(s.low, rt.bars.low[rt.bar])
    const tr = rma(s.tr, trueRange(rt, rt.bar, false), n)
    const missing = isNa(up) || isNa(down)
    const plus = rma(s.plus, missing ? NA : up - down > EPSILON && up > EPSILON ? up : 0, n)
    const minus = rma(s.minus, missing ? NA : down - up > EPSILON && down > EPSILON ? down : 0, n)
    if (isNa(tr) || isNa(plus) || isNa(minus) || tr === 0) return [NA, NA, NA]
    const p = 100 * plus / tr
    const m = 100 * minus / tr
    const all = p + m
    return [p, m, rma(s.adx, Math.abs(p - m) / (all === 0 ? 1 : all), length(smoothing, 'adxSmoothing')) * 100]
  }, () => ({ high: new Hist(), low: new Hist(), tr: average(), plus: average(), minus: average(), adx: average() })),

  'ta.highest': extremeOf(1, 'high', false),
  'ta.lowest': extremeOf(-1, 'low', false),
  'ta.highestbars': extremeOf(1, 'high', true),
  'ta.lowestbars': extremeOf(-1, 'low', true),
  'ta.pivothigh': pivot(1, 'high'),
  'ta.pivotlow': pivot(-1, 'low'),
  'ta.rising': trending(1),
  'ta.falling': trending(-1),
  'ta.max': defBar('source', (_, [src], s) => {
    if (!isNa(src) && !(src <= s.v)) s.v = src
    return s.v
  }, () => ({ v: NA })),
  'ta.min': defBar('source', (_, [src], s) => {
    if (!isNa(src) && !(src >= s.v)) s.v = src
    return s.v
  }, () => ({ v: NA })),
  'ta.cum': defBar('source', (_, [src], s) => isNa(src) ? NA : s.sum += src, () => ({ sum: 0 })),

  // Unlike the other two, it remembers on which side it was before the sources were equal.
  'ta.cross': defBar('source1, source2', (_, [a, b], s) => {
    if (isNa(a) || isNa(b)) return NA
    const side = Math.sign(a - b)
    const now = side !== 0 && s.side === -side
    if (side !== 0) s.side = side
    return now
  }, () => ({ side: 0 })),
  'ta.crossover': cross(true),
  'ta.crossunder': cross(false),
  'ta.barssince': defBar('condition', (_, [condition], s) => {
    s.n = isTrue(condition) ? 0 : s.n + 1
    return s.n
  }, () => ({ n: NA })),
  'ta.valuewhen': defBar('condition, source, occurrence', (_, [condition, src, occurrence], s) => {
    if (isTrue(condition)) s.h.push(src)
    return s.h.back(length(occurrence, 'occurrence', 0) + 1)
  }, () => ({ h: new Hist() })),

  'ta.correlation': defBar('source1, source2, length', (_, [x, y, len], s) => {
    const n = length(len)
    const mx = mean(s.x, x, n)
    const my = mean(s.y, y, n)
    const xy = mean(s.xy, x * y, n)
    const xx = mean(s.xx, x * x, n)
    const yy = mean(s.yy, y * y, n)
    const cov = xy - mx * my
    if (isNa(cov) || isNa(xx) || isNa(yy)) return NA
    if (Math.abs(cov) <= EPSILON) return 0
    const product = Math.max(0, xx - mx * mx) * Math.max(0, yy - my * my)
    return product === 0 ? NA : cov / Math.sqrt(product)
  }, () => ({ x: newSum(), y: newSum(), xy: newSum(), xx: newSum(), yy: newSum() })),
  'ta.rci': defBar('source, length', (rt, [src, len], s) => {
    const n = length(len)
    s.h.push(src)
    // Spearman's correlation between the values and the order they came in, newest first. Equal values share their rank.
    const values = Array.from({ length: n }, (_, i): number => s.h.back(i + 1))
    if (rt.bar < n || values.some(isNa)) return NA
    const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b])
    const ranks = new Array<number>(n)
    for (let i = 0; i < n;) {
      let j = i
      while (j < n && values[order[j]] - values[order[i]] < EPSILON) j++
      for (let k = i; k < j; k++) ranks[order[k]] = n - 1 - (i + j - 1) / 2
      i = j
    }
    const middle = (n - 1) / 2
    let cov = 0, square = 0, xx = 0
    ranks.forEach((r, i) => {
      cov += (i - middle) * (r - middle)
      square += r * r
      xx += i * i
    })
    const a = xx / n - middle * middle
    const b = square / n - middle * middle
    return a <= 0 || b <= 0 ? NA : 100 * (cov / n) / (Math.sqrt(a) * Math.sqrt(b))
  }, () => ({ h: new Hist() })),
  'ta.percentrank': defBar('source, length', (rt, [src, len], s) => {
    const n = length(len)
    s.h.push(src)
    if (isNa(src) || rt.bar < n) return NA
    let count = 0
    for (let i = 2; i <= n + 1; i++) if (s.h.back(i) - src <= EPSILON) count++
    return 100 * count / n
  }, () => ({ h: new Hist() })),
  'ta.percentile_nearest_rank': percentile(nearestRank),
  'ta.percentile_linear_interpolation': percentile(interpolatedRank),
  'ta.pivot_point_levels': defBar('type, anchor, developing?', (rt, [type, anchor, developing], s) => {
    const { open, high, low, close } = rt.bars
    const i = rt.bar
    if (anchor === true || s.period === null) {
      if (anchor === true && s.period !== null) s.levels = pivotLevels(type, s.period, open[i])
      s.period = [open[i], high[i], low[i], close[i]]
    } else {
      const [o, h, l] = s.period as number[]
      s.period = [o, Math.max(h, high[i]), Math.min(l, low[i]), close[i]]
    }
    if (developing === true && type === 'Woodie') throw new PineError("ta.pivot_point_levels: 'Woodie' levels cannot be developing")
    return new PineArray(developing === true ? pivotLevels(type, s.period, NA) : (s.levels as number[]).slice())
  }, () => ({ period: null, levels: new Array<number>(11).fill(NA) })),

  'math.sum': defBar('source, length', (_, [src, len], s) => sum(s, src, length(len)), newSum),
  fixnan: defBar('source', (_, [src], s) => {
    if (!isNa(src)) s.v = src
    return s.v
  }, () => ({ v: NA }))
}

/** P, R1, S1, R2, S2, … R5, S5 from the open, high, low and close of a period, and the open of the next one. */
function pivotLevels (type: string, [o, h, l, c]: number[], nextOpen: number): number[] {
  const range = h - l
  const around = (p: number, distances: number[]): number[] => [p, ...distances.flatMap(d => [p + d, p - d])]
  const mid = (h + l + c) / 3
  let levels: number[]
  switch (type) {
    case 'Traditional':
      levels = [mid, mid * 2 - l, mid * 2 - h, mid + range, mid - range]
      for (const k of [2, 3, 4]) levels.push(mid * k + h - k * l, mid * k - (k * h - l))
      break
    case 'Fibonacci': levels = around(mid, [0.382 * range, 0.618 * range, range]); break
    case 'Classic': levels = [mid, mid * 2 - l, mid * 2 - h, ...around(mid, [range, 2 * range, 3 * range]).slice(1)]; break
    case 'Woodie': {
      const p = (h + l + 2 * nextOpen) / 4
      const r3 = h + 2 * (p - l)
      const s3 = l - 2 * (h - p)
      levels = [p, 2 * p - l, 2 * p - h, p + range, p - range, r3, s3, r3 + range, s3 - range]
      break
    }
    case 'DM': {
      const x = h + l + c + (c > o ? h : c < o ? l : c)
      levels = [x / 4, x / 2 - l, x / 2 - h]
      break
    }
    case 'Camarilla': {
      const r5 = h / l * c
      levels = [mid, ...around(c, [12, 6, 4, 2].map(k => 1.1 * range / k)).slice(1), r5, 2 * c - r5]
      break
    }
    default: throw new PineError(`ta.pivot_point_levels: there is no type '${type}'`)
  }
  return Array.from({ length: 11 }, (_, i) => levels[i] ?? NA)
}

/** Pine v5 treats na and 0 as false. */
export function isTrue (v: Value): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 && v === v
  if (isNa(v)) return false
  throw new PineError('Expected true or false here')
}
