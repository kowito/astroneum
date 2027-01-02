import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { strategyReport, type StrategyReport } from '../scripting/pine'
import type { CandleData } from '../types'
import { HOUR, Run, START, SYMBOL, bars, flat, run, walk } from './pine-helpers'

const script = (body: string, args = '', version = 5): string => `//@version=${version}\nstrategy("Test"${args === '' ? '' : `, ${args}`})\n${body}`

async function test (body: string, data: CandleData[], args = '', version = 5, symbol = SYMBOL): Promise<StrategyReport & { run: Run, list: string[] }> {
  const r = await new Run(script(body, args, version)).on(data, { symbol })
  const report = strategyReport(r.indicator)
  assert.ok(report !== null, r.texts(data).join())
  // Every closed trade as "entry>exit quantity: entry price@bar -> exit price@bar".
  const list = report.trades.map(t => `${t.entryId}>${t.exitId} ${t.side * t.qty}: ${t.entryPrice}@${t.entryBar} -> ${t.exitPrice}@${t.exitBar}`)
  return { ...report, run: r, list }
}

const near = (actual: number | null, expected: number): void => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-6 * Math.max(1, Math.abs(expected)), `${actual} instead of ${expected}`)
}

/** Bars that open where the one before closed. */
const steps = (...closes: number[]): CandleData[] =>
  bars(...closes.map((c, i): [number, number, number, number] => { const o = i === 0 ? c : closes[i - 1]; return [o, Math.max(o, c), Math.min(o, c), c] }))

describe('Pine Script strategies: orders', () => {
  it('fills market orders on the next open', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, 2)
if bar_index == 2
    strategy.close("L")
plot(strategy.position_size)
plot(strategy.equity)
plot(strategy.openprofit)`, bars([10, 11, 9, 10], [11, 13, 10, 12], [12, 14, 12, 14], [13, 13, 12, 12]), 'initial_capital=1000')
    assert.deepEqual(t.list, ['L>Close entry(s) order L 2: 11@1 -> 13@3'])
    assert.deepEqual(t.run.plot(0), [0, 2, 2, 0])
    assert.deepEqual(t.run.plot(1), [1000, 1002, 1006, 1004])
    assert.deepEqual(t.run.plot(2), [0, 2, 6, 0])
    near(t.netProfit, 4)
    near(t.trades[0].maxRunup, 6)
    near(t.trades[0].maxDrawdown, 2)
  })

  it('fills limit and stop orders at their level, or at the open beyond it', async () => {
    const t = await test(`
if bar_index == 0
    strategy.order("limit", strategy.long, 1, limit=9)
    strategy.order("stop", strategy.long, 1, stop=12)
    strategy.order("gap", strategy.long, 1, stop=15)
if bar_index == 3
    strategy.close_all()`, bars([10, 10, 10, 10], [10, 11, 8, 11], [11, 13, 11, 13], [16, 16, 16, 16], [20, 20, 20, 20]))
    assert.deepEqual(t.list.sort(), ['gap>Close position order 1: 16@3 -> 20@4', 'limit>Close position order 1: 9@1 -> 20@4', 'stop>Close position order 1: 12@2 -> 20@4'])
  })

  it('follows the path from the open to the nearer end of the bar', async () => {
    const body = `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", limit=12, stop=8)`
    // The high is nearer to the open, so it comes first, and the other way around.
    assert.match((await test(body, bars([10, 10, 10, 10], [10, 13, 6, 10]))).list[0], /-> 12@1/)
    assert.match((await test(body, bars([10, 10, 10, 10], [10, 14, 7, 10]))).list[0], /-> 8@1/)
  })

  it('makes a limit order out of a stop-limit order once the stop is reached', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, limit=10, stop=12)`, steps(11, 9, 11, 13, 9))
    assert.equal(t.openTrades.length, 1)
    assert.equal(t.openTrades[0].entryBar, 4)
    assert.equal(t.openTrades[0].entryPrice, 10)
  })

  it('reverses a position', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, 15)
if bar_index == 2
    strategy.entry("S", strategy.short, 5)
plot(strategy.position_size)`, flat([10, 11, 12, 13, 14]))
    assert.deepEqual(t.run.plot(), [0, 15, 15, -5, -5])
    assert.deepEqual(t.list, ['L>S 15: 11@1 -> 13@3'])
  })

  it('only nets with strategy.order', async () => {
    const t = await test(`
if bar_index == 0
    strategy.order("buy", strategy.long, 15)
if bar_index > 0 and bar_index < 4
    strategy.order("sell" + str.tostring(bar_index), strategy.short, 5)
plot(strategy.position_size)`, flat([10, 10, 10, 10, 10, 10]))
    assert.deepEqual(t.run.plot(), [0, 15, 10, 5, 0, 0])
  })

  it('limits pyramiding', async () => {
    const body = 'strategy.entry("L", strategy.long)\nplot(strategy.opentrades)'
    assert.deepEqual((await test(body, flat([1, 1, 1, 1, 1]))).run.plot(), [0, 1, 1, 1, 1])
    assert.deepEqual((await test(body, flat([1, 1, 1, 1, 1]), 'pyramiding=3')).run.plot(), [0, 1, 2, 3, 3])
  })

  it('cancels and reduces groups', async () => {
    const t = await test(`
if bar_index == 0
    strategy.order("a", strategy.long, 1, stop=12, oca_name="g", oca_type=strategy.oca.cancel)
    strategy.order("b", strategy.short, 1, stop=8, oca_name="g", oca_type=strategy.oca.cancel)
plot(strategy.position_size)`, steps(10, 13, 5))
    assert.deepEqual(t.run.plot(), [0, 1, 1])
    const r = await test(`
if bar_index == 0
    strategy.order("in", strategy.long, 6)
    strategy.order("stop", strategy.short, 6, stop=8, oca_name="g", oca_type=strategy.oca.reduce)
    strategy.order("one", strategy.short, 3, limit=12, oca_name="g", oca_type=strategy.oca.reduce)
plot(strategy.position_size)`, steps(10, 10, 13, 5))
    assert.deepEqual(r.run.plot(), [0, 6, 3, 0])
  })

  it('cancels orders by id', async () => {
    const t = await test(`
if bar_index == 0
    strategy.order("a", strategy.long, limit=8)
    strategy.order("b", strategy.long, limit=8)
if bar_index == 1
    strategy.cancel("a")`, steps(10, 10, 7))
    assert.deepEqual(t.openTrades.map(o => o.entryId), ['b'])
  })
})

describe('Pine Script strategies: exits', () => {
  it('closes the oldest trades first', async () => {
    const body = `
if bar_index == 0
    strategy.entry("Buy1", strategy.long, 5)
if bar_index == 1
    strategy.entry("Buy2", strategy.long, 10)
if bar_index == 2
    strategy.close("Buy2")`
    const t = await test(body, flat([10, 10, 10, 10, 10]), 'pyramiding=2')
    assert.deepEqual(t.trades.map(c => [c.entryId, c.qty]), [['Buy1', 5], ['Buy2', 5]])
    assert.deepEqual(t.openTrades.map(c => [c.entryId, c.qty]), [['Buy2', 5]])
    const any = await test(body, flat([10, 10, 10, 10, 10]), 'pyramiding=2, close_entries_rule="ANY"')
    assert.deepEqual(any.trades.map(c => [c.entryId, c.qty]), [['Buy2', 10]])
  })

  it('reserves quantity for the exit that came first', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("buy", strategy.long, 20)
    strategy.exit("limit", limit=20, qty=19)
    strategy.exit("stop", stop=8, qty=20)
plot(strategy.position_size)`, steps(10, 10, 7, 21))
    assert.deepEqual(t.run.plot(), [0, 20, 19, 0])
    assert.deepEqual(t.list, ['buy>stop 1: 10@1 -> 8@2', 'buy>limit 19: 10@1 -> 20@3'])
  })

  it('takes distances in ticks', async () => {
    const body = (args: string): string => `
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", ${args})`
    assert.match((await test(body('profit=150, loss=100'), steps(10, 10, 12))).list[0], /-> 11.5@2/)
    assert.match((await test(body('profit=150, loss=100'), steps(10, 10, 8))).list[0], /-> 9@2/)
    // Both a price and a distance: v5 goes by the price, v6 by what comes first.
    assert.match((await test(body('profit=100, limit=12'), steps(10, 10, 13))).list[0], /-> 12@2/)
    assert.match((await test(body('profit=100, limit=12'), steps(10, 10, 13), '', 6)).list[0], /-> 11@2/)
  })

  it('trails the price', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("T", "L", trail_points=200, trail_offset=100)`, steps(10, 10, 11.5, 10.2, 13, 15, 13))
    // Starts at 12, follows to 15 and is hit one point below.
    assert.deepEqual(t.list, ['L>T 1: 10@1 -> 14@6'])
  })

  it('keeps an exit without from_entry for later entries', async () => {
    const body = (from: string): string => `
if bar_index < 4
    strategy.entry("L" + str.tostring(bar_index), strategy.long)
if bar_index == 1
    strategy.exit("X"${from}, limit=12)`
    const all = await test(body(''), steps(10, 10, 10, 10, 10, 13), 'pyramiding=10')
    assert.equal(all.trades.length, 4)
    const one = await test(body(', "L0"'), steps(10, 10, 10, 10, 10, 13), 'pyramiding=10')
    assert.equal(one.trades.length, 1)
  })

  it('splits a position with qty_percent', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, 4)
    strategy.exit("half", "L", qty_percent=50, limit=12)
    strategy.exit("rest", "L", limit=14)`, steps(10, 10, 13, 15))
    assert.deepEqual(t.list, ['L>half 2: 10@1 -> 12@2', 'L>rest 2: 10@1 -> 14@3'])
  })
})

describe('Pine Script strategies: money', () => {
  it('charges commission and slippage', async () => {
    const body = `
if bar_index == 0
    strategy.entry("L", strategy.long, 10)
if bar_index == 1
    strategy.close("L")`
    const data = flat([100, 100, 110])
    near((await test(body, data, 'commission_type=strategy.commission.percent, commission_value=1')).netProfit, 100 - 10 - 11)
    near((await test(body, data, 'commission_type=strategy.commission.cash_per_order, commission_value=3')).netProfit, 94)
    near((await test(body, data, 'commission_type=strategy.commission.cash_per_contract, commission_value=0.5')).netProfit, 90)
    near((await test(body, data, 'slippage=5')).netProfit, 100 - 10 * 0.1)
  })

  it('sizes orders by equity and cash', async () => {
    const body = 'if bar_index == 0\n    strategy.entry("L", strategy.long)\nplot(strategy.position_size)'
    assert.equal((await test(body, flat([50, 50]), 'initial_capital=1000, default_qty_type=strategy.percent_of_equity, default_qty_value=50')).run.plot()[1], 10)
    assert.equal((await test(body, flat([50, 50]), 'initial_capital=1000, default_qty_type=strategy.cash, default_qty_value=200')).run.plot()[1], 4)
  })

  it('liquidates four times what a margin call asks for', async () => {
    // The figures of the example in the Pine manual.
    const qty = 682438
    const capital = 27069.19
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, ${qty})
plot(strategy.position_size)`, flat([4.43, 4.43, 3.9]), `initial_capital=${(4.43 - 3.9) * qty + 3.9 * qty * 0.25 - capital}, margin_long=25`, 5, { ticker: 'NASDAQ:TSLA', type: 'stock', pricePrecision: 2 })
    const call = t.trades[0]
    assert.deepEqual([call.exitId, call.exitComment], ['', 'Margin call'])
    assert.equal(call.qty, 111052)
  })

  it('does not borrow in v6', async () => {
    const body = 'if bar_index == 0\n    strategy.entry("L", strategy.long, 30)\nplot(strategy.position_size)'
    assert.equal((await test(body, flat([50, 50]), 'initial_capital=1000', 6)).run.plot()[1], 0)
    assert.equal((await test(body, flat([50, 50]), 'initial_capital=1000')).run.plot()[1], 30)
  })

  it('stops after too large a loss', async () => {
    const t = await test(`
strategy.risk.max_drawdown(100, strategy.cash)
if strategy.opentrades == 0
    strategy.entry("L", strategy.long, 100)
if bar_index == 3
    strategy.close_all()
plot(strategy.position_size)`, steps(10, 10, 8, 8, 8, 8, 8))
    // What is lost on an open trade does not count before the trade is closed.
    assert.deepEqual(t.run.plot(), [0, 100, 100, 100, 0, 0, 0])
  })

  it('sums up the trades', async () => {
    const t = await test(`
if bar_index % 2 == 0
    strategy.entry("L", strategy.long)
else
    strategy.close("L")`, flat([10, 10, 13, 13, 12, 12, 16]))
    // +3, -1, +4
    assert.deepEqual(t.trades.map(c => c.profit), [3, -1, 4])
    near(t.all.grossProfit, 7)
    near(t.all.grossLoss, 1)
    near(t.all.profitFactor, 7)
    near(t.all.winRate, 200 / 3)
    near(t.all.averageTrade, 2)
    assert.equal(t.long.trades, 3)
    assert.equal(t.short.trades, 0)
    assert.equal(t.curve.length, 7)
  })
})

describe('Pine Script strategies: calculation', () => {
  it('can fill on the close', async () => {
    const t = await test(`
if bar_index == 1
    strategy.entry("L", strategy.long)
if bar_index == 2
    strategy.close("L")`, flat([10, 11, 12, 13]), 'process_orders_on_close=true')
    assert.deepEqual(t.list.map(l => l.slice(l.indexOf(':') + 2)), ['11@1 -> 12@2'])
  })

  it('can close immediately', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long)
if bar_index == 2
    strategy.close("L", immediately=true)`, flat([10, 11, 12, 13]))
    assert.match(t.list[0], /-> 12@2/)
  })

  it('can run again after each fill', async () => {
    const body = 'if strategy.position_size == 0\n    strategy.entry("L", strategy.long)\n    strategy.exit("X", "L", profit=100)'
    const data = bars([10, 10, 10, 10], [10, 14, 10, 14])
    const once = await test(body, data)
    assert.deepEqual([once.trades.length, once.openTrades.length], [1, 0])
    // The new entry fills on the next of the four prices of the bar.
    const often = await test(body, data, 'calc_on_order_fills=true')
    assert.deepEqual([often.trades.length, often.openTrades.map(o => o.entryPrice)], [1, [14]])
  })

  it('gives the same live as on history', async () => {
    const body = `
[macd, signal, _] = ta.macd(close, 5, 12, 4)
atr = ta.atr(7)
if ta.crossover(macd, signal)
    strategy.entry("L", strategy.long, comment="up")
if ta.crossunder(macd, signal)
    strategy.entry("S", strategy.short)
strategy.exit("XL", "L", stop=close - 2 * atr, trail_points=100, trail_offset=50)
strategy.exit("XS", "S", loss=150, profit=300)
plot(strategy.position_size)
plot(strategy.equity)`
    const data = walk(300)
    const whole = await test(body, data)
    assert.ok(whole.trades.length > 10)
    const live = await new Run(script(body)).on(data.slice(0, 200))
    const list = data.slice(0, 200)
    await live.on(list)
    for (let i = 200; i < 300; i++) {
      const { open, high, low, close } = data[i]
      for (const [h, l, c] of [[open, open, open], [high, open, high], [high, low, low], [high, low, close]]) {
        list[i] = { ...data[i], high: h, low: l, close: c }
        await live.on(list)
      }
    }
    assert.deepEqual(live.plot(0), whole.run.plot(0))
    assert.deepEqual(live.plot(1), whole.run.plot(1))
    assert.deepEqual(strategyReport(live.indicator)?.trades, whole.trades)
  })

  it('takes settings from the form', async () => {
    const source = script('len = input.int(3)\nif bar_index == 0\n    strategy.entry("L", strategy.long)\nplot(strategy.position_size)', 'default_qty_value=2')
    const { inputs } = new Run(source).template
    assert.equal(inputs[0].title, 'len')
    const size = inputs.findIndex(i => i.title === 'Order size')
    assert.equal(inputs[size].group, 'Properties')
    assert.equal(inputs[size].defval, 2)
    const values = inputs.map(i => i.defval)
    values[size] = 7
    const r = await run(source, flat([10, 10]), values)
    assert.deepEqual(r.plot(), [0, 7])
  })

  it('reports nothing for an indicator', async () => {
    const r = await run('plot(strategy.position_size)', flat([1, 2]))
    assert.equal(strategyReport(r.indicator), null)
    assert.deepEqual(r.plot(), [0, 0])
  })

  it('knows the time of its trades', async () => {
    const t = await test(`
if bar_index == 0
    strategy.entry("L", strategy.long, comment="hello")
if bar_index == 1
    strategy.close_all("bye")
plot(strategy.closedtrades.entry_time(0) - ${START})
plot(strategy.closedtrades.exit_bar_index(0))
plot(strategy.closedtrades.exit_comment(0) == "bye" and strategy.closedtrades.entry_comment(0) == "hello" ? 1 : 0)`, flat([10, 11, 12]))
    assert.equal(t.run.plot(0)[2], HOUR)
    assert.equal(t.run.plot(1)[2], 2)
    assert.equal(t.run.plot(2)[2], 1)
  })
})
