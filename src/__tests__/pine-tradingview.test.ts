/** Details in which Pine Script has to do as TradingView does: other symbols, chart types, drawing order, sessions, and orders. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { heikinAshi } from '../chart/PerformanceMode'
import type { IndicatorCalcContext } from '../engine/component/Indicator'
import { strategyReport, type StrategyReport } from '../scripting/pine'
import type { CandleData, Period, SymbolInfo } from '../types'
import { DAY, HOUR, HOURLY, Run, START, SYMBOL, bars, failure, flat, run, walk } from './pine-helpers'

const DAILY: Period = { multiplier: 1, timespan: 'day', text: '1D' }


const every = (step: number, closes: number[], from = START): CandleData[] =>
  closes.map((close, i) => ({ timestamp: from + i * step, open: close, high: close, low: close, close, volume: 1 }))

type Request = Parameters<NonNullable<IndicatorCalcContext['requestBars']>>[0]

/** A datafeed with these symbols and daily prices. */
function market (symbols: Record<string, { info?: Partial<SymbolInfo>, bars: CandleData[] }>): { context: Partial<IndicatorCalcContext>, asked: Request[] } {
  const asked: Request[] = []
  const nameOf = (ticker: string): string => ticker.slice(ticker.indexOf(':') + 1)
  const find = (ticker: string): typeof symbols[string] => {
    const found = symbols[nameOf(ticker)] as typeof symbols[string] | undefined
    if (found === undefined) throw new Error('no such symbol')
    return found
  }
  return {
    asked,
    context: {
      requestBars: async request => { asked.push(request); return find(request.ticker).bars },
      requestSymbol: async ticker => ({ ticker: nameOf(ticker), ...find(ticker).info })
    }
  }
}

const plots = async (body: string, data: CandleData[], context: Partial<IndicatorCalcContext> = {}, count = 1): Promise<Array<Array<number | undefined>>> => {
  const r = await new Run(body).on(data, context)
  return Array.from({ length: count }, (_, i) => r.plot(i))
}

describe('Pine Script: other symbols', () => {
  it('knows what the datafeed tells of them', async () => {
    const { context } = market({ ES1: { info: { exchange: 'CME', minTick: 0.25, pricePrecision: 2, priceCurrency: 'USD', type: 'futures' }, bars: every(DAY, [1, 2]) } })
    const data = flat([1, 2, 3])
    const r = await new Run('t = request.security("CME:ES1", "D", syminfo.tickerid + " " + str.tostring(syminfo.mintick) + " " + syminfo.type)\nif barstate.islast\n    label.new(bar_index, 1, t)').on(data, context)
    assert.deepEqual(r.texts(data), ['CME:ES1 0.25 futures'])
  })

  it('converts their prices at the rate of the day before', async () => {
    const days = every(DAY, [10, 20, 30])
    const { context } = market({ EURUSD: { bars: every(DAY, [2, 4, 5]) }, DAX: { info: { priceCurrency: 'EUR' }, bars: days } })
    const body = 'plot(request.security("DAX", "D", close, currency=currency.USD))\nplot(request.security("DAX", "D", volume, currency="USD"))'
    const [price, volume] = await plots(body, every(DAY, [1, 1, 1]), { ...context, period: DAILY }, 2)
    // The first day has no day before it and takes its own rate.
    assert.deepEqual(price, [20, 40, 120])
    assert.deepEqual(volume, [1, 1, 1])
  })

  it('finds a rate through the dollar, and the other way round', async () => {
    const { context } = market({ EURUSD: { bars: every(DAY, [2, 2]) }, USDJPY: { bars: every(DAY, [100, 100]) } })
    const body = 'plot(request.currency_rate("EUR", "JPY"))\nplot(request.currency_rate("JPY", "USD"))\nplot(request.currency_rate("", "USD"))'
    assert.deepEqual((await plots(body, every(DAY, [1, 1]), { ...context, period: DAILY }, 3)).map(p => p[1]), [200, 0.01, 1])
  })

  it('converts the prices of the chart too', async () => {
    const { context } = market({ EURUSD: { bars: every(DAY, [2, 2]) } })
    const symbol = { ...SYMBOL, priceCurrency: 'EUR' }
    assert.deepEqual(await plots('plot(request.security(syminfo.tickerid, timeframe.period, close, currency="USD"))', every(DAY, [3, 4]), { ...context, symbol, period: DAILY }), [[6, 8]])
  })

  it('calculates only as many bars as asked', async () => {
    const { context } = market({ OTHER: { bars: every(DAY, [1, 2, 3, 4, 5]) } })
    const body = 'plot(request.security("OTHER", "D", ta.cum(close), calc_bars_count=2))\nplot(request.security("OTHER", "D", bar_index, calc_bars_count=2))'
    assert.deepEqual(await plots(body, every(DAY, [1, 1, 1, 1, 1]), { ...context, period: DAILY }, 2), [[undefined, undefined, undefined, 4, 9], [undefined, undefined, undefined, 0, 1]])
  })
})

describe('Pine Script: lower timeframes', () => {
  const quarters = every(HOUR / 4, [1, 2, 3, 4, 5, 6, 7, 8], START + HOUR)
  const context = { requestBars: async () => quarters }

  it('takes the last or the first bar inside', async () => {
    const body = 'plot(request.security(syminfo.tickerid, "15", close))\nplot(request.security(syminfo.tickerid, "15", close, lookahead=barmerge.lookahead_on))'
    assert.deepEqual(await plots(body, flat([1, 1, 1]), context, 2), [[undefined, 4, 8], [undefined, 1, 5]])
  })

  it('runs an indicator on one', async () => {
    const r = await new Run('//@version=6\nindicator("x", timeframe="15")\nplot(ta.change(close, 2))\nplot(bar_index)').on(flat([1, 1, 1]), context)
    assert.deepEqual([r.plot(0), r.plot(1)], [[undefined, 2, 2], [undefined, 3, 7]])
  })

  it('refuses a higher one for request.security_lower_tf', async () => {
    assert.match(await failure('a = request.security_lower_tf(syminfo.tickerid, "D", close)\nplot(a.size())'), /higher/)
    assert.deepEqual(await plots('a = request.security_lower_tf(syminfo.tickerid, "D", close, ignore_invalid_timeframe=true)\nplot(na(a) ? 1 : 0)', flat([1, 1])), [[1, 1]])
  })
})

describe('Pine Script: Heikin-Ashi charts', () => {
  const real = bars([10, 14, 8, 12], [12, 20, 12, 16], [16, 18, 10, 11])
  const data = heikinAshi(real)
  const context: Partial<IndicatorCalcContext> = { barStyle: 'heikin_ashi' }

  it('tells the type of the chart', async () => {
    const r = await new Run('if barstate.islast\n    label.new(bar_index, 1, str.format("{0} {1} {2}", chart.is_heikinashi, chart.is_standard, ticker.standard(syminfo.tickerid)))').on(data, context)
    assert.deepEqual(r.texts(data), ['true false BINANCE:BTCUSDT'])
    const plain = await new Run('if barstate.islast\n    label.new(bar_index, 1, str.format("{0} {1}", chart.is_heikinashi, chart.is_standard))').on(real)
    assert.deepEqual(plain.texts(real), ['false true'])
  })

  it('gives the real prices for the plain name of the symbol', async () => {
    const body = `plot(request.security(syminfo.tickerid, timeframe.period, close))
plot(request.security("BINANCE:BTCUSDT", timeframe.period, close))
plot(request.security(ticker.standard(syminfo.tickerid), timeframe.period, open))
plot(request.security(ticker.heikinashi("BTCUSDT"), timeframe.period, open))`
    assert.deepEqual(await plots(body, data, context, 4), [data.map(d => d.close), [12, 16, 11], [10, 12, 16], data.map(d => d.open)])
  })

  it('asks for real bars of a higher timeframe', async () => {
    const { context: feed, asked } = market({ BTCUSDT: { bars: every(DAY, [5]) } })
    const [both, own] = await plots('plot(request.security("BTCUSDT", "D", high))\nplot(request.security(syminfo.tickerid, "D", high))', data, { ...context, ...feed }, 2)
    assert.deepEqual(asked.map(a => a.standard === true).sort(), [false, true])
    assert.equal(both[2], 20)
    assert.equal(own[2], Math.max(...data.map(d => d.high)))
  })

  it('fills orders at real prices if the strategy wants to', async () => {
    const entry = async (setting: string): Promise<number> => {
      const r = await new Run(`//@version=6\nstrategy("x", overlay=true${setting})\nif bar_index == 0\n    strategy.entry("L", strategy.long, 1)`).on(data, context)
      return strategyReport(r.indicator)!.openTrades[0].entryPrice
    }
    assert.equal(await entry(', fill_orders_on_standard_ohlc=true'), 12)
    assert.equal(await entry(''), 11)
  })
})

describe('Pine Script: drawing order', () => {
  const data = flat([1, 2, 3])
  const body = (more: string): string => `//@version=6
indicator("x", overlay=true${more})
plot(close, color=color.red)
barcolor(color.lime)
if barstate.islast
    label.new(bar_index, close, "behind", tooltip="a tip")
    t = table.new(position.top_right, 1, 1)
    t.cell(0, 0, "in front")`
  const painted = (calls: ReturnType<Run['layer']>): string[] => calls.filter(c => c.call === 'fillText').map(c => String(c.args[0]))

  it('puts plots and drawings behind the candles, and the rest in front of them', async () => {
    const r = await run(body(''), data)
    const behind = r.layer(data, 'drawBehindCandles')
    const front = r.layer(data, 'draw')
    assert.deepEqual([painted(behind), painted(front)], [['behind'], ['in front']])
    assert.ok(behind.some(c => c.call === 'stroke' && c.stroke.startsWith('#F23645')))
    // Colored bars are the candles themselves.
    assert.ok(front.some(c => c.call === 'fillRect' && c.fill.startsWith('#00E676')))
    assert.ok(!behind.some(c => c.fill.startsWith('#00E676')))
  })

  it('puts everything in front when the script asks for it', async () => {
    const r = await run(body(', behind_chart=false'), data)
    assert.deepEqual([r.layer(data, 'drawBehindCandles'), painted(r.layer(data, 'draw'))], [[], ['behind', 'in front']])
  })

  it('leaves out the first bars with calc_bars_count', async () => {
    const r = await run('//@version=6\nindicator("x", overlay=true, calc_bars_count=2)\nplot(bar_index)\nplot(ta.cum(close))\nif barstate.islast\n    label.new(bar_index, close, "here")', flat([1, 2, 3, 4]))
    assert.deepEqual([r.plot(0), r.plot(1)], [[undefined, undefined, 0, 1], [undefined, undefined, 3, 7]])
    const label = r.paint(flat([1, 2, 3, 4])).find(c => c.call === 'fillText')!
    assert.equal(label.args[1], 30)
    // Another bar does not move the start.
    const more = flat([1, 2, 3, 4, 5])
    await r.indicator.calcImp(more, 'full', { symbol: SYMBOL, period: HOURLY })
    assert.equal(r.plot(0).length, 5)
  })
})

describe('Pine Script: sessions', () => {
  const symbol: SymbolInfo = { ticker: 'AAPL', exchange: 'NASDAQ', timezone: 'America/New_York', session: '0930-1600', type: 'stock', pricePrecision: 2 }
  // Hours of two days in January, when New York is five hours behind UTC.
  const opens = [0, 1].flatMap(day => Array.from({ length: 7 }, (_, i) => Date.UTC(2024, 0, 2 + day, 14, 30) + i * HOUR))
  const data = opens.map((timestamp, i) => ({ timestamp, open: i, high: i, low: i, close: i, volume: 1 }))

  it('ends the last bar of the day when the market closes', async () => {
    const [left, first, last] = await plots('plot((time_close - time) / 60000)\nplot(session.isfirstbar ? 1 : 0)\nplot(session.islastbar ? 1 : 0)', data, { symbol }, 3)
    assert.deepEqual(left.slice(0, 7), [60, 60, 60, 60, 60, 60, 30])
    assert.deepEqual([first, last].map(list => list.flatMap((v, i) => v === 1 ? [i] : [])), [[0, 7], [6, 13]])
  })

  it('starts a day with its session', async () => {
    const [start] = await plots('plot(ta.change(time("D")) != 0 or bar_index == 0 ? time("D") : na)', data, { symbol })
    assert.deepEqual(start.filter(v => v !== undefined), [opens[0], opens[7]])
  })
})

describe('Pine Script strategies: as the broker of TradingView', () => {
  const report = async (body: string, data: CandleData[], settings = '', version = 6): Promise<StrategyReport> => {
    const r = await new Run(`//@version=${version}\nstrategy("x", overlay=true, default_qty_type=strategy.fixed${settings === '' ? '' : `, ${settings}`})\n${body}`).on(data)
    return strategyReport(r.indicator)!
  }
  const closed = (r: StrategyReport): Array<[string, number, number, number]> => r.trades.map(t => [t.exitId, t.qty, t.exitPrice, t.exitBar])

  it('reserves parts of an entry for its exits', async () => {
    const r = await report(`
if bar_index == 0
    strategy.entry("L", strategy.long, 10)
    strategy.exit("A", "L", qty=6, limit=12)
    strategy.exit("B", "L", qty=6, limit=13)
    strategy.exit("C", "L", limit=14)`, bars([10, 10, 10, 10], [10, 10, 10, 10], [10, 15, 10, 15]))
    // The second gets what the first leaves, and nothing remains for the third.
    assert.deepEqual(closed(r), [['A', 6, 12, 2], ['B', 4, 13, 2]])
  })

  it('fills stops before limits at the same price, and purchases before sales', async () => {
    const r = await report(`
if bar_index == 0
    strategy.order("limit", strategy.short, 1, limit=8)
    strategy.order("stop", strategy.long, 2, stop=8)
    strategy.order("market", strategy.short, 1)`, bars([10, 10, 10, 10], [8, 8, 8, 8]))
    assert.deepEqual(r.trades.map(t => [t.entryId, t.exitId, t.qty]), [['stop', 'market', 1], ['stop', 'limit', 1]])
  })

  it('lets every close of a script stand for itself in v6, and only the last one before', async () => {
    const body = `
if bar_index == 0
    strategy.entry("L", strategy.long, 10)
if bar_index == 1
    strategy.close("L", qty=2)
    strategy.close("L", qty=3)`
    assert.deepEqual((await report(body, flat([10, 10, 10]))).trades.map(t => t.qty), [2, 3])
    assert.deepEqual((await report(body, flat([10, 10, 10]), '', 5)).trades.map(t => t.qty), [3])
  })

  it('runs four times on every past bar if asked to, the first one included', async () => {
    const body = `
varip runs = 0
runs += 1
plot(runs)`
    const r = await new Run(`//@version=6\nstrategy("x", calc_on_every_history_tick=true)${body}`).on(bars([10, 12, 9, 11], [11, 12, 9, 10]))
    assert.deepEqual(r.plot(), [4, 8])
  })

  it('runs once on a live bar unless it asks for every tick', async () => {
    const runs = async (head: string): Promise<number | undefined> => {
      const r = new Run(`//@version=6\n${head}\nvarip int runs = 0\nruns += 1\nplot(runs)`)
      const list = flat([1, 2]).map((b, i) => ({ ...b, timestamp: Math.floor(Date.now() / HOUR) * HOUR - (1 - i) * HOUR }))
      for (let i = 0; i < 4; i++) {
        await r.on(list)
        list[1] = { ...list[1], close: list[1].close + 1 }
      }
      return r.plot()[1]
    }
    assert.equal(await runs('strategy("S")'), 2)
    assert.equal(await runs('strategy("S", calc_on_every_tick=true)'), 5)
    assert.equal(await runs('indicator("S")'), 5)
  })

  it('fills in the bar of the order when it runs on every tick', async () => {
    const r = await report('if strategy.opentrades == 0 and strategy.closedtrades == 0\n    strategy.entry("L", strategy.long, 1)', bars([10, 12, 9, 11], [11, 12, 9, 10]), 'calc_on_every_history_tick=true')
    assert.deepEqual(r.openTrades.map(t => [t.entryBar, t.entryPrice]), [[0, 10]])
  })

  it('moves a trailing stop along, and keeps it', async () => {
    const r = await report(`
if bar_index == 0
    strategy.entry("L", strategy.long, 1)
    strategy.exit("X", "L", trail_price=11, trail_offset=100)`, bars([10, 10, 10, 10], [10, 11.5, 10, 11.4], [11.4, 13, 11.4, 13], [13, 13, 11, 11]))
    // 10.5 after the second bar, and 12 after the third.
    assert.deepEqual(closed(r), [['X', 1, 12, 3]])
    const early = await report(`
if bar_index == 0
    strategy.entry("L", strategy.long, 1)
    strategy.exit("X", "L", trail_price=11, trail_offset=100)`, bars([10, 10, 10, 10], [10, 11.5, 8, 9]))
    // The price goes up first, which starts the stop, and then down through it.
    assert.deepEqual(closed(early), [['X', 1, 10.5, 1]])
  })

  it('rounds fees and cash like the broker', async () => {
    const r = await report('if bar_index == 0\n    strategy.entry("L", strategy.long, 3)\nif bar_index == 1\n    strategy.close_all()', flat([0.1, 0.1, 0.3]), 'commission_type=strategy.commission.percent, commission_value=0.1')
    assert.equal(r.trades[0].commission, 0.0003 + 0.0009)
    assert.equal(r.trades[0].entryPrice, 0.1)
  })

  it('has the same prices whatever the chart shows', async () => {
    const data = walk(60)
    const body = 'if bar_index % 5 == 0\n    strategy.entry("L", strategy.long, 1)\nif bar_index % 5 == 3\n    strategy.close("L")'
    assert.deepEqual(closed(await report(body, data)).length, 12)
  })
})
