import type { Runtime } from '../runtime'
import { formatTimeframe } from '../time'
import { NA, PineArray, PineError, PineObject, isNa, type Value } from '../values'
import { minTick, plainTicker, tickerId } from './core'
import { def, type Builtins } from './define'

// ---------------------------------------------------------------------------
// Data a datafeed may offer as symbols of their own
// ---------------------------------------------------------------------------

/** Latest value of a feed with this ticker, or na when the chart's datafeed does not know it. */
function feed (rt: Runtime, ticker: string, timeframe: string, gaps: Value, what: string): Value {
  const context = rt.host.context(rt, ticker, timeframe, { ignoreInvalid: true })
  if (context === 'self') return rt.bars.close[rt.bar]
  if (context !== null) return context.closeAt(rt, gaps === true || gaps === 'barmerge.gaps_on')
  if (rt.isLast && rt.host.failed(ticker, timeframe)) rt.warn(`There is no ${what}: the datafeed has no bars for '${ticker}'`)
  return NA
}

const part = (v: Value): string => String(v).replace(/^(earnings|dividends|splits)\./, '')

/** Events of a company, which a datafeed can serve as daily bars of a ticker like `EARNINGS:AAPL:actual`. */
const events = (kind: 'earnings' | 'dividends' | 'splits', fallback: string) =>
  (rt: Runtime, [ticker, field, gaps]: Value[]): Value => feed(rt, `${kind.toUpperCase()}:${plainTicker(ticker)}:${isNa(field) ? fallback : part(field)}`, '1D', gaps, `data on ${kind}`)

// ---------------------------------------------------------------------------
// Volume footprints
// ---------------------------------------------------------------------------

const row = (up: number, down: number): PineObject => new PineObject('volume_row', { up, down, buy: 0, sell: 0, buyImbalance: false, sellImbalance: false })

/**
 * Volume by price inside the current bar, from the bars of a lower timeframe:
 * those that closed higher count as bought, those that closed lower as sold.
 */
function footprint (rt: Runtime, ticks: number, valueArea: number, imbalance: number): Value {
  const inside = rt.host.inside(rt)
  const { bars, bar } = rt
  const parts = inside !== null && inside.length > 0 ? inside : [[bars.open[bar], bars.high[bar], bars.low[bar], bars.close[bar], bars.volume[bar]]]
  const size = Math.max(1, ticks) * minTick(rt)
  const first = Math.floor(Math.min(...parts.map(p => p[2])) / size + 1e-9)
  const last = Math.max(first, Math.ceil(Math.max(...parts.map(p => p[1])) / size - 1e-9) - 1)
  if (!Number.isFinite(last - first) || last - first > 5000) throw new PineError('request.footprint(): there are too many rows; use more ticks per row')
  const rows = Array.from({ length: last - first + 1 }, (_, i) => row((first + i + 1) * size, (first + i) * size))
  let before = NA
  let bought = true
  for (const [open, high, low, close, volume] of parts) {
    if (close !== open) bought = close > open
    else if (!isNa(before) && close !== before) bought = close > before
    before = close
    const from = Math.max(0, Math.floor(low / size + 1e-9) - first)
    const to = Math.min(rows.length - 1, Math.max(from, Math.ceil(high / size - 1e-9) - 1 - first))
    for (let i = from; i <= to; i++) rows[i].f[bought ? 'buy' : 'sell'] += volume / (to - from + 1)
  }
  // Buyers are compared with the sellers one row below, and the other way round.
  rows.forEach((r, i) => {
    const factor = 1 + imbalance / 100
    r.f.buyImbalance = i > 0 && r.f.buy > rows[i - 1].f.sell * factor && r.f.buy > 0
    r.f.sellImbalance = i < rows.length - 1 && r.f.sell > rows[i + 1].f.buy * factor && r.f.sell > 0
  })
  const volumeOf = (i: number): number => rows[i] === undefined ? -1 : rows[i].f.buy + rows[i].f.sell
  const total = rows.reduce((sum, _, i) => sum + volumeOf(i), 0)
  let poc = 0
  rows.forEach((_, i) => { if (volumeOf(i) > volumeOf(poc)) poc = i })
  let low = poc
  let high = poc
  for (let sum = volumeOf(poc); sum < total * valueArea / 100 && (low > 0 || high < rows.length - 1);) {
    if (volumeOf(high + 1) >= volumeOf(low - 1)) sum += volumeOf(++high)
    else sum += volumeOf(--low)
  }
  return new PineObject('footprint', { rows, poc: rows[poc], vah: rows[high], val: rows[low] })
}

const ofPrint = (read: (f: Record<string, Value>, ...args: Value[]) => Value, params = '') => def(`id${params}`, (_, [id, ...args]) => {
  if (isNa(id)) return NA
  return read((id as PineObject).f, ...args)
})
const sumRows = (read: (f: Record<string, number>) => number) => ofPrint(f => (f.rows as PineObject[]).reduce((sum, r) => sum + read(r.f), 0))

export const requests: Builtins = {
  // Datafeeds have prices only, unless they offer these as tickers.
  'request.earnings': def('ticker, field?, gaps?, lookahead?, ignore_invalid_symbol?, currency?', events('earnings', 'actual')),
  'request.dividends': def('ticker, field?, gaps?, lookahead?, ignore_invalid_symbol?, currency?', events('dividends', 'gross')),
  'request.splits': def('ticker, field, gaps?, lookahead?, ignore_invalid_symbol?', events('splits', 'numerator')),
  'request.financial': def('symbol, financial_id, period, gaps?, ignore_invalid_symbol?, currency?', (rt, [symbol, id, period, gaps]) =>
    feed(rt, `FINANCIAL:${plainTicker(symbol === '' ? tickerId(rt) : symbol)}:${id}:${period}`, '1D', gaps, 'financial data')),
  'request.economic': def('country_code, field, gaps?, ignore_invalid_symbol?', (rt, [country, field, gaps]) =>
    feed(rt, `ECONOMICS:${country}${field}`, '1D', gaps, 'economic data')),
  'request.quandl': def('ticker, gaps?, index?, ignore_invalid_symbol?', (rt, [ticker, gaps, index = 0]) =>
    feed(rt, `QUANDL:${ticker}:${index}`, '1D', gaps, 'data from Quandl')),
  'request.currency_rate': def('from, to, ignore_invalid_currency?', (rt, [from, to]) => {
    const rate = rt.host.rate(rt, String(from).toUpperCase(), String(to).toUpperCase(), NA)
    if (isNa(rate) && rt.isLast) rt.warn(`There is no rate from ${from} to ${to} in the datafeed`)
    return rate
  }),
  'request.footprint': def('ticks_per_row, va_percent?, imbalance_percent?', (rt, [ticks, area = 70, imbalance = 300]) => footprint(rt, ticks, area, imbalance)),

  'footprint.rows': ofPrint(f => new PineArray((f.rows as PineObject[]).slice())),
  'footprint.poc': ofPrint(f => f.poc),
  'footprint.vah': ofPrint(f => f.vah),
  'footprint.val': ofPrint(f => f.val),
  'footprint.buy_volume': sumRows(r => r.buy),
  'footprint.sell_volume': sumRows(r => r.sell),
  'footprint.total_volume': sumRows(r => r.buy + r.sell),
  'footprint.delta': sumRows(r => r.buy - r.sell),
  'footprint.get_row_by_price': ofPrint((f, price) => (f.rows as PineObject[]).find(r => price >= r.f.down && price < r.f.up) ?? NA, ', price'),
  'volume_row.up_price': ofPrint(f => f.up),
  'volume_row.down_price': ofPrint(f => f.down),
  'volume_row.buy_volume': ofPrint(f => f.buy),
  'volume_row.sell_volume': ofPrint(f => f.sell),
  'volume_row.total_volume': ofPrint(f => f.buy + f.sell),
  'volume_row.delta': ofPrint(f => f.buy - f.sell),
  'volume_row.has_buy_imbalance': ofPrint(f => f.buyImbalance),
  'volume_row.has_sell_imbalance': ofPrint(f => f.sellImbalance)
}

/** Lower timeframe whose bars show what happened inside a bar, as TradingView chooses it for the bar magnifier. */
export function insideTimeframe (rt: Runtime): string {
  const s = rt.seconds
  const steps: Array<[number, string]> = [[60, '10S'], [300, '30S'], [600, '1'], [900, '2'], [1800, '5'], [3600, '10'], [14_400, '30'], [86_400, '60'], [259_200, '240']]
  return steps.find(([limit]) => s <= limit)?.[1] ?? formatTimeframe({ unit: 'D', n: 1 })
}
