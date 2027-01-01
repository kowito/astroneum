import { nameSymbol, type Runtime } from '../runtime'
import { barEnd, barStart, formatTime, formatTimeframe, fromLocal, inSession, isoWeek, local, parseTimeframe, timeframeSeconds, type Timeframe } from '../time'
import { Drawing, EnumValue, NA, PineArray, PineError, PineMap, PineMatrix, PineObject, isNa, namespaceOf, type Value } from '../values'
import { def, type Builtins } from './define'
import { isTrue } from './ta'

// ---------------------------------------------------------------------------
// Symbol
// ---------------------------------------------------------------------------

export function pricePrecision (rt: Runtime): number {
  return rt.market.symbol?.pricePrecision ?? 2
}

export function minTick (rt: Runtime): number {
  return Number((10 ** -pricePrecision(rt)).toFixed(pricePrecision(rt)))
}

export function tickerId (rt: Runtime): string {
  return nameSymbol(rt.market.symbol).id
}

const text = (v: unknown): string => typeof v === 'string' ? v : ''

/** Smallest quantity of the symbol that can be traded. Without a word from the datafeed, shares are whole and coins are not. */
export function minQty (rt: Runtime): number {
  const { symbol } = rt.market
  const own: unknown = symbol?.minContract
  if (typeof own === 'number' && own > 0) return own
  const digits = symbol?.volumePrecision ?? (/stock|equity|fund|index|future/i.test(symbol?.type ?? symbol?.market ?? '') ? 0 : 6)
  return Number((10 ** -digits).toFixed(digits))
}

/** Something a datafeed can say about a symbol, under the name Pine has for it or in camel case. */
const about = (key: string, fallback: Value) => (rt: Runtime): Value => {
  const symbol = rt.market.symbol as Record<string, unknown> | null
  return symbol?.[key] ?? symbol?.[key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())] ?? fallback
}
const facts = (names: string, fallback: Value): Array<[string, (rt: Runtime) => Value]> => names.trim().split(/\s+/).map(name => [`syminfo.${name}`, about(name, fallback)])

/** A symbol without the modifiers that `ticker.*` functions put in front. */
const plainTicker = (id: Value): string => String(id).replace(/^.*#/, '')

// ---------------------------------------------------------------------------
// Numbers as text
// ---------------------------------------------------------------------------

function grouped (digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Format with a pattern like '#.##', '0.000', '#,###.00' or '#.#%'. */
export function formatNumber (v: number, pattern: string): string {
  const m = /[#0,]*(?:\.[#0]*)?/.exec(pattern.replace(/^[^#0.]*/, ''))
  const body = m?.[0] ?? ''
  const at = pattern.indexOf(body)
  const prefix = pattern.slice(0, at)
  const suffix = pattern.slice(at + body.length)
  const [whole, fraction = ''] = body.split('.')
  const min = (fraction.match(/0/g) ?? []).length
  let digits = Math.abs(suffix.includes('%') ? v * 100 : v).toFixed(Math.min(fraction.length, 100))
  let [int, frac = ''] = digits.split('.')
  while (frac.length > min && frac.endsWith('0')) frac = frac.slice(0, -1)
  int = int.padStart((whole.match(/0/g) ?? []).length, '0')
  if (whole.includes(',')) int = grouped(int)
  digits = frac === '' ? int : `${int}.${frac}`
  return `${v < 0 && /[1-9]/.test(digits) ? '-' : ''}${prefix}${digits}${suffix}`
}

function shortVolume (v: number): string {
  const [size, unit] = Math.abs(v) >= 1e12 ? [1e12, 'T'] : Math.abs(v) >= 1e9 ? [1e9, 'B'] : Math.abs(v) >= 1e6 ? [1e6, 'M'] : Math.abs(v) >= 1e3 ? [1e3, 'K'] : [1, '']
  return formatNumber(v / size, '#.###') + unit
}

function roundToTick (rt: Runtime, v: number): number {
  return Number((Math.round(v / minTick(rt)) * minTick(rt)).toFixed(pricePrecision(rt)))
}

export function toText (rt: Runtime, v: Value, format = '#.##########'): string {
  if (typeof v === 'string') return v
  if (isNa(v)) return 'NaN'
  if (typeof v === 'boolean') return String(v)
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return String(v)
    switch (format) {
      case 'format.mintick': return roundToTick(rt, v).toFixed(pricePrecision(rt))
      case 'format.percent': return formatNumber(v, '0.00') + '%'
      case 'format.volume': return shortVolume(v)
      case 'format.price': case 'format.inherit': return formatNumber(v, '#.##########')
    }
    return formatNumber(v, format)
  }
  if (v instanceof EnumValue) return v.title
  if (v instanceof PineArray) return `[${v.a.map(x => toText(rt, x, format)).join(', ')}]`
  if (v instanceof PineMatrix) return v.rows.map(r => `[${r.map(x => toText(rt, x, format)).join(', ')}]`).join('\n')
  if (v instanceof PineMap) return `{${Array.from(v.m, ([k, x]) => `${toText(rt, k)}: ${toText(rt, x, format)}`).join(', ')}}`
  throw new PineError('This value cannot be turned into text')
}

/** The `{0,number,#.##}` placeholders of `str.format`. */
function formatMessage (rt: Runtime, pattern: string, args: Value[]): string {
  return pattern.replace(/'([^']*)'|\{\s*(\d+)\s*(?:,\s*(\w+)\s*(?:,\s*([^}]*))?)?\}/g, (_all, quoted: string | undefined, index: string, kind?: string, style?: string) => {
    if (quoted !== undefined) return quoted === '' ? "'" : quoted
    const v: Value = args[Number(index)]
    if (typeof v === 'number' && !isNa(v)) {
      if (kind === 'date' || kind === 'time') return formatTime(v, style ?? (kind === 'date' ? 'yyyy-MM-dd' : 'HH:mm:ss'), rt.market.timezone)
      switch (style) {
        case undefined: return formatNumber(v, '#,###.###')
        case 'integer': return formatNumber(v, '#,###')
        case 'percent': return formatNumber(v, '#,###%')
        case 'currency': return formatNumber(v, '$#,##0.00')
      }
      return formatNumber(v, style)
    }
    return v === undefined ? `{${index}}` : toText(rt, v)
  })
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const byte = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase()
export const channel = (color: string, i: number): number => parseInt(color.slice(1 + 2 * i, 3 + 2 * i), 16)
const alphaOf = (transp: number): string => byte((100 - Math.max(0, Math.min(100, transp))) / 100 * 255)

/** The same color with a transparency of 0 (solid) to 100 (invisible). */
export function withTransparency (color: Value, transp: Value): Value {
  return isNa(color) || isNa(transp) ? color : color.slice(0, 7) + alphaOf(transp)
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

const transparencyOf = (color: string): number => Math.round(100 - channel(color, 3) / 255 * 100)

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

const timeframeArg = (rt: Runtime, v: Value): Timeframe => isNa(v) || v === '' ? rt.market.timeframe : parseTimeframe(v)

function barTime (rt: Runtime, args: Value[], close: boolean): number {
  // The time zone can be left out: `time(timeframe, session, bars_back)`.
  const [tf, session, tz = rt.market.timezone, back = 0, tfBack = 0] = typeof args[2] === 'number' && !isNa(args[2]) ? [args[0], args[1], undefined, args[2], args[3]] : args
  const { time } = rt.bars
  const own = rt.market.timeframe
  let t = time[Math.min(rt.bar, rt.bar - back)]
  if (t === undefined) return NA
  // Bars that are still to come are expected one after the other.
  for (let i = 0; i < -back; i++) t = barEnd(t, own, rt.market.timezone)
  // Sessions used to be for weekdays only.
  const days = rt.version < 5 && !isNa(session) && session !== '' && !session.includes(':') ? ':23456' : ''
  if (!isNa(session) && session !== '' && !inSession(t, session + days, tz)) return NA
  const timeframe = timeframeArg(rt, tf)
  let start = timeframe.unit === own.unit && timeframe.n === own.n ? t : barStart(t, timeframe, rt.market.timezone)
  for (let i = 0; i < tfBack; i++) start = barStart(start - 1, timeframe, rt.market.timezone)
  for (let i = 0; i < -tfBack; i++) start = barEnd(start, timeframe, rt.market.timezone)
  return close ? barEnd(start, timeframe, rt.market.timezone) : start
}

function parseDate (v: string): number {
  // ISO and RFC dates without a zone are in UTC (GMT+0), as in Pine.
  const t = Date.parse(/(Z|GMT|UTC|[+-]\d{2}:?\d{2})\s*$/i.test(v) ? v : `${v}${/^\d{4}-\d{2}-\d{2}T/.test(v) ? 'Z' : /^\d{4}-\d{2}-\d{2}$/.test(v) ? '' : ' UTC'}`)
  if (isNa(t)) throw new PineError(`'${v}' is not a date`)
  return t
}

const calendar = (read: (d: Date) => number) => def('time, timezone?', (rt, [t, tz = rt.market.timezone]) => isNa(t) ? NA : read(local(t, tz)))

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
  time_tradingday: (rt, i) => {
    if (i < 0) return NA
    const d = local(rt.bars.time[i], rt.market.timezone)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  },
  hl2: ({ bars: b }, i) => (b.high[i] + b.low[i]) / 2,
  hlc3: ({ bars: b }, i) => (b.high[i] + b.low[i] + b.close[i]) / 3,
  ohlc4: ({ bars: b }, i) => (b.open[i] + b.high[i] + b.low[i] + b.close[i]) / 4,
  hlcc4: ({ bars: b }, i) => (b.high[i] + b.low[i] + 2 * b.close[i]) / 4,
  bar_index: (_, i) => i < 0 ? NA : i,
  ...Object.fromEntries(Object.entries(CALENDAR).map(([name, read]) => [
    name, (rt: Runtime, i: number) => i < 0 ? NA : read(local(rt.bars.time[i], rt.market.timezone))
  ]))
}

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
  'syminfo.main_tickerid': tickerId,
  'syminfo.root': rt => nameSymbol(rt.market.symbol).ticker,
  'syminfo.prefix': rt => nameSymbol(rt.market.symbol).prefix,
  'syminfo.description': rt => rt.market.symbol?.name ?? nameSymbol(rt.market.symbol).ticker,
  'syminfo.currency': rt => (rt.market.symbol?.priceCurrency ?? '').toUpperCase(),
  'syminfo.basecurrency': rt => text(rt.market.symbol?.baseCurrency),
  'syminfo.type': rt => rt.market.symbol?.type ?? rt.market.symbol?.market ?? '',
  'syminfo.timezone': rt => rt.market.timezone,
  'syminfo.session': () => 'regular',
  'syminfo.mintick': minTick,
  'syminfo.minmove': () => 1,
  'syminfo.pricescale': rt => 10 ** pricePrecision(rt),
  'syminfo.pointvalue': about('pointvalue', 1),
  'syminfo.mincontract': minQty,
  ...Object.fromEntries([
    ...facts('country industry sector isin current_contract', ''),
    ...facts(`employees shareholders expiration_date shares_outstanding_float shares_outstanding_total
      recommendations_buy recommendations_buy_strong recommendations_date recommendations_hold recommendations_sell recommendations_sell_strong recommendations_total
      target_price_average target_price_date target_price_estimates target_price_high target_price_low target_price_median`, NA)
  ]),
  // Quotes and events a chart's datafeed does not have.
  bid: () => NA,
  ask: () => NA,
  aggressor_side: () => NA,
  'dividends.future_amount': () => NA,
  'dividends.future_ex_date': () => NA,
  'dividends.future_pay_date': () => NA,
  'earnings.future_eps': () => NA,
  'earnings.future_period_end_time': () => NA,
  'earnings.future_revenue': () => NA,
  'earnings.future_time': () => NA,
  'syminfo.volumetype': () => 'base',
  'session.ismarket': () => true,
  'session.ispremarket': () => false,
  'session.ispostmarket': () => false,
  'session.isfirstbar': rt => firstOfDay(rt, rt.bar),
  'session.isfirstbar_regular': rt => firstOfDay(rt, rt.bar),
  'session.islastbar': rt => firstOfDay(rt, rt.bar + 1),
  'session.islastbar_regular': rt => firstOfDay(rt, rt.bar + 1),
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
  'chart.is_standard': () => true,
  'chart.is_heikinashi': () => false,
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

function firstOfDay (rt: Runtime, i: number): boolean {
  const { time } = rt.bars
  if (i >= rt.n) return false
  const day = (t: number): number => barStart(t, { unit: 'D', n: 1 }, rt.market.timezone)
  return i === 0 || day(time[i]) !== day(time[i - 1])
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

const str1 = (f: (s: string) => Value) => def('source', (_, [s]) => isNa(s) ? NA : f(s))
const str2 = (params: string, f: (a: string, b: string) => Value) => def(params, (_, [a, b]) => isNa(a) || isNa(b) ? NA : f(a, b))

export const core: Builtins = {
  na: def('x', (_, [x]) => isNa(x) || (x instanceof Drawing && x.deleted)),
  nz: def('source, replacement?', (_, [v, r]) => !isNa(v) ? v : r !== undefined ? r : 0),
  int: def('x', (_, [x]) => typeof x === 'boolean' ? Number(x) : Math.trunc(x)),
  float: def('x', (_, [x]) => Number(x)),
  bool: def('x', (_, [x]) => isTrue(x)),
  string: def('x', (rt, [x]) => isNa(x) ? NA : toText(rt, x)),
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
  'math.log': math1(v => v <= 0 ? NA : Math.log(v)),
  'math.log10': math1(v => v <= 0 ? NA : Math.log10(v)),
  'math.sign': math1(Math.sign),
  'math.sin': angle(Math.sin),
  'math.sqrt': math1(Math.sqrt),
  'math.tan': angle(Math.tan),
  'math.todegrees': def('radians', (_, [v]) => v * 180 / Math.PI),
  'math.toradians': def('degrees', (_, [v]) => v * Math.PI / 180),
  'math.max': def('number0, number1, ...numbers', (_, args) => Math.max(...args as number[])),
  'math.min': def('number0, number1, ...numbers', (_, args) => Math.min(...args as number[])),
  'math.avg': def('number0, number1, ...numbers', (_, args) => (args as number[]).reduce((a, b) => a + b, 0) / args.length),
  'math.pow': def('base, exponent', (_, [a, b]) => a ** b),
  'math.round': def('number, precision?', (_, [v, p = 0]) => Math.round(v * 10 ** p) / 10 ** p),
  'math.round_to_mintick': def('number', (rt, [v]) => isNa(v) ? NA : roundToTick(rt, v)),
  'math.random': def('min?, max?, seed?', (_, [min = 0, max = 1, seed], s) => {
    if (s.seed === null) s.seed = seed ?? Math.floor(Math.random() * 2 ** 32)
    s.seed = (s.seed + 0x6D2B79F5) | 0
    let t = Math.imul(s.seed ^ (s.seed >>> 15), 1 | s.seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return min + ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 * (max - min)
  }, () => ({ seed: null })),

  'color.new': def('color, transp', (_, [c, t]) => withTransparency(c, t)),
  'color.rgb': def('red, green, blue, transp?', (_, [r, g, b, t = 0]) => isNa(r) || isNa(g) || isNa(b) ? NA : `#${byte(r)}${byte(g)}${byte(b)}${alphaOf(isNa(t) ? 0 : t)}`),
  'color.r': def('color', (_, [c]) => isNa(c) ? NA : channel(c, 0)),
  'color.g': def('color', (_, [c]) => isNa(c) ? NA : channel(c, 1)),
  'color.b': def('color', (_, [c]) => isNa(c) ? NA : channel(c, 2)),
  'color.t': def('color', (_, [c]) => isNa(c) ? NA : transparencyOf(c)),
  'color.from_gradient': def('value, bottom_value, top_value, bottom_color, top_color', (_, [v, lo, hi, a, b]) => {
    if (isNa(v) || isNa(lo) || isNa(hi) || isNa(a) || isNa(b)) return NA
    const at = hi === lo ? (v >= hi ? 1 : 0) : Math.max(0, Math.min(1, (v - lo) / (hi - lo)))
    return '#' + [0, 1, 2, 3].map(i => byte(channel(a, i) + (channel(b, i) - channel(a, i)) * at)).join('')
  }),

  'str.tostring': def('value, format?', (rt, [v, f]) => toText(rt, v, f)),
  'str.tonumber': def('string', (_, [s]) => typeof s === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(s) ? Number(s) : NA),
  'str.format': def('formatString, ...args', (rt, [f, ...args]) => formatMessage(rt, f, args)),
  'str.format_time': def('time, format?, timezone?', (rt, [t, f = "yyyy-MM-dd'T'HH:mm:ssZ", tz = rt.market.timezone]) => isNa(t) ? 'NaN' : formatTime(t, f, tz)),
  'str.length': def('string', (_, [s]) => isNa(s) ? 0 : s.length),
  'str.lower': str1(s => s.toLowerCase()),
  'str.upper': str1(s => s.toUpperCase()),
  'str.trim': str1(s => s.trim()),
  'str.contains': str2('source, str', (a, b) => a.includes(b)),
  'str.startswith': str2('source, str', (a, b) => a.startsWith(b)),
  'str.endswith': str2('source, str', (a, b) => a.endsWith(b)),
  'str.pos': str2('source, str', (a, b) => a.includes(b) ? a.indexOf(b) : NA),
  'str.match': str2('source, regex', (a, b) => new RegExp(b).exec(a)?.[0] ?? ''),
  'str.split': str2('string, separator', (a, b) => new PineArray(a.split(b))),
  'str.repeat': def('source, repeat, separator?', (_, [s, n, sep = '']) => isNa(s) ? NA : new Array<string>(Math.max(0, n)).fill(s).join(sep)),
  'str.substring': def('source, begin_pos, end_pos?', (_, [s, a, b]) => isNa(s) ? NA : s.substring(a, b)),
  'str.replace_all': def('source, target, replacement', (_, [s, a, b]) => isNa(s) ? NA : (s as string).split(a).join(b)),
  'str.replace': def('source, target, replacement, occurrence?', (_, [s, a, b, n = 0]) => {
    if (isNa(s)) return NA
    let at = -1
    for (let i = 0; i <= n; i++) {
      at = (s as string).indexOf(a, at + 1)
      if (at < 0) return s
    }
    return s.slice(0, at) + b + s.slice(at + a.length)
  }),

  ...Object.fromEntries(Object.entries(CALENDAR).map(([name, read]) => [name, calendar(read)])),
  time: def('timeframe, session?, timezone?, bars_back?, timeframe_bars_back?', (rt, args) => barTime(rt, args, false)),
  time_close: def('timeframe, session?, timezone?, bars_back?, timeframe_bars_back?', (rt, args) => barTime(rt, args, true)),
  timestamp: def(['dateString', 'year, month, day, hour?, minute?, second?', 'timezone, year, month, day, hour?, minute?, second?'], (rt, args) => {
    if (args.length === 1) return parseDate(args[0])
    const [tz, y, m, d, h = 0, min = 0, s = 0] = typeof args[0] === 'string' ? args : [rt.market.timezone, ...args]
    return fromLocal(Date.UTC(y, m - 1, d, h, min, s), tz)
  }),
  'timeframe.in_seconds': def('timeframe?', (rt, [tf]) => timeframeSeconds(timeframeArg(rt, tf))),
  'timeframe.from_seconds': def('seconds', (_, [s]) => {
    if (s < 60) return `${Math.max(1, Math.ceil(s))}S`
    if (s <= 86_400 - 60) return String(Math.ceil(s / 60))
    if (s < 604_800) return formatTimeframe({ unit: 'D', n: Math.ceil(s / 86_400) })
    if (s < 2_628_003) return formatTimeframe({ unit: 'W', n: Math.ceil(s / 604_800) })
    return formatTimeframe({ unit: 'M', n: Math.ceil(s / 2_628_003) })
  }),
  'timeframe.change': def('timeframe', (rt, [tf], s) => {
    const start = barStart(rt.bars.time[rt.bar], timeframeArg(rt, tf), rt.market.timezone)
    const changed = !isNa(s.start) && s.start !== start
    s.start = start
    return changed
  }, () => ({ start: NA })),

  'ticker.new': def('prefix, ticker, session?, adjustment?, backadjustment?, settlement_as_close?', (_, [prefix, ticker]) => isNa(prefix) || prefix === '' ? ticker : `${prefix}:${ticker}`),
  'ticker.modify': def('tickerid, session?, adjustment?, backadjustment?, settlement_as_close?', (_, [id]) => id),
  'ticker.standard': def('symbol?', (rt, [id]) => id === undefined ? tickerId(rt) : plainTicker(id)),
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

function point (time: Value, index: Value, price: Value): PineObject {
  return new PineObject('chart.point', { time, index, price })
}

function log (rt: Runtime, level: 'info' | 'warn' | 'error', message: Value, args: Value[]): Value {
  if (!rt.quiet && rt.context === null) console[level](`[Pine] ${typeof message === 'string' && args.length > 0 ? formatMessage(rt, message, args) : toText(rt, message)}`)
  return NA
}

/** Every bar's values of a source, for `input.source`. */
export const SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume']

