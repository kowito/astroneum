/** Details in which Pine Script has to do as TradingView does: other symbols, chart types, drawing order, sessions, and orders. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { heikinAshi } from '../chart/PerformanceMode'
import type { IndicatorCalcContext } from '../engine/component/Indicator'
import { onPineAlert, strategyReport, type StrategyReport } from '../scripting/pine'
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

  it('shows a past bar as it grew on each of these runs, and whole after a fill', async () => {
    // Up first when the high is nearer to the open, down first when the low is.
    const data = bars([10, 12, 7, 11], [11, 15, 10, 14])
    const body = `
varip seen = array.new<string>()
seen.push(str.format("{0} {1} {2} {3}", high, low, close, volume))
day = request.security(syminfo.tickerid, "1D", high)
if barstate.islast and seen.size() == 8
    label.new(0, 0, seen.join("|") + "|" + str.tostring(day))`
    const r = await new Run(`//@version=6\nstrategy("x", calc_on_every_history_tick=true)${body}`).on(data)
    assert.deepEqual(r.texts(data), ['10 10 10 25|12 10 12 50|12 7 7 75|12 7 11 100|11 11 11 25|11 10 10 50|15 10 15 75|15 10 14 100|15'])
    const fills = await new Run(`//@version=6\nstrategy("x", calc_on_order_fills=true)
varip runs = 0
runs += 1
if bar_index == 0
    strategy.entry("L", strategy.long, 1)
varip first = 0.0
if runs == 2
    first := high
plot(first)`).on(data)
    assert.deepEqual(fills.plot(), [0, 15])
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

describe('Pine Script: bars from before those on the chart', () => {
  const all = walk(3000)
  const CHART = 400
  /** A datafeed with a limit for one request, as most have. */
  const feed = (limit = Infinity, has = all): { requests: Request[], requestBars: NonNullable<IndicatorCalcContext['requestBars']> } => {
    const requests: Request[] = []
    return {
      requests,
      requestBars: async request => {
        requests.push(request)
        return has.filter(b => b.timestamp >= request.from && b.timestamp <= request.to).slice(-limit)
      }
    }
  }
  const CUM = 'plot(ta.cum(close))\nplot(bar_index)\nplot(ta.ema(close, 200))'
  const whole = async (script: string, scriptBars: number): Promise<Run> => await new Run(script).on(all.slice(-scriptBars))

  it('gives what the same script gives on a chart that has them', async () => {
    for (const limit of [Infinity, 300]) {
      const { requestBars, requests } = feed(limit)
      const r = await new Run(CUM).on(all.slice(-CHART), { requestBars, scriptBars: 2000 })
      const expected = await whole(CUM, 2000)
      for (let i = 0; i < 3; i++) assert.deepEqual(r.plot(i), expected.plot(i).slice(-CHART))
      assert.equal(r.rows.length, CHART)
      assert.equal(requests.length, limit === 300 ? 6 : 1)
    }
  })

  it('goes on with live bars, and stays the same when the chart loads older ones', async () => {
    const { requestBars, requests } = feed()
    const r = new Run(CUM)
    const list = all.slice(-CHART, -1)
    const context = { requestBars, scriptBars: 2000 }
    await r.on(list, context)
    list.push({ ...all[2999], close: 1 })
    await r.on(list, context)
    list[CHART - 1] = all[2999]
    await r.on(list, context)
    const expected = await whole(CUM, 2001)
    assert.deepEqual(r.plot(), expected.plot().slice(-CHART))
    assert.equal(requests.length, 1)

    await r.on(all.slice(-900), context)
    assert.deepEqual(r.plot(), expected.plot().slice(-900))
    assert.equal(r.rows.length, 900)
    await r.on(all.slice(-2500), context)
    assert.deepEqual(r.plot(), (await whole(CUM, 2500)).plot())
    assert.equal(requests.length, 1)
  })

  it('loads them once for all scripts of a chart, and anew for another symbol', async () => {
    const { requestBars, requests } = feed()
    const context = { requestBars, scriptBars: 2000 }
    const list = all.slice(-CHART)
    await Promise.all([new Run(CUM).on(list, context), new Run('plot(close)').on(list, context)])
    const r = await new Run('plot(bar_index)').on(list, context)
    assert.equal(requests.length, 1)
    await r.on(list, { ...context, symbol: { ticker: 'ETHUSDT' } })
    assert.deepEqual(requests.map(q => q.ticker), ['BTCUSDT', 'ETHUSDT'])
  })

  describe('on a slow datafeed', () => {
    /** A chart whose older bars come when told to. */
    const slow = (): { context: Partial<IndicatorCalcContext>, requests: Request[], arrive: () => Promise<void>, again: () => number } => {
      const { requests, requestBars } = feed()
      let open = (): void => { /* nobody waits */ }
      const gate = new Promise<void>(resolve => { open = resolve })
      let again = 0
      return {
        requests,
        again: () => again,
        arrive: async () => { open(); await new Promise(resolve => setTimeout(resolve, 5)) },
        context: {
          scriptBars: 2000,
          requestBars: async request => {
            const bars = await requestBars(request)
            await gate
            return request.period.timespan === 'hour' ? bars : bars.filter((_, i) => i % 24 === 0)
          },
          recalculate: () => { again++ }
        }
      }
    }

    it('shows what the bars on the chart give, and calculates again when the older ones are there', async () => {
      const { context, arrive, again } = slow()
      const r = new Run(CUM)
      const list = all.slice(-CHART, -1)
      await r.on(list, context)
      assert.equal(r.plot(1)[0], 0)
      list.push({ ...all[2999], close: 1 })
      await r.on(list, context)
      list[CHART - 1] = all[2999]
      await r.on(list, context)
      assert.deepEqual(r.plot(), (await whole(CUM, CHART)).plot())
      assert.equal(again(), 0)
      await arrive()
      assert.equal(again(), 1)
      await r.on(list, context)
      assert.deepEqual(r.plot(), (await whole(CUM, 2001)).plot().slice(-CHART))
    })

    it('tries a script again that the bars on the chart were not enough for', async () => {
      const { context, arrive } = slow()
      const r = new Run('if barstate.islast and bar_index < 1000\n    runtime.error("too few bars")\nplot(bar_index)')
      const list = all.slice(-CHART)
      const { error } = console
      console.error = () => { /* expected */ }
      await r.on(list, context)
      console.error = error
      assert.equal(r.plot()[CHART - 1], undefined)
      await arrive()
      await r.on(list, context)
      assert.equal(r.plot()[CHART - 1], 1999)
    })

    it('waits when the script asks for other bars as well, and asks for them once', async () => {
      const { context, requests, arrive, again } = slow()
      const r = new Run('plot(request.security(syminfo.tickerid, "D", close))')
      const list = all.slice(-CHART)
      let shown = false
      const first = r.on(list, context).then(() => { shown = true })
      const second = r.on(list, context)
      await new Promise(resolve => setTimeout(resolve, 5))
      assert.equal(shown, false)
      await arrive()
      await Promise.all([first, second])
      assert.equal(again(), 0)
      assert.deepEqual(requests.map(q => q.period.timespan), ['hour', 'day'])
      assert.ok(Number(r.plot()[CHART - 1]) > 0)
    })

    it('gives no alerts before it has all its bars', async () => {
      const { context, arrive } = slow()
      const heard: string[] = []
      const stop = onPineAlert(alert => { heard.push(alert.message) })
      const r = new Run('alert(str.tostring(bar_index), alert.freq_all)')
      const now = Date.now()
      const list = all.slice(-CHART).map((b, i) => ({ ...b, timestamp: now - (CHART - 1 - i) * HOUR }))
      await r.on(list, context)
      list[CHART - 1] = { ...list[CHART - 1], close: 2 }
      await r.on(list, context)
      assert.deepEqual(heard, [])
      await arrive()
      await r.on(list, context)
      list[CHART - 1] = { ...list[CHART - 1], close: 3 }
      await r.on(list, context)
      stop()
      assert.equal(heard.length, 1)
    })
  })

  it('makes do with what there is', async () => {
    const list = all.slice(-CHART)
    // A young symbol, a datafeed that fails, and one that ignores the range.
    const young = feed(Infinity, all.slice(-1000))
    assert.equal((await new Run('plot(bar_index)').on(list, { requestBars: young.requestBars, scriptBars: 2000 })).plot()[0], 600)
    const { warn } = console
    console.warn = () => { /* expected */ }
    const fails = await new Run('plot(bar_index)').on(list, { requestBars: async () => { throw new Error('offline') }, scriptBars: 2000 })
    console.warn = warn
    assert.equal(fails.plot()[0], 0)
    assert.equal((await new Run('plot(bar_index)').on(list, { requestBars: async () => list, scriptBars: 2000 })).plot()[0], 0)
  })

  it('leaves no hole when a datafeed gives the oldest bars of a long range', async () => {
    const requestBars = async ({ from, to }: Request): Promise<CandleData[]> => all.filter(b => b.timestamp >= from && b.timestamp <= to).slice(0, 1000)
    const r = await new Run(CUM).on(all.slice(-CHART), { requestBars, scriptBars: 2000 })
    assert.deepEqual(r.plot(), (await whole(CUM, 2000)).plot().slice(-CHART))
  })

  it('draws at the bars of the chart', async () => {
    const list = all.slice(-CHART)
    const script = 'if barstate.islast\n    label.new(bar_index - 2, 10, "here")\nif bar_index == 5\n    label.new(bar_index, 10, "before")'
    const r = await new Run(script).on(list, { requestBars: feed().requestBars, scriptBars: 2000 })
    const at = (run: Run): unknown[] => run.paint(list).filter(c => c.call === 'fillText' && c.args[0] === 'here').map(c => c.args.slice(1))
    assert.equal(at(r).length, 1)
    assert.deepEqual(at(r), at(await new Run(script).on(list)))
  })

  it('calculates no more than calc_bars_count', async () => {
    const script = '//@version=6\nindicator("x", calc_bars_count=700)\nplot(bar_index)\nplot(ta.cum(close))'
    const r = await new Run(script).on(all.slice(-CHART), { requestBars: feed().requestBars, scriptBars: 2000 })
    assert.deepEqual(r.plot(1), (await whole(script, 700)).plot(1).slice(-CHART))
  })
})

describe('Pine Script: what runs for a request', () => {
  const hours = walk(24 * 20)
  const run = async (script: string, context: Partial<IndicatorCalcContext> = {}): Promise<Run> => await new Run(script).on(hours, context)

  it('runs only what the request needs', async () => {
    // The array is empty on the bars of the other timeframe, and the other symbol does not exist there.
    const asked: string[] = []
    const requestBars = async ({ ticker, period }: Request): Promise<CandleData[]> => {
      asked.push(`${ticker} ${period.multiplier} ${period.timespan}`)
      if (ticker === 'ETHUSDT' && period.timespan === 'day') return every(DAY, Array.from({ length: 20 }, (_, i) => 50 + i))
      if (ticker === 'BTCUSDT') return []
      throw new Error('unknown')
    }
    const { warn } = console
    console.warn = () => { /* built from the chart */ }
    const r = await run(`
var highs = array.new<float>()
if timeframe.isintraday
    highs.push(high)
level(src, length) =>
    average = ta.sma(src, length)
    higher = request.security("ETHUSDT", "D", average)
    first = array.get(highs, 0)
    [higher, first]
[a, b] = level(close, 2)
[c, d] = level(close, 3)
plot(a)
plot(c)
plot(request.security(syminfo.tickerid, "240", close))`, { requestBars })
    console.warn = warn
    // Yesterday's average, as today is not over. The last bar shows it as it is now.
    assert.deepEqual(r.plot(0).slice(-3), [67.5, 67.5, 68.5])
    assert.deepEqual(r.plot(1).slice(-3), [67, 67, 68])
    assert.deepEqual(asked.sort(), ['BTCUSDT 4 hour', 'ETHUSDT 1 day'])
  })

  it('follows a request that depends on one of a lower timeframe', async () => {
    const r = await run('day = request.security(syminfo.tickerid, "D", ta.sma(close, 2))\nplot(request.security(syminfo.tickerid, "W", day))\nplot(day)')
    // On the second Monday, the week before shows what its last day gave.
    const monday = 24 * 7
    assert.equal(r.plot(0)[monday], r.plot(1)[monday])
    assert.equal(r.plot(0)[monday + 30], r.plot(0)[monday])
  })

  it('lets requests of two timeframes depend on each other', async () => {
    const r = await run(`
day = request.security(syminfo.tickerid, "D", close)
week = request.security(syminfo.tickerid, "W", day + 1)
plot(request.security(syminfo.tickerid, "D", week + 1))`)
    assert.equal(r.plot()[24 * 8], hours[24 * 7 - 1].close + 2)
  })

  it('counts changes of a collection under another name', async () => {
    const r = await run('var a = array.new<float>()\nb = a\nb.push(close)\nplot(request.security(syminfo.tickerid, "D", a.size()))')
    assert.equal(r.plot()[24 * 20 - 1], 20)
  })

  it('does not show a value early when a market pauses, and does when its day ends early', async () => {
    const script = 'plot(request.security(syminfo.tickerid, "240", close))'
    const symbol: SymbolInfo = { ...SYMBOL, timezone: 'Etc/UTC', session: '0800-1600' }
    const open = hours.filter(b => { const hour = new Date(b.timestamp).getUTCHours(); return hour >= 8 && hour < 16 && hour !== 10 && hour !== 11 })
    const r = await new Run(script).on(open.slice(0, 20), { symbol })
    // 08:00, 09:00, then nothing until 12:00: the first four hours are not over at 10:00.
    assert.deepEqual(r.plot().slice(6, 9), [open[5].close, open[5].close, open[7].close])

    const daily = 'plot(request.security(syminfo.tickerid, "D", close))\nplot(time_close)'
    const short = hours.filter(b => { const hour = new Date(b.timestamp).getUTCHours(); return hour >= 8 && hour < (b.timestamp < START + DAY ? 11 : 16) })
    const s = await new Run(daily).on(short.slice(0, 20), { symbol: { ...symbol, sessionCorrections: { '2024-01-01': '0800-1030' } } })
    assert.equal(s.plot(0)[2], short[2].close)
    assert.equal(s.plot(1)[2], START + 10.5 * HOUR)
    assert.equal(s.plot(1)[3], START + DAY + 9 * HOUR)
  })
})

describe('Pine Script: what is known of a symbol', () => {
  const facts = async (symbol: Partial<SymbolInfo>, ...names: string[]): Promise<Array<number | undefined>> => {
    const r = await new Run(names.map(name => `plot(${name})`).join('\n')).on(flat([1, 2]), { symbol: { ticker: 'X', ...symbol } })
    return names.map((_, i) => r.plot(i)[1])
  }

  it('understands the names that datafeeds have for kinds of symbols', async () => {
    const stock = ['syminfo.type == "stock" ? 1 : 0', 'syminfo.mincontract']
    assert.deepEqual(await facts({ type: 'CS', market: 'stocks' }, ...stock), [1, 1])
    assert.deepEqual(await facts({ type: 'stock' }, ...stock), [1, 1])
    assert.deepEqual(await facts({ market: 'fx' }, 'syminfo.type == "forex" ? 1 : 0', 'syminfo.mincontract'), [1, 0.000001])
    assert.deepEqual(await facts({ type: 'perpetual' }, 'syminfo.type == "perpetual" ? 1 : 0'), [1])
  })

  it('passes on what the datafeed tells', async () => {
    assert.deepEqual(await facts({ pointValue: 50, earningsFutureTime: 1_800_000_000_000 }, 'syminfo.pointvalue', 'earnings.future_time', 'dividends.future_amount'), [50, 1_800_000_000_000, undefined])
  })
})
