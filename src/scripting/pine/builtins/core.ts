import { lastAtOrBefore, nameSymbol, type Runtime } from '../runtime'
import { hoursOf, isIntraday, sessionHours, type Hours } from '../sessions'
import { daysTo, formatTime, formatTimeframe, fromLocal, isoWeek, local, parseDate, parseTimeframe, timeframeSeconds, DAY, type Timeframe } from '../time'
import { Drawing, EPSILON, EnumValue, NA, PineArray, PineError, PineMap, PineMatrix, PineObject, isNa, namespaceOf, type Value } from '../values'
import { def, type Builtins } from './define'
import { isTrue } from './ta'
import { floatText, formatNumber, parseMessage, percentText, plainNumber, styledNumber, tickText, volumeText } from './text'

// ---------------------------------------------------------------------------
// Symbol
// ---------------------------------------------------------------------------

/** The price step as a fraction: `minmove / pricescale`, such as 25 / 100. */
export function tickSize (rt: Runtime): { minmove: number, pricescale: number } {
  const { symbol } = rt.market
  const given = (v: unknown): v is number => typeof v === 'number' && v > 0 && Number.isFinite(v)
  if (given(symbol?.pricescale)) return { minmove: given(symbol.minmove) ? symbol.minmove : 1, pricescale: symbol.pricescale }
  if (given(symbol?.minTick)) {
    for (let scale = 1; scale <= 1e16; scale *= 10) {
      const units = symbol.minTick * scale
      if (units >= 1 - EPSILON && Math.abs(units - Math.round(units)) < 1e-6) return { minmove: Math.round(units), pricescale: scale }
    }
  }
  return { minmove: 1, pricescale: 10 ** (symbol?.pricePrecision ?? 2) }
}

export function minTick (rt: Runtime): number {
  const { minmove, pricescale } = tickSize(rt)
  return minmove / pricescale
}

/** The symbol, with what its bars were made into in front when they are not the real ones. */
export function tickerId ({ market: { symbol, chartType = '' } }: Pick<Runtime, 'market'>): string {
  const { id } = nameSymbol(symbol)
  return chartType === '' ? id : `${chartType}#${id}`
}

const isChartOf = (kind: string) => (rt: Runtime): boolean => (rt.host.market.chartType ?? '').split('(')[0] === kind

const text = (v: unknown): string => typeof v === 'string' ? v : ''

/** What datafeeds call the kinds of symbols that Pine has other names for. */
const KINDS: Record<string, string> = {
  cs: 'stock', os: 'stock', pfd: 'stock', stocks: 'stock', otc: 'stock', equity: 'stock',
  etf: 'fund', etn: 'fund', etv: 'fund', ets: 'fund', adrc: 'dr', adrp: 'dr', gdr: 'dr',
  indices: 'index', fx: 'forex', future: 'futures'
}

/** The kind of a symbol, such as 'stock' or 'crypto', or '' when nothing is known. */
export function kindOfSymbol (symbol: Runtime['market']['symbol']): string {
  const name = symbol?.type ?? symbol?.market ?? ''
  const lower = name.toLowerCase()
  return KINDS[lower] ?? (/^(stock|fund|dr|right|bond|warrant|structured|index|forex|futures|spread|economic|fundamental|crypto|spot|swap|option|commodity)$/.test(lower) ? lower : name)
}

/** When the market of a symbol trades, as far as that is known. */
export const marketHours = (symbol: Runtime['market']['symbol'], timezone: string): Hours =>
  hoursOf(symbol?.session ?? (kindOfSymbol(symbol) === 'crypto' ? '24x7' : undefined), timezone, symbol?.sessionCorrections)

/** Smallest quantity of the symbol that can be traded. Without a word from the datafeed, shares are whole and coins are not. */
export function minQty (rt: Runtime): number {
  const { symbol } = rt.market
  const own: unknown = symbol?.minContract
  if (typeof own === 'number' && own > 0) return own
  const digits = symbol?.volumePrecision ?? (/^(stock|fund|dr|right|warrant|index|futures)$/.test(kindOfSymbol(symbol)) ? 0 : 6)
  return Number((10 ** -digits).toFixed(digits))
}

/** Something a datafeed can say about a symbol, under the name Pine has for it or in camel case. */
const about = (key: string, fallback: Value) => (rt: Runtime): Value => {
  const symbol = rt.market.symbol as Record<string, unknown> | null
  return symbol?.[key] ?? symbol?.[key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())] ?? fallback
}
const facts = (names: string, fallback: Value): Array<[string, (rt: Runtime) => Value]> => names.trim().split(/\s+/).map(name => [`syminfo.${name}`, about(name, fallback)])

/** A symbol without the modifiers that `ticker.*` functions put in front. */
export const plainTicker = (id: Value): string => String(id).replace(/^.*#/, '')

// ---------------------------------------------------------------------------
// Rounding
// ---------------------------------------------------------------------------

/** What `a * b` lost when it was rounded to a number. */
function lost (a: number, b: number): number {
  const halves = (v: number): [number, number] => { const big = 134_217_729 * v; const high = big - (big - v); return [high, v - high] }
  const [ah, al] = halves(a)
  const [bh, bl] = halves(b)
  return al * bl - (a * b - ah * bh - al * bh - ah * bl)
}

/** Powers as exact as numbers can be. JavaScript engines are a little off, even for 10 to the power of -5. */
function power (base: number, exponent: number): number {
  const n = Math.abs(exponent)
  const rough = base ** exponent
  if (!Number.isInteger(n) || n < 2 && exponent >= 0 || n > 1024 || !Number.isFinite(rough) || Math.abs(rough) < 1e-290 || Math.abs(rough) > 1e290) return rough
  // Each number is kept with what it lost by rounding.
  const times = (a: [number, number], b: [number, number]): [number, number] => {
    const product = a[0] * b[0]
    const rest = lost(a[0], b[0]) + a[0] * b[1] + a[1] * b[0]
    const sum = product + rest
    return [sum, rest - (sum - product)]
  }
  let result: [number, number] = [1, 0]
  let square: [number, number] = [base, 0]
  for (let left = n; left > 0; left = Math.floor(left / 2)) {
    if (left % 2 === 1) result = times(result, square)
    if (left > 1) square = times(square, square)
  }
  if (exponent > 0) return result[0]
  const inverse = 1 / result[0]
  return inverse + (1 - inverse * result[0] - lost(inverse, result[0]) - inverse * result[1]) / result[0]
}

/** The whole number next to `a * b / c`. Half way, and a hair below it, goes up. */
function nearest (a: number, b: number, c = 1): number {
  const product = a * b
  const ratio = product / c
  const below = Math.floor(ratio)
  const rest = c === 1 ? 0 : product - ratio * c - lost(ratio, c)
  return ratio - below - 0.5 + (lost(a, b) + rest) / c >= -EPSILON ? below + 1 : below
}

const mirrored = (v: number, f: (size: number) => number): number => v < 0 ? 0 - f(-v) : f(v)

/** Only the part after the point is scaled and rounded. */
const roundFraction = (size: number, scale: number): number => size - size % 1 + nearest(size % 1, scale) / scale

function round (v: number, precision: Value): number {
  if (isNa(v)) return NA
  if (isNa(precision) || precision <= 0) return mirrored(v, size => size % 1 >= 0.5 ? Math.floor(size) + 1 : Math.floor(size))
  return mirrored(v, size => roundFraction(size, 1 / power(10, -Math.min(precision, 16))))
}

function roundToTick (rt: Runtime, v: number): number {
  if (isNa(v)) return NA
  const { minmove, pricescale } = tickSize(rt)
  return mirrored(v, size => minmove < pricescale ? roundFraction(size, 1 / (minmove / pricescale)) : nearest(size, pricescale, minmove) * minmove / pricescale)
}

/** More than two numbers are added up with the rounding errors kept apart. */
function average (numbers: number[]): number {
  let sum = 0
  let error = 0
  for (const v of numbers) {
    const next = v - error
    const total = sum + next
    if (numbers.length > 2) error = total - sum - next
    sum = total
  }
  return (sum - error) / numbers.length
}

// ---------------------------------------------------------------------------
// Values as text
// ---------------------------------------------------------------------------

function numberText (rt: Runtime, v: number, format: string | undefined): string {
  switch (format) {
    case undefined: return plainNumber(v)
    case 'format.mintick': return tickText(v, minTick(rt))
    case 'format.percent': return percentText(v)
    case 'format.volume': return volumeText(v)
    case 'format.price': case 'format.inherit': return formatNumber(v, '#.##########')
  }
  return formatNumber(v, format)
}

export function toText (rt: Runtime, v: Value, format?: string): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return numberText(rt, v, format)
  if (isNa(v)) return 'NaN'
  if (typeof v === 'boolean') return String(v)
  if (v instanceof EnumValue) return v.title
  if (v instanceof PineArray) return `[${v.a.map(x => toText(rt, x, format)).join(', ')}]`
  if (v instanceof PineMatrix) return v.rows.map(r => `[${r.map(x => toText(rt, x, format)).join(', ')}]`).join('\n')
  if (v instanceof PineMap) return `{${Array.from(v.m, ([k, x]) => `${toText(rt, k)}: ${toText(rt, x, format)}`).join(', ')}}`
  throw new PineError('This value cannot be turned into text')
}

/** An array of floats as texts that show that they are: 1 is `1.0`. Only the compiler knows the type. */
export const floatTexts = (v: Value): Value => v instanceof PineArray ? new PineArray(v.a.map(x => typeof x === 'number' ? floatText(x) : 'NaN')) : v

/** The same in one text, as `str.format` writes it. */
export const floatsText = (v: Value): Value => v instanceof PineArray ? `[${floatTexts(v).a.join(', ')}]` : v

/** What a placeholder such as `{0,number,#.##}` of `str.format` stands for. */
function placed (rt: Runtime, v: Value, kind: string, style: string): string {
  if (typeof v === 'number') {
    switch (kind.trim().toLowerCase()) {
      case 'date': return isNa(v) ? 'NaN' : formatTime(v, style === '' ? 'MMM d, yyyy' : style, rt.market.timezone)
      case 'time': return isNa(v) ? 'NaN' : formatTime(v, style === '' ? 'h:mm:ss a' : style, rt.market.timezone)
      case 'number': return styledNumber(v, style)
    }
    return styledNumber(v, '')
  }
  // In a list, numbers are written in full.
  return v instanceof PineArray ? `[${v.a.map(x => typeof x === 'number' && !isNa(x) ? Number.isInteger(x) ? String(BigInt(x)) : floatText(x) : toText(rt, x)).join(', ')}]` : toText(rt, v)
}

function formatMessage (rt: Runtime, pattern: string, args: Value[]): string {
  args.forEach((v, i) => {
    if (v instanceof PineMatrix || v instanceof PineMap || v instanceof Drawing || v instanceof PineObject) throw new PineError(`{${i}} is not a number, text, bool or an array of them`)
  })
  const parts = parseMessage(pattern)
  if (parts === null) throw new PineError(`A '{' in '${pattern}' is not closed`)
  return parts.map(part => {
    if (typeof part === 'string') return part
    if (!/^\+?\d+$/.test(part.index)) throw new PineError(`'{${part.index}}' needs the number of an argument`)
    const i = Number(part.index)
    return i < args.length ? placed(rt, args[i], part.kind, part.style) : `{${i}}`
  }).join('')
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const byte = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase()
export const channel = (color: string, i: number): number => parseInt(color.slice(1 + 2 * i, 3 + 2 * i), 16)
const alphaOf = (transp: number): string => byte((100 - Math.max(0, Math.min(100, transp))) / 100 * 255)

/** The same color with a transparency of 0 (solid) to 100 (invisible). */
export function withTransparency (color: Value, transp: Value): Value {
  return isNa(color) || isNa(transp) ? NA : color.slice(0, 7) + alphaOf(transp)
}

const cssColors = new Map<string, string>()

/** A color as CSS writes it: `#abc`, `#aabbcc`, `#aabbccdd` or `rgb(1, 2, 3)`. */
export function fromCss (text: string | undefined, fallback: string): string {
  if (text === undefined) return fallback
  let color = cssColors.get(text)
  if (color === undefined) {
    const numbers = /^rgba?\(([^)]*)\)$/.exec(text)?.[1].split(/[\s,/]+/).filter(v => v !== '').map(Number)
    const hex = /^#([\da-f]{3,8})$/i.exec(text)?.[1] ?? ''
    if (numbers !== undefined && numbers.length >= 3) color = `#${numbers.slice(0, 3).map(byte).join('')}${byte((numbers[3] ?? 1) * 255)}`
    else if (hex.length === 3) color = `#${[...hex].map(c => c + c).join('').toUpperCase()}FF`
    else if (hex.length === 6 || hex.length === 8) color = `#${hex.toUpperCase().padEnd(8, 'F')}`
    else color = fallback
    cssColors.set(text, color)
  }
  return color
}

/** Mix two colors, each as strong as it is solid. Colors that are na or invisible do not count. */
function gradient (v: number, bottom: number, top: number, from: Value, to: Value): string {
  const clear = '#00000000'
  if (isNa(v) || isNa(bottom) || isNa(top) || top === bottom) return clear
  const at = (Math.max(Math.min(v, top), bottom) - bottom) / (top - bottom)
  const a: string = isNa(from) ? clear : from
  const b: string = isNa(to) ? clear : to
  const alpha = channel(a, 3) * (1 - at) + channel(b, 3) * at
  if (alpha === 0) return clear
  const mixed = [0, 1, 2].map(i => (channel(a, 3) / 255 * channel(a, i) * (1 - at) + channel(b, 3) / 255 * channel(b, i) * at) / (alpha / 255))
  return `#${[...mixed, alpha].map(c => byte(Math.trunc(c))).join('')}`
}

const transparencyOf = (color: string): number => Math.round(100 - channel(color, 3) / 255 * 100)

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

const timeframeArg = (rt: Runtime, v: Value): Timeframe => isNa(v) || v === '' ? rt.market.timeframe : parseTimeframe(v)

/** When a bar of the chart opened. Bars that are still to come are expected one after the other, as the market trades. */
function openedAt (rt: Runtime, back: number): number {
  const { time } = rt.bars
  if (back >= 0) return time[rt.bar - back] ?? NA
  const { hours, timeframe } = rt.market
  return hours.bar(time[rt.bar], timeframe, back, isIntraday(timeframe))?.[0] ?? time[rt.bar] - back * timeframeSeconds(timeframe) * 1000
}

/** Markets that pause on weekends at most. Others have holidays, which show in the bars. */
const noHolidays = (rt: Runtime): boolean =>
  /crypto|spot|swap|forex|cfd/i.test(kindOfSymbol(rt.market.symbol)) || [0, 1, 2, 3, 4, 5, 6].every(day => rt.market.hours.trades(day))

/** The first day of a week or month on which there are bars, when the chart reaches back that far. */
function firstWithBars (rt: Runtime, first: number, next: number): number {
  const { hours } = rt.market
  if (!hours.given || noHolidays(rt)) return first
  const i = lastAtOrBefore(rt.bars.time, hours.openOf(first) - 1) + 1
  if (i === 0 || i >= rt.n) return first
  const day = rt.tradingDay(i)
  return day > first && day < next ? day : first
}

/** Start and end of the bar that `time` and `time_close` ask for. */
function barTime (rt: Runtime, args: Value[], close: boolean): number {
  // The time zone can be left out: `time(timeframe, session, bars_back)`, or both: `time(timeframe, bars_back)`.
  const number = (v: Value): boolean => typeof v === 'number' && !isNa(v)
  const [tf, session, tz, back = 0, barsBack = 0] = number(args[1]) ? [args[0], undefined, undefined, args[1], args[2]] : number(args[2]) ? [args[0], args[1], undefined, args[2], args[3]] : args
  const { hours, timeframe: own, timezone } = rt.market
  const t = openedAt(rt, whole(back, 0))
  if (isNa(t)) return NA
  const intraday = isIntraday(own)
  const asked = timeframeArg(rt, tf)
  // A chart of days knows nothing shorter.
  const timeframe: Timeframe = !intraday && isIntraday(asked) ? { unit: 'D', n: 1 } : asked
  const steps = whole(barsBack, 0)
  const given = session !== undefined || (steps !== 0 && isIntraday(timeframe))
  if (given) {
    const bar = sessionHours(textOf(session), textOf(tz) || timezone, hours, rt.version).bar(t, timeframe, steps, intraday)
    if (bar !== undefined) return bar === null ? NA : bar[close ? 1 : 0]
  }
  if (isIntraday(timeframe)) {
    const same = own.unit === timeframe.unit && own.n === timeframe.n
    const start = same ? t : hours.startOf(t, timeframe)
    return close ? hours.endOf(start, timeframe) : start
  }
  if (steps === 0 && own.unit === timeframe.unit && own.n === timeframe.n) return close ? hours.endOf(t, timeframe) : t
  const day = intraday ? hours.dayAt(hours.endOf(t, own) - 1) : hours.dayOfBar(t)
  const { first, last, next } = hours.daysBack(day, timeframe, steps)
  if (!close) return hours.openOf(timeframe.unit === 'D' ? first : firstWithBars(rt, first, next))
  return intraday && (timeframe.unit !== 'D' || timeframe.n > 1) ? hours.openOf(next) : hours.closeOf(last)
}

/** An na time counts as the start of 1970. */
const calendar = (read: (d: Date) => number) => def('time, timezone?', (rt, [t, tz = rt.market.timezone]) => read(local(isNa(t) ? 0 : t, isNa(tz) || tz === '' ? rt.market.timezone : tz)))

const CALENDAR: Record<string, (d: Date) => number> = {
  year: d => d.getUTCFullYear(),
  month: d => d.getUTCMonth() + 1,
  weekofyear: isoWeek,
  dayofmonth: d => d.getUTCDate(),
  dayofweek: d => d.getUTCDay() + 1,
  hour: d => d.getUTCHours(),
  minute: d => d.getUTCMinutes(),
  second: d => d.getUTCSeconds()
}

// ---------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------

/** Built-in series, as functions of the bar index. */
export const series: Record<string, (rt: Runtime, i: number) => Value> = {
  open: (rt, i) => rt.bars.open[i],
  high: (rt, i) => rt.bars.high[i],
  low: (rt, i) => rt.bars.low[i],
  close: (rt, i) => rt.bars.close[i],
  volume: (rt, i) => rt.bars.volume[i],
  time: (rt, i) => rt.bars.time[i],
  time_close: (rt, i) => i < 0 ? NA : rt.timeClose(i),
  time_tradingday: (rt, i) => i < 0 ? NA : rt.tradingDay(i) * DAY,
  hl2: ({ bars: b }, i) => (b.high[i] + b.low[i]) / 2,
  hlc3: ({ bars: b }, i) => (b.high[i] + b.low[i] + b.close[i]) / 3,
  ohlc4: ({ bars: b }, i) => (b.open[i] + b.high[i] + b.low[i] + b.close[i]) / 4,
  hlcc4: ({ bars: b }, i) => (b.high[i] + b.low[i] + 2 * b.close[i]) / 4,
  bar_index: (_, i) => i < 0 ? NA : i,
  ...Object.fromEntries(Object.entries(CALENDAR).map(([name, read]) => [
    name, (rt: Runtime, i: number) => i < 0 ? NA : read(local(rt.bars.time[i], rt.market.timezone))
  ]))
}

/** The series an `input.source` can pick. It adds up hlcc4 in another order, which shows in the last digit. */
export const sources: typeof series = { ...series, hlcc4: ({ bars: b }, i) => (b.high[i] + b.low[i] + b.close[i] + b.close[i]) / 4 }

const unitIs = (...units: string[]) => (rt: Runtime): boolean => units.includes(rt.market.timeframe.unit)

/** Built-in variables that do not depend on the bar, or only describe the current one. */
export const variables: Record<string, (rt: Runtime) => Value> = {
  na: () => NA,
  last_bar_index: rt => rt.n - 1,
  last_bar_time: rt => rt.bars.time[rt.n - 1],
  timenow: rt => rt.timenow,
  'barstate.isfirst': rt => rt.bar === 0,
  'barstate.islast': rt => rt.isLast,
  'barstate.ishistory': rt => !rt.isRealtime,
  'barstate.isrealtime': rt => rt.isRealtime,
  'barstate.isnew': rt => rt.fresh,
  'barstate.isconfirmed': rt => !rt.isForming,
  'barstate.islastconfirmedhistory': rt => rt.live() ? rt.bar === rt.n - 2 : rt.isLast,
  'syminfo.ticker': rt => nameSymbol(rt.market.symbol).ticker,
  'syminfo.tickerid': tickerId,
  'syminfo.main_tickerid': rt => tickerId(rt.host),
  'syminfo.root': rt => nameSymbol(rt.market.symbol).ticker,
  'syminfo.prefix': rt => nameSymbol(rt.market.symbol).prefix,
  'syminfo.description': rt => rt.market.symbol?.name ?? nameSymbol(rt.market.symbol).ticker,
  'syminfo.currency': rt => (rt.market.symbol?.priceCurrency ?? '').toUpperCase(),
  'syminfo.basecurrency': rt => text(rt.market.symbol?.baseCurrency),
  'syminfo.type': rt => kindOfSymbol(rt.market.symbol),
  'syminfo.timezone': rt => rt.market.timezone,
  'syminfo.session': rt => regularHours(rt) === null ? 'regular' : 'extended',
  'syminfo.mintick': minTick,
  'syminfo.minmove': rt => tickSize(rt).minmove,
  'syminfo.pricescale': rt => tickSize(rt).pricescale,
  'syminfo.pointvalue': about('pointValue', 1),
  'syminfo.mincontract': minQty,
  ...Object.fromEntries([
    ...facts('country industry sector isin current_contract', ''),
    ...facts(`employees shareholders expiration_date shares_outstanding_float shares_outstanding_total
      recommendations_buy recommendations_buy_strong recommendations_date recommendations_hold recommendations_sell recommendations_sell_strong recommendations_total
      target_price_average target_price_date target_price_estimates target_price_high target_price_low target_price_median`, NA)
  ]),
  // These are for charts of single trades.
  bid: () => NA,
  ask: () => NA,
  aggressor_side: () => NA,
  ...Object.fromEntries('dividends.future_amount dividends.future_ex_date dividends.future_pay_date earnings.future_eps earnings.future_period_end_time earnings.future_revenue earnings.future_time'
    .split(' ').map(name => [name, about(name.replace('.', '_'), NA)])),
  'syminfo.volumetype': about('volumetype', 'base'),
  'session.ismarket': rt => sideOfRegular(rt) === 0,
  'session.ispremarket': rt => sideOfRegular(rt) < 0,
  'session.ispostmarket': rt => sideOfRegular(rt) > 0,
  'session.isfirstbar': isFirstBar,
  'session.isfirstbar_regular': rt => {
    const hours = regularHours(rt)
    if (hours === null) return isFirstBar(rt)
    // Bars are cut from the start of the early hours, so the first one is the first to start within the regular ones.
    const t = rt.bars.time[rt.bar]
    return hours.on(rt.tradingDay()).slice(0, 1).some(([open, close]) => open <= t && t < Math.min(close, open + rt.seconds * 1000))
  },
  'session.islastbar': isLastBar,
  'session.islastbar_regular': rt => { const hours = regularHours(rt); return hours === null ? isLastBar(rt) : atEdge(rt, hours, true) },
  'timeframe.period': rt => formatTimeframe(rt.market.timeframe),
  'timeframe.main_period': rt => formatTimeframe(rt.host.timeframe),
  'timeframe.multiplier': rt => rt.market.timeframe.n,
  'timeframe.isseconds': unitIs('S'),
  'timeframe.isminutes': unitIs('m'),
  'timeframe.isintraday': unitIs('S', 'm'),
  'timeframe.isdaily': unitIs('D'),
  'timeframe.isweekly': unitIs('W'),
  'timeframe.ismonthly': unitIs('M'),
  'timeframe.isdwm': unitIs('D', 'W', 'M'),
  'timeframe.isticks': () => false,
  'chart.is_standard': isChartOf(''),
  'chart.is_heikinashi': isChartOf('heikinashi'),
  'chart.is_renko': () => false,
  'chart.is_kagi': () => false,
  'chart.is_linebreak': () => false,
  'chart.is_pnf': () => false,
  'chart.is_range': () => false,
  'chart.left_visible_bar_time': rt => visibleTime(rt, 'from'),
  'chart.right_visible_bar_time': rt => visibleTime(rt, 'to'),
  'chart.bg_color': rt => fromCss(rt.chartColors?.().background, '#FFFFFFFF'),
  'chart.fg_color': rt => fromCss(rt.chartColors?.().text, '#131722FF'),
  'math.pi': () => Math.PI,
  'math.e': () => Math.E,
  'math.phi': () => 1.618033988749895,
  'math.rphi': () => 0.618033988749895
}

function visibleTime (rt: Runtime, side: 'from' | 'to'): number {
  rt.usesVisible = true
  const { time } = rt.bars
  const range = rt.visible?.() ?? null
  const i = range === null ? (side === 'from' ? 0 : rt.n - 1) : range[side]
  return time[Math.max(0, Math.min(rt.n - 1, i))]
}

/** Does a bar hold the start (or the end) of a day of trading? */
function atEdge (rt: Runtime, hours: Hours, end: boolean): boolean {
  const t = rt.bars.time[rt.bar]
  const until = t + rt.seconds * 1000
  const day = hours.dayAt(until - 1)
  return [day - 1, day, day + 1].some(d => {
    if (!hours.trades(d)) return false
    const at = end ? hours.closeOf(d) : hours.openOf(d)
    return end ? t < at && at <= until : t <= at && at < until
  })
}

/** Is a bar the first of its day of trading? */
function isFirstBar (rt: Runtime): boolean {
  const { hours } = rt.market
  // Without the hours, a day starts with its first bar.
  return atEdge(rt, hours, false) || (!hours.given && rt.bar > 0 && rt.tradingDay() !== rt.tradingDay(rt.bar - 1))
}

/** Is a bar the last of its day of trading? */
function isLastBar (rt: Runtime): boolean {
  const { hours } = rt.market
  return atEdge(rt, hours, true) || (!hours.given && !rt.isLast && rt.tradingDay() !== rt.tradingDay(rt.bar + 1))
}

/** The regular hours of a symbol whose bars also cover the time before and after them. */
function regularHours (rt: Runtime): Hours | null {
  const { symbol, timezone } = rt.market
  return typeof symbol?.regularSession === 'string' && symbol.regularSession !== symbol.session ? hoursOf(symbol.regularSession, timezone) : null
}

/** Is a bar before (-1), in (0) or after (1) the regular hours? */
function sideOfRegular (rt: Runtime): -1 | 0 | 1 {
  const hours = regularHours(rt)
  if (hours === null) return 0
  const t = rt.bars.time[rt.bar]
  const spans = [...hours.on(hours.dayAt(t)), ...hours.on(hours.dayAt(t) + 1)]
  if (spans.some(([open, close]) => open <= t && t < close)) return 0
  const today = hours.on(rt.tradingDay())
  return today.length > 0 && t < today[0][0] ? -1 : 1
}

/** Constants whose value is their own name. */
const ENUMS = `
shape.xcross shape.cross shape.circle shape.triangleup shape.triangledown shape.flag shape.arrowup shape.arrowdown
shape.square shape.diamond shape.labelup shape.labeldown
location.abovebar location.belowbar location.top location.bottom location.absolute
plot.style_line plot.style_linebr plot.style_stepline plot.style_stepline_diamond plot.style_steplinebr plot.style_histogram
plot.style_columns plot.style_area plot.style_areabr plot.style_cross plot.style_circles
tile.format.price tile.format.volume tile.format.percent tile.format.date tile.format.time tile.format.datetime
plot.linestyle_solid plot.linestyle_dashed plot.linestyle_dotted
hline.style_solid hline.style_dashed hline.style_dotted
line.style_solid line.style_dashed line.style_dotted line.style_arrow_left line.style_arrow_right line.style_arrow_both
label.style_none label.style_xcross label.style_cross label.style_triangleup label.style_triangledown label.style_flag
label.style_circle label.style_arrowup label.style_arrowdown label.style_label_up label.style_label_down label.style_label_left
label.style_label_right label.style_label_lower_left label.style_label_lower_right label.style_label_upper_left
label.style_label_upper_right label.style_label_center label.style_square label.style_diamond label.style_text_outline
extend.none extend.left extend.right extend.both
xloc.bar_index xloc.bar_time yloc.price yloc.abovebar yloc.belowbar
text.align_left text.align_center text.align_right text.align_top text.align_bottom text.wrap_auto text.wrap_none
font.family_default font.family_monospace
format.inherit format.price format.volume format.percent format.mintick
order.ascending order.descending
barmerge.gaps_on barmerge.gaps_off barmerge.lookahead_on barmerge.lookahead_off
alert.freq_all alert.freq_once_per_bar alert.freq_once_per_bar_close
scale.left scale.right scale.none
adjustment.none adjustment.splits adjustment.dividends
backadjustment.on backadjustment.off backadjustment.inherit settlement_as_close.on settlement_as_close.off settlement_as_close.inherit
earnings.actual earnings.estimate earnings.standardized dividends.gross dividends.net splits.numerator splits.denominator
`.trim().split(/\s+/)

/** Constants that scripts also write as plain text, such as "top_right": their value is the last part of the name. */
const TEXTS: Record<string, string> = {
  size: 'auto tiny small normal large huge',
  position: 'top_left top_center top_right middle_left middle_center middle_right bottom_left bottom_center bottom_right',
  session: 'regular extended',
  currency: `NONE AED ARS AUD BDT BHD BRL BTC CAD CHF CLP CNY COP CZK DKK EGP ETH EUR GBP HKD HUF IDR ILS INR ISK JPY KES KRW KWD LKR MAD
    MXN MYR NGN NOK NZD PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD THB TND TRY TWD USD USDT VES VND ZAR`
}

export const constants: Record<string, Value> = {
  ...Object.fromEntries(ENUMS.map(name => [name, name])),
  ...Object.fromEntries(Object.entries(TEXTS).flatMap(([ns, names]) => names.split(/\s+/).map(name => [`${ns}.${name}`, name]))),
  'text.format_none': 0,
  'text.format_bold': 1,
  'text.format_italic': 2,
  'aggressor.buy': 1,
  'aggressor.sell': 2,
  'display.none': 0,
  'display.pane': 1,
  'display.data_window': 2,
  'display.price_scale': 4,
  'display.status_line': 8,
  'display.pine_screener': 16,
  'display.all': 31,
  ...Object.fromEntries(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map((d, i) => [`dayofweek.${d}`, i + 1])),
  'color.aqua': '#00BCD4FF',
  'color.black': '#363A45FF',
  'color.blue': '#2962FFFF',
  'color.fuchsia': '#E040FBFF',
  'color.gray': '#787B86FF',
  'color.green': '#4CAF50FF',
  'color.lime': '#00E676FF',
  'color.maroon': '#880E4FFF',
  'color.navy': '#311B92FF',
  'color.olive': '#808000FF',
  'color.orange': '#FF9800FF',
  'color.purple': '#9C27B0FF',
  'color.red': '#FF5252FF',
  'color.silver': '#B2B5BEFF',
  'color.teal': '#00897BFF',
  'color.white': '#FFFFFFFF',
  'color.yellow': '#FFEB3BFF'
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

const angle = (f: (v: number) => number) => def('angle', (_, [v]) => f(v))
const math1 = (f: (v: number) => number) => def('number', (_, [v]) => f(v))

/** Casts such as `line(na)`: the value itself, which must already be of that type. */
const cast = (name: string) => def('x', (_, [x]) => {
  if (!isNa(x) && namespaceOf(x) !== name) throw new PineError(`This value is not a ${name}`)
  return x
})

/** An na text is an empty one. */
const textOf = (v: Value): string => isNa(v) ? '' : v
const str1 = (f: (s: string) => Value) => def('source', (_, [s]) => f(textOf(s)))
const str2 = (params: string, f: (a: string, b: string) => Value) => def(params, (_, [a, b]) => f(textOf(a), textOf(b)))
const whole = (v: Value, fallback: number): number => isNa(v) ? fallback : Math.trunc(v)

/** The random numbers of Java, so a seed gives the same ones as in TradingView. */
const randomStep = (state: number): number => Number(BigInt.asUintN(48, BigInt(state) * 25_214_903_917n + 11n))

export const core: Builtins = {
  na: def('x', (_, [x]) => isNa(x) || x === '' || (x instanceof Drawing && x.deleted)),
  nz: def('source, replacement?', (_, [v, r]) => !isNa(v) ? v : r !== undefined ? r : 0),
  int: def('x', (_, [x]) => typeof x === 'boolean' ? Number(x) : Math.trunc(x)),
  float: def('x', (_, [x]) => Number(x)),
  bool: def('x', (_, [x]) => isTrue(x)),
  string: def('x', (rt, [x]) => isNa(x) ? '' : toText(rt, x)),
  color: def('x', (_, [x]) => x),
  line: cast('line'),
  label: cast('label'),
  box: cast('box'),
  table: cast('table'),
  linefill: cast('linefill'),
  polyline: cast('polyline'),
  max_bars_back: def('var, num', () => NA),
  'runtime.error': def('message', (rt, [message]) => { throw new PineError(toText(rt, message)) }),
  'log.info': def('message, ...args', (rt, [m, ...args]) => { log(rt, 'info', m, args) }),
  'log.warning': def('message, ...args', (rt, [m, ...args]) => { log(rt, 'warn', m, args) }),
  'log.error': def('message, ...args', (rt, [m, ...args]) => { log(rt, 'error', m, args) }),

  'math.abs': math1(Math.abs),
  'math.acos': angle(Math.acos),
  'math.asin': angle(Math.asin),
  'math.atan': angle(Math.atan),
  'math.ceil': math1(Math.ceil),
  'math.cos': angle(Math.cos),
  'math.exp': math1(Math.exp),
  'math.floor': math1(Math.floor),
  'math.log': math1(Math.log),
  'math.log10': math1(Math.log10),
  'math.sign': math1(Math.sign),
  'math.sin': angle(Math.sin),
  'math.sqrt': math1(Math.sqrt),
  'math.tan': angle(Math.tan),
  'math.todegrees': def('radians', (_, [v]) => v * 180 / Math.PI),
  'math.toradians': def('degrees', (_, [v]) => v * Math.PI / 180),
  'math.max': def('number0, number1, ...numbers', (_, args) => Math.max(...args as number[])),
  'math.min': def('number0, number1, ...numbers', (_, args) => Math.min(...args as number[])),
  'math.avg': def('number0, number1, ...numbers', (_, args) => average(args as number[])),
  'math.pow': def('base, exponent', (_, [a, b]) => power(a, b)),
  'math.round': def('number, precision?', (_, [v, p]) => round(v, p)),
  'math.round_to_mintick': def('number', (rt, [v]) => roundToTick(rt, v)),
  'math.random': def('min?, max?, seed?', (_, [min = 0, max = 1, seed], s) => {
    s.seed ??= Number(BigInt.asUintN(48, BigInt(whole(seed, Math.floor(Math.random() * 2 ** 48))) ^ 25_214_903_917n))
    const high = randomStep(s.seed)
    s.seed = randomStep(high)
    return min + (Math.floor(high / 2 ** 22) * 2 ** 27 + Math.floor(s.seed / 2 ** 21)) / 2 ** 53 * (max - min)
  }, () => ({ seed: null })),

  'color.new': def('color, transp', (_, [c, t]) => withTransparency(c, t)),
  'color.rgb': def('red, green, blue, transp?', (_, [r, g, b, t = 0]) => `#${[r, g, b].map(c => byte(whole(c, 0))).join('')}${alphaOf(isNa(t) ? 100 : t)}`),
  'color.r': def('color', (_, [c]) => isNa(c) ? 0 : channel(c, 0)),
  'color.g': def('color', (_, [c]) => isNa(c) ? 0 : channel(c, 1)),
  'color.b': def('color', (_, [c]) => isNa(c) ? 0 : channel(c, 2)),
  'color.t': def('color', (_, [c]) => isNa(c) ? 100 : transparencyOf(c)),
  'color.from_gradient': def('value, bottom_value, top_value, bottom_color, top_color', (_, [v, lo, hi, a, b]) => gradient(v, lo, hi, a, b)),

  'str.tostring': def('value, format?', (rt, [v, f]) => toText(rt, v, f)),
  'str.tonumber': def('string', (_, [s]) => typeof s === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(s) ? Number(s) : NA),
  'str.format': def('formatString, ...args', (rt, [f, ...args]) => formatMessage(rt, textOf(f), args)),
  'str.format_time': def('time, format?, timezone?', (rt, [t, f, tz]) => formatTime(whole(t, 0), textOf(f) || "yyyy-MM-dd'T'HH:mm:ssZ", textOf(tz) || rt.market.timezone)),
  'str.length': str1(s => s.length),
  'str.lower': str1(s => s.toLowerCase()),
  'str.upper': str1(s => s.toUpperCase()),
  'str.trim': str1(s => s.trim()),
  'str.contains': str2('source, str', (a, b) => a.includes(b)),
  'str.startswith': str2('source, str', (a, b) => a.startsWith(b)),
  'str.endswith': str2('source, str', (a, b) => a.endsWith(b)),
  'str.pos': str2('source, str', (a, b) => a.includes(b) ? a.indexOf(b) : NA),
  'str.match': str2('source, regex', (a, b) => pattern(b).exec(a)?.[0] ?? ''),
  'str.split': str2('string, separator', (a, b) => new PineArray(a === '' ? [''] : a.split(b))),
  'str.repeat': def('source, repeat, separator?', (_, [s, n, sep]) => new Array<string>(Math.max(0, whole(n, 0))).fill(textOf(s)).join(textOf(sep))),
  'str.substring': def('source, begin_pos, end_pos?', (_, [source, begin, end]) => {
    const s = textOf(source)
    const from = whole(begin, 0)
    const to = whole(end, s.length)
    if (from < 0) throw new PineError('str.substring() cannot begin before the text')
    if (to < from && !isNa(end)) throw new PineError('str.substring() cannot end before it begins')
    return s.slice(from, to)
  }),
  // No target is every place in the text: before, between and after the characters.
  'str.replace_all': def('source, target, replacement', (_, [s, a, b]) => textOf(s).replaceAll(textOf(a), () => textOf(b))),
  'str.replace': def('source, target, replacement, occurrence?', (_, [source, a, b, occurrence]) => {
    const s = textOf(source)
    const target = textOf(a)
    const n = whole(occurrence, 0)
    // No target is a place in the text.
    let at = target === '' ? Math.min(n, s.length) : -1
    for (let i = 0; target !== '' && i <= n; i++) {
      at = s.indexOf(target, at + 1)
      if (at < 0) return s
    }
    return s.slice(0, at) + textOf(b) + s.slice(at + target.length)
  }),

  ...Object.fromEntries(Object.entries(CALENDAR).map(([name, read]) => [name, calendar(read)])),
  time: def('timeframe?, session?, timezone?, bars_back?, timeframe_bars_back?', (rt, args) => barTime(rt, args, false)),
  time_close: def('timeframe?, session?, timezone?, bars_back?, timeframe_bars_back?', (rt, args) => barTime(rt, args, true)),
  timestamp: def(['dateString', 'year, month, day, hour?, minute?, second?', 'timezone, year, month, day, hour?, minute?, second?'], (rt, args) => {
    if (args.length === 1) return parseDate(textOf(args[0]))
    const [tz, ...parts] = typeof args[0] === 'string' ? args : [rt.market.timezone, ...args]
    const [y, m, d, h, min, s] = [0, 1, 2, 3, 4, 5].map(i => whole(parts[i], 0))
    return fromLocal(daysTo(y, m, d) * DAY + ((h * 60 + min) * 60 + s) * 1000, tz === '' ? rt.market.timezone : tz)
  }),
  'timeframe.in_seconds': def('timeframe?', (rt, [tf]) => timeframeSeconds(timeframeArg(rt, tf))),
  'timeframe.from_seconds': def('seconds', (_, [s]) => {
    if (s < 60) return `${Math.max(1, Math.ceil(s))}S`
    if (s <= 86_400 - 60) return String(Math.ceil(s / 60))
    if (s < 604_800) return formatTimeframe({ unit: 'D', n: Math.ceil(s / 86_400) })
    if (s < 2_628_003) return formatTimeframe({ unit: 'W', n: Math.ceil(s / 604_800) })
    return formatTimeframe({ unit: 'M', n: Math.ceil(s / 2_628_003) })
  }),
  'timeframe.change': def('timeframe?', (rt, [tf], s) => {
    const start = rt.startOf(rt.bar, timeframeArg(rt, tf))
    const changed = !isNa(s.start) && s.start !== start
    s.start = start
    return changed
  }, () => ({ start: NA })),

  'ticker.new': def('prefix, ticker, session?, adjustment?, backadjustment?, settlement_as_close?', (_, [prefix, ticker]) => isNa(prefix) || prefix === '' ? ticker : `${prefix}:${ticker}`),
  'ticker.modify': def('tickerid, session?, adjustment?, backadjustment?, settlement_as_close?', (_, [id]) => id),
  'ticker.standard': def('symbol?', (rt, [id = tickerId(rt)]) => plainTicker(id)),
  'ticker.inherit': def('from_tickerid, symbol', (_, [from, id]) => String(from).slice(0, String(from).length - plainTicker(from).length) + plainTicker(id)),
  'ticker.heikinashi': def('symbol', (_, [id]) => `heikinashi#${id}`),
  'ticker.renko': def('symbol, style?, param?, request_wicks?, source?', (_, [id, style = 'ATR', param = 14, wicks = false, source = 'Close']) => `renko(${style},${param},${wicks},${source})#${id}`),
  'ticker.linebreak': def('symbol, number_of_lines?', (_, [id, lines = 3]) => `linebreak(${lines})#${id}`),
  'ticker.kagi': def(['symbol, reversal', 'symbol, param, style'], (_, [id, param = 14, style]) =>
    typeof param === 'string' ? `kagi(${param},${isNa(style) ? 14 : style})#${id}` : `kagi(${style ?? 'Traditional'},${param})#${id}`),
  'ticker.pointfigure': def('symbol, source?, style?, param?, reversal?', (_, [id, source = 'hl', style = 'ATR', param = 14, reversal = 3]) => `pointfigure(${source},${style},${param},${reversal})#${id}`),
  'syminfo.prefix': def('symbol', (_, [id]) => { const t = plainTicker(id); return t.includes(':') ? t.slice(0, t.indexOf(':')) : '' }),
  'syminfo.ticker': def('symbol', (_, [id]) => { const t = plainTicker(id); return t.slice(t.indexOf(':') + 1) }),

  'chart.point.new': def('time, index, price', (_, [time, index, price]) => point(time, index, price)),
  'chart.point.from_index': def('index, price', (_, [index, price]) => point(NA, index, price)),
  'chart.point.from_time': def('time, price', (_, [time, price]) => point(time, NA, price)),
  'chart.point.now': def('price?', (rt, [price = rt.bars.close[rt.bar]]) => point(rt.bars.time[rt.bar], rt.bar, price)),
  'chart.point.copy': def('id', (_, [id]) => (id as PineObject).copy())
}

const patterns = new Map<string, RegExp>()

/** A regular expression as Java writes it. */
function pattern (source: string): RegExp {
  let regex = patterns.get(source)
  if (regex === undefined) {
    try {
      regex = new RegExp(source.replace(/\\([\s\S])/g, (all, c: string) => c === 'z' || c === 'Z' ? '$' : c === 'A' ? '^' : all))
    } catch {
      throw new PineError(`'${source}' is not a regular expression`)
    }
    patterns.set(source, regex)
  }
  return regex
}

function point (time: Value, index: Value, price: Value): PineObject {
  return new PineObject('chart.point', { time, index, price })
}

function log (rt: Runtime, level: 'info' | 'warn' | 'error', message: Value, args: Value[]): Value {
  if (!rt.quiet && rt.context === null) console[level](`[Pine] ${typeof message === 'string' && args.length > 0 ? formatMessage(rt, message, args) : toText(rt, message)}`)
  return NA
}

