import { Hist, type Runtime } from '../runtime'
import { barStart } from '../time'
import { NA, PineArray, PineError, isNa, type Value } from '../values'
import { def, length, type Builtins } from './define'

// Windowed functions skip na values: they work on the last `length` values that
// are not na, and return na until there are that many.

/** Feed a value into a window and return its content, or null while it is not full. */
function feed (w: Hist, v: number, len: number): { a: number[], from: number } | null {
  if (!isNa(v)) w.push(v)
  return w.a.length < len ? null : { a: w.a as number[], from: w.a.length - len }
}

function sumOf ({ a, from }: { a: number[], from: number }): number {
  let sum = 0
  for (let i = from; i < a.length; i++) sum += a[i]
  return sum
}

/** Apply `f` to a full window. */
const windowed = (f: (w: { a: number[], from: number }, len: number) => number) =>
  def('source, length', (_, [src, len], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    return w === null ? NA : f(w, n)
  }, () => ({ w: new Hist() }))

const mean = (w: { a: number[], from: number }, len: number): number => sumOf(w) / len

function varianceOf (w: { a: number[], from: number }, len: number, biased = true): number {
  const m = mean(w, len)
  let sq = 0
  for (let i = w.from; i < w.a.length; i++) sq += (w.a[i] - m) ** 2
  return sq / (biased ? len : len - 1)
}

function deviationOf (w: { a: number[], from: number }, len: number): number {
  const m = mean(w, len)
  let sum = 0
  for (let i = w.from; i < w.a.length; i++) sum += Math.abs(w.a[i] - m)
  return sum / len
}

function weighted (w: { a: number[], from: number }, len: number): number {
  let sum = 0
  for (let i = 0; i < len; i++) sum += w.a[w.from + i] * (i + 1)
  return sum / (len * (len + 1) / 2)
}

/** Offset in bars (0 or negative) of the extreme in a window. */
function extremeBars ({ a, from }: { a: number[], from: number }, sign: 1 | -1): number {
  let best = a.length - 1
  for (let i = a.length - 2; i >= from; i--) if ((a[i] - a[best]) * sign > 0) best = i
  return best - (a.length - 1)
}

const extreme = (w: { a: number[], from: number }, sign: 1 | -1): number => w.a[w.a.length - 1 + extremeBars(w, sign)]

// --- exponential averages --------------------------------------------------

interface Average { last: number, sum: number, n: number }
const average = (): Average => ({ last: NA, sum: 0, n: 0 })

/** Exponential average with weight `k`, starting from the simple average of the first `len` values. */
function smooth (s: Average, v: number, len: number, k: number): number {
  if (isNa(v)) return s.last
  if (isNa(s.last)) {
    s.sum += v
    if (++s.n >= len) s.last = s.sum / len
  } else {
    s.last = v * k + s.last * (1 - k)
  }
  return s.last
}

const ema = (s: Average, v: number, len: number): number => smooth(s, v, len, 2 / (len + 1))
const rma = (s: Average, v: number, len: number): number => smooth(s, v, len, 1 / len)

function trueRange (rt: Runtime, i: number, handleNa: boolean): number {
  const { high, low, close } = rt.bars
  if (i === 0) return handleNa ? high[0] - low[0] : NA
  return Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]))
}

const hl2 = (rt: Runtime): number => (rt.bars.high[rt.bar] + rt.bars.low[rt.bar]) / 2

/** Did a new day begin with bar `i`? */
function newDay (rt: Runtime, i: number): boolean {
  const { time } = rt.bars
  const { timezone } = rt.market
  return i === 0 || barStart(time[i], { unit: 'D', n: 1 }, timezone) !== barStart(time[i - 1], { unit: 'D', n: 1 }, timezone)
}

function crossed (s: { a: number, b: number }, a: number, b: number): -1 | 0 | 1 {
  const over = a > b && s.a <= s.b
  const under = a < b && s.a >= s.b
  s.a = a
  s.b = b
  return over ? 1 : under ? -1 : 0
}
const pair = (): { a: number, b: number } => ({ a: NA, b: NA })

const pivot = (sign: 1 | -1, column: 'high' | 'low') => def(['source, leftbars, rightbars', 'leftbars, rightbars'], (rt, args, s) => {
  const [src, left, right]: number[] = args.length === 3 ? args : [rt.bars[column][rt.bar], ...args]
  s.h.push(src)
  const p: number = s.h.back(right + 1)
  if (isNa(p) || s.h.a.length < left + right + 1) return NA
  for (let i = 1; i <= left; i++) if (!((s.h.back(right + 1 + i) - p) * sign <= 0)) return NA
  for (let i = 1; i <= right; i++) if (!((s.h.back(right + 1 - i) - p) * sign < 0)) return NA
  return p
}, () => ({ h: new Hist() }))

const extremeOf = (sign: 1 | -1, column: 'high' | 'low', bars: boolean) => def(['source, length', 'length'], (rt, args, s) => {
  const [src, len]: number[] = args.length === 2 ? args : [rt.bars[column][rt.bar], args[0]]
  const w = feed(s.w, src, length(len))
  return w === null ? NA : bars ? extremeBars(w, sign) : extreme(w, sign)
}, () => ({ w: new Hist() }))

/** Is the source above (or below) each of the last `length` values? */
const trending = (sign: 1 | -1) => def('source, length', (_, [src, len], s) => {
  const n = length(len)
  s.h.push(src)
  for (let i = 1; i <= n; i++) if (!((src - s.h.back(i + 1)) * sign > 0)) return false
  return true
}, () => ({ h: new Hist() }))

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

export function nearestRank (values: number[], percentage: number): number {
  const s = sorted(values)
  return s.length === 0 ? NA : s[Math.min(s.length, Math.max(1, Math.ceil(percentage / 100 * s.length))) - 1]
}

export function interpolatedRank (values: number[], percentage: number): number {
  const s = sorted(values)
  if (s.length === 0) return NA
  const at = Math.min(s.length - 1, Math.max(0, percentage / 100 * s.length - 0.5))
  const lo = Math.floor(at)
  return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo)
}

const last = (w: { a: number[], from: number }): number[] => w.a.slice(w.from)

const obv = (rt: Runtime, s: { sum: number }, i: number): number => {
  const { close, volume } = rt.bars
  if (i > 0) s.sum += Math.sign(close[i] - close[i - 1]) * volume[i]
  return s.sum
}

/** Volume index that only moves on bars whose volume rose (or fell). */
const volumeIndex = (sign: 1 | -1) => (rt: Runtime, s: { v: number }, i: number): number => {
  const { close, volume } = rt.bars
  if (i > 0 && (volume[i] - volume[i - 1]) * sign > 0 && close[i - 1] !== 0) s.v *= close[i] / close[i - 1]
  return s.v
}

interface VwapState { pv: number, v: number, pv2: number }
const vwapState = (): VwapState => ({ pv: 0, v: 0, pv2: 0 })

function vwap (s: VwapState, src: number, volume: number, reset: boolean): number {
  if (reset) s.pv = s.v = s.pv2 = 0
  if (!isNa(src)) {
    s.pv += src * volume
    s.v += volume
    s.pv2 += src * src * volume
  }
  return s.v === 0 ? NA : s.pv / s.v
}

/** Variables of the `ta` namespace, as functions of the bar index. */
export const taSeries: Record<string, (rt: Runtime, i: number) => number> = {
  'ta.tr': (rt, i) => i < 0 ? NA : trueRange(rt, i, false),
  'ta.obv': (rt, i) => rt.shared('obv', i, () => ({ sum: 0 }), obv),
  'ta.pvi': (rt, i) => rt.shared('pvi', i, () => ({ v: 1 }), volumeIndex(1)),
  'ta.nvi': (rt, i) => rt.shared('nvi', i, () => ({ v: 1 }), volumeIndex(-1)),
  'ta.accdist': (rt, i) => rt.shared('accdist', i, () => ({ sum: 0 }), (_, s, k) => {
    const { high, low, close, volume } = rt.bars
    if (high[k] !== low[k]) s.sum += (2 * close[k] - high[k] - low[k]) / (high[k] - low[k]) * volume[k]
    return s.sum
  }),
  'ta.pvt': (rt, i) => rt.shared('pvt', i, () => ({ sum: 0 }), (_, s, k) => {
    const { close, volume } = rt.bars
    if (k > 0) s.sum += (close[k] - close[k - 1]) / close[k - 1] * volume[k]
    return s.sum
  }),
  'ta.wad': (rt, i) => rt.shared('wad', i, () => ({ sum: 0 }), (_, s, k) => {
    const { high, low, close } = rt.bars
    if (k > 0) {
      const prev = close[k - 1]
      if (close[k] > prev) s.sum += close[k] - Math.min(low[k], prev)
      else if (close[k] < prev) s.sum += close[k] - Math.max(high[k], prev)
    }
    return s.sum
  }),
  'ta.wvad': ({ bars: b }, i) => i < 0 ? NA : (b.close[i] - b.open[i]) / (b.high[i] - b.low[i]) * b.volume[i],
  'ta.iii': ({ bars: b }, i) => i < 0 ? NA : (2 * b.close[i] - b.high[i] - b.low[i]) / ((b.high[i] - b.low[i]) * b.volume[i]),
  'ta.vwap': (rt, i) => rt.shared('vwap', i, vwapState, (_, s, k) => {
    const { high, low, close, volume } = rt.bars
    return vwap(s, (high[k] + low[k] + close[k]) / 3, volume[k], newDay(rt, k))
  })
}

export const ta: Builtins = {
  'ta.sma': windowed(mean),
  'ta.wma': windowed(weighted),
  'ta.median': windowed(w => medianOf(last(w))),
  'ta.mode': windowed(w => modeOf(last(w))),
  'ta.range': windowed(w => extreme(w, 1) - extreme(w, -1)),
  'ta.dev': windowed(deviationOf),
  'ta.cog': windowed((w, len) => {
    let num = 0
    for (let i = 0; i < len; i++) num += w.a[w.a.length - 1 - i] * (i + 1)
    return -num / sumOf(w)
  }),
  'ta.cci': windowed((w, len) => (w.a[w.a.length - 1] - mean(w, len)) / (0.015 * deviationOf(w, len))),
  'ta.stdev': def('source, length, biased?', (_, [src, len, biased], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    return w === null ? NA : Math.sqrt(varianceOf(w, n, biased))
  }, () => ({ w: new Hist() })),
  'ta.variance': def('source, length, biased?', (_, [src, len, biased], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    return w === null ? NA : varianceOf(w, n, biased)
  }, () => ({ w: new Hist() })),
  'ta.ema': def('source, length', (_, [src, len], s) => ema(s, src, length(len)), average),
  'ta.rma': def('source, length', (_, [src, len], s) => rma(s, src, length(len)), average),
  'ta.swma': def('source', (_, [src], s) => {
    s.h.push(src)
    return (s.h.back(4) + 2 * s.h.back(3) + 2 * s.h.back(2) + s.h.back(1)) / 6
  }, () => ({ h: new Hist() })),
  'ta.hma': def('source, length', (_, [src, len], s) => {
    const n = length(len)
    const half = Math.max(1, Math.trunc(n / 2))
    const root = Math.max(1, Math.floor(Math.sqrt(n)))
    const w = feed(s.w, src, n)
    if (w === null) return NA
    const d = feed(s.d, 2 * weighted({ a: w.a, from: w.a.length - half }, half) - weighted(w, n), root)
    return d === null ? NA : weighted(d, root)
  }, () => ({ w: new Hist(), d: new Hist() })),
  'ta.alma': def('series, length, offset, sigma, floor?', (_, [src, len, offset, sigma, floor], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    if (w === null) return NA
    const at = offset * (n - 1)
    const m = floor === true ? Math.floor(at) : at
    const width = n / sigma
    let norm = 0
    let sum = 0
    for (let i = 0; i < n; i++) {
      const weight = Math.exp(-((i - m) ** 2) / (2 * width * width))
      norm += weight
      sum += w.a[w.from + i] * weight
    }
    return sum / norm
  }, () => ({ w: new Hist() })),
  'ta.vwma': def('source, length', (rt, [src, len], s) => {
    const n = length(len)
    const volume = rt.bars.volume[rt.bar]
    const pv = feed(s.pv, src * volume, n)
    const v = feed(s.v, isNa(src) ? NA : volume, n)
    return pv === null || v === null ? NA : sumOf(pv) / sumOf(v)
  }, () => ({ pv: new Hist(), v: new Hist() })),
  'ta.vwap': def('source, anchor?, stdev_mult?', (rt, [src, anchor, mult], s) => {
    const mid = vwap(s, src, rt.bars.volume[rt.bar], anchor === undefined ? newDay(rt, rt.bar) : anchor === true)
    if (mult === undefined) return mid
    const dev = mult * Math.sqrt(Math.max(0, s.pv2 / s.v - mid * mid))
    return [mid, mid + dev, mid - dev]
  }, vwapState),
  'ta.linreg': def('source, length, offset', (_, [src, len, offset], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    if (w === null) return NA
    let sx = 0, sy = 0, sxy = 0, sxx = 0
    for (let i = 0; i < n; i++) {
      const y = w.a[w.from + i]
      sx += i
      sy += y
      sxy += i * y
      sxx += i * i
    }
    const slope = n === 1 ? 0 : (n * sxy - sx * sy) / (n * sxx - sx * sx)
    return (sy - slope * sx) / n + slope * (n - 1 - offset)
  }, () => ({ w: new Hist() })),

  'ta.rsi': def('source, length', (_, [src, len], s) => {
    const n = length(len)
    const d = src - s.prev
    if (!isNa(src)) s.prev = src
    const up = rma(s.up, isNa(d) ? NA : Math.max(d, 0), n)
    const down = rma(s.down, isNa(d) ? NA : Math.max(-d, 0), n)
    if (isNa(up) || isNa(down)) return NA
    return down === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / down)
  }, () => ({ prev: NA, up: average(), down: average() })),
  'ta.macd': def('source, fastlen, slowlen, siglen', (_, [src, fast, slow, signal], s) => {
    const line = ema(s.fast, src, length(fast, 'fastlen')) - ema(s.slow, src, length(slow, 'slowlen'))
    const sig = ema(s.signal, line, length(signal, 'siglen'))
    return [line, sig, line - sig]
  }, () => ({ fast: average(), slow: average(), signal: average() })),
  'ta.tsi': def('source, short_length, long_length', (_, [src, short, long], s) => {
    const d = src - s.prev
    s.prev = src
    const a = ema(s.a2, ema(s.a1, d, length(long, 'long_length')), length(short, 'short_length'))
    const b = ema(s.b2, ema(s.b1, Math.abs(d), long), short)
    return a / b
  }, () => ({ prev: NA, a1: average(), a2: average(), b1: average(), b2: average() })),
  'ta.cmo': def('series, length', (_, [src, len], s) => {
    const n = length(len)
    const d = src - s.prev
    s.prev = src
    const up = feed(s.up, isNa(d) ? NA : Math.max(d, 0), n)
    const down = feed(s.down, isNa(d) ? NA : Math.max(-d, 0), n)
    if (up === null || down === null) return NA
    const a = sumOf(up)
    const b = sumOf(down)
    return 100 * (a - b) / (a + b)
  }, () => ({ prev: NA, up: new Hist(), down: new Hist() })),
  'ta.mfi': def('series, length', (rt, [src, len], s) => {
    const n = length(len)
    const d = src - s.prev
    s.prev = src
    const flow = src * rt.bars.volume[rt.bar]
    const up = feed(s.up, d <= 0 ? 0 : flow, n)
    const down = feed(s.down, d >= 0 ? 0 : flow, n)
    return up === null || down === null ? NA : 100 - 100 / (1 + sumOf(up) / sumOf(down))
  }, () => ({ prev: NA, up: new Hist(), down: new Hist() })),
  'ta.stoch': def('source, high, low, length', (_, [src, high, low, len], s) => {
    const n = length(len)
    const hi = feed(s.hi, high, n)
    const lo = feed(s.lo, low, n)
    if (hi === null || lo === null) return NA
    const bottom = extreme(lo, -1)
    return 100 * (src - bottom) / (extreme(hi, 1) - bottom)
  }, () => ({ hi: new Hist(), lo: new Hist() })),
  'ta.wpr': def('length', (rt, [len], s) => {
    const n = length(len)
    const hi = feed(s.hi, rt.bars.high[rt.bar], n)
    const lo = feed(s.lo, rt.bars.low[rt.bar], n)
    if (hi === null || lo === null) return NA
    const top = extreme(hi, 1)
    return 100 * (rt.bars.close[rt.bar] - top) / (top - extreme(lo, -1))
  }, () => ({ hi: new Hist(), lo: new Hist() })),
  'ta.mom': def('source, length', (_, [src, len], s) => {
    s.h.push(src)
    return src - s.h.back(length(len) + 1)
  }, () => ({ h: new Hist() })),
  'ta.roc': def('source, length', (_, [src, len], s) => {
    s.h.push(src)
    const old = s.h.back(length(len) + 1)
    return 100 * (src - old) / old
  }, () => ({ h: new Hist() })),
  'ta.change': def('source, length?', (_, [src, len = 1], s) => {
    s.h.push(src)
    const old = s.h.back(length(len) + 1)
    return typeof src === 'boolean' ? !isNa(old) && src !== old : src - old
  }, () => ({ h: new Hist() })),

  'ta.atr': def('length', (rt, [len], s) => rma(s, trueRange(rt, rt.bar, true), length(len)), average),
  'ta.tr': def('handle_na?', (rt, [handleNa]) => trueRange(rt, rt.bar, handleNa === true)),
  'ta.bb': def('series, length, mult', (_, [src, len, mult], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    if (w === null) return [NA, NA, NA]
    const mid = mean(w, n)
    const dev = mult * Math.sqrt(varianceOf(w, n))
    return [mid, mid + dev, mid - dev]
  }, () => ({ w: new Hist() })),
  'ta.bbw': def('series, length, mult', (_, [src, len, mult], s) => {
    const n = length(len)
    const w = feed(s.w, src, n)
    return w === null ? NA : 2 * mult * Math.sqrt(varianceOf(w, n)) / mean(w, n)
  }, () => ({ w: new Hist() })),
  'ta.kc': def('series, length, mult, useTrueRange?', (rt, [src, len, mult, useTr], s) => {
    const [mid, range] = keltner(rt, src, len, useTr, s)
    return [mid, mid + range * mult, mid - range * mult]
  }, () => ({ mid: average(), range: average() })),
  'ta.kcw': def('series, length, mult, useTrueRange?', (rt, [src, len, mult, useTr], s) => {
    const [mid, range] = keltner(rt, src, len, useTr, s)
    return 2 * range * mult / mid
  }, () => ({ mid: average(), range: average() })),
  'ta.supertrend': def('factor, atrPeriod', (rt, [factor, period], s) => {
    const atr = rma(s.atr, trueRange(rt, rt.bar, true), length(period, 'atrPeriod'))
    const close = rt.bars.close[rt.bar]
    const prevClose = rt.bar > 0 ? rt.bars.close[rt.bar - 1] : NA
    const nz = (v: number): number => isNa(v) ? 0 : v
    const prevLower = nz(s.lower)
    const prevUpper = nz(s.upper)
    let lower = hl2(rt) - factor * atr
    let upper = hl2(rt) + factor * atr
    if (!(lower > prevLower || prevClose < prevLower)) lower = prevLower
    if (!(upper < prevUpper || prevClose > prevUpper)) upper = prevUpper
    let direction: number
    if (isNa(s.prevAtr)) direction = 1
    else if (s.trend === prevUpper) direction = close > upper ? -1 : 1
    else direction = close < lower ? 1 : -1
    const trend = isNa(atr) ? NA : direction === -1 ? lower : upper
    Object.assign(s, { lower, upper, trend, prevAtr: atr })
    return [trend, direction]
  }, () => ({ atr: average(), lower: NA, upper: NA, trend: NA, prevAtr: NA })),
  'ta.sar': def('start, inc, max', (rt, [start, inc, max], s) => {
    const { high, low, close } = rt.bars
    const i = rt.bar
    if (i === 0) return NA
    let first = false
    if (i === 1 || isNa(s.sar)) {
      s.below = close[i] > close[i - 1]
      s.best = s.below ? high[i] : low[i]
      s.sar = s.below ? low[i - 1] : high[i - 1]
      s.k = start
      first = true
    }
    s.sar += s.k * (s.best - s.sar)
    if (s.below ? s.sar > low[i] : s.sar < high[i]) {
      s.sar = s.below ? Math.max(high[i], s.best) : Math.min(low[i], s.best)
      s.below = !s.below
      s.best = s.below ? high[i] : low[i]
      s.k = start
      first = true
    }
    if (!first && (s.below ? high[i] > s.best : low[i] < s.best)) {
      s.best = s.below ? high[i] : low[i]
      s.k = Math.min(s.k + inc, max)
    }
    for (let k = 1; k <= Math.min(2, i); k++) s.sar = s.below ? Math.min(s.sar, low[i - k]) : Math.max(s.sar, high[i - k])
    return s.sar
  }, () => ({ sar: NA, best: NA, k: NA, below: false })),
  'ta.dmi': def('diLength, adxSmoothing', (rt, [len, smoothing], s) => {
    const n = length(len, 'diLength')
    const { high, low } = rt.bars
    const i = rt.bar
    const up = i > 0 ? high[i] - high[i - 1] : NA
    const down = i > 0 ? low[i - 1] - low[i] : NA
    const tr = rma(s.tr, trueRange(rt, i, false), n)
    const plus = 100 * rma(s.plus, isNa(up) ? NA : up > down && up > 0 ? up : 0, n) / tr
    const minus = 100 * rma(s.minus, isNa(down) ? NA : down > up && down > 0 ? down : 0, n) / tr
    if (!isNa(plus)) s.p = plus
    if (!isNa(minus)) s.m = minus
    const sum = s.p + s.m
    return [s.p, s.m, 100 * rma(s.adx, Math.abs(s.p - s.m) / (sum === 0 ? 1 : sum), length(smoothing, 'adxSmoothing'))]
  }, () => ({ tr: average(), plus: average(), minus: average(), adx: average(), p: NA, m: NA })),

  'ta.highest': extremeOf(1, 'high', false),
  'ta.lowest': extremeOf(-1, 'low', false),
  'ta.highestbars': extremeOf(1, 'high', true),
  'ta.lowestbars': extremeOf(-1, 'low', true),
  'ta.pivothigh': pivot(1, 'high'),
  'ta.pivotlow': pivot(-1, 'low'),
  'ta.rising': trending(1),
  'ta.falling': trending(-1),
  'ta.max': def('source', (_, [src], s) => {
    if (!isNa(src) && !(src <= s.v)) s.v = src
    return s.v
  }, () => ({ v: NA })),
  'ta.min': def('source', (_, [src], s) => {
    if (!isNa(src) && !(src >= s.v)) s.v = src
    return s.v
  }, () => ({ v: NA })),
  'ta.cum': def('source', (_, [src], s) => {
    if (!isNa(src)) s.sum += src
    return s.sum
  }, () => ({ sum: 0 })),

  'ta.cross': def('source1, source2', (_, [a, b], s) => crossed(s, a, b) !== 0, pair),
  'ta.crossover': def('source1, source2', (_, [a, b], s) => crossed(s, a, b) === 1, pair),
  'ta.crossunder': def('source1, source2', (_, [a, b], s) => crossed(s, a, b) === -1, pair),
  'ta.barssince': def('condition', (_, [condition], s) => {
    s.n = isTrue(condition) ? 0 : s.n + 1
    return s.n
  }, () => ({ n: NA })),
  'ta.valuewhen': def('condition, source, occurrence', (_, [condition, src, occurrence], s) => {
    if (isTrue(condition)) s.h.push(src)
    return s.h.back(occurrence + 1)
  }, () => ({ h: new Hist() })),

  'ta.correlation': def('source1, source2, length', (_, [x, y, len], s) => {
    const n = length(len)
    const missing = isNa(x) || isNa(y)
    const a = feed(s.a, missing ? NA : x, n)
    const b = feed(s.b, missing ? NA : y, n)
    if (a === null || b === null) return NA
    const ma = mean(a, n)
    const mb = mean(b, n)
    let cov = 0
    for (let i = 0; i < n; i++) cov += (a.a[a.from + i] - ma) * (b.a[b.from + i] - mb)
    return cov / n / Math.sqrt(varianceOf(a, n) * varianceOf(b, n))
  }, () => ({ a: new Hist(), b: new Hist() })),
  'ta.rci': windowed((w, len) => {
    // Spearman's correlation between the values and the order they came in. Equal values share their rank.
    const values = last(w)
    const ranks = values.map(v => values.reduce((rank, x) => rank + (x < v ? 1 : x === v ? 0.5 : 0), 0.5))
    const middle = (len + 1) / 2
    let cov = 0, a = 0, b = 0
    ranks.forEach((r, i) => {
      cov += (r - middle) * (i + 1 - middle)
      a += (r - middle) ** 2
      b += (i + 1 - middle) ** 2
    })
    return a === 0 || b === 0 ? NA : 100 * cov / Math.sqrt(a * b)
  }),
  'ta.percentrank': def('source, length', (_, [src, len], s) => {
    const n = length(len)
    const w = feed(s.w, src, n + 1)
    if (w === null) return NA
    let count = 0
    for (let i = w.from; i < w.a.length - 1; i++) if (w.a[i] <= src) count++
    return 100 * count / n
  }, () => ({ w: new Hist() })),
  'ta.percentile_nearest_rank': def('source, length, percentage', (_, [src, len, percentage], s) => {
    const w = feed(s.w, src, length(len))
    return w === null ? NA : nearestRank(last(w), percentage)
  }, () => ({ w: new Hist() })),
  'ta.percentile_linear_interpolation': def('source, length, percentage', (_, [src, len, percentage], s) => {
    const w = feed(s.w, src, length(len))
    return w === null ? NA : interpolatedRank(last(w), percentage)
  }, () => ({ w: new Hist() })),
  'ta.pivot_point_levels': def('type, anchor, developing?', (rt, [type, anchor, developing], s) => {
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

  'math.sum': windowed(sumOf),
  fixnan: def('source', (_, [src], s) => {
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

function keltner (rt: Runtime, src: number, len: Value, useTr: Value, s: { mid: Average, range: Average }): [number, number] {
  const n = length(len)
  const range = useTr === false ? rt.bars.high[rt.bar] - rt.bars.low[rt.bar] : trueRange(rt, rt.bar, false)
  return [ema(s.mid, src, n), ema(s.range, range, n)]
}

/** Pine v5 treats na and 0 as false. */
export function isTrue (v: Value): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 && v === v
  if (isNa(v)) return false
  throw new PineError('Expected true or false here')
}
