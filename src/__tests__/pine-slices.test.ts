import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'

import type { CandleData } from '../types'
import { strategyReport } from '../scripting/pine'
import { HOUR, HOURLY, Run, SYMBOL, run, walk } from './pine-helpers'

/** With a clock that moves on with every look at it, a run pauses after every few bars. */
const slowClock = (): void => {
  let time = 0
  mock.method(performance, 'now', () => time += 2)
}
/** With a clock that stands still, a run never pauses. */
const stoppedClock = (): void => { mock.method(performance, 'now', () => 0) }

const SCRIPT = `
var total = 0.0
total += close > open ? 1 : -1
fast = ta.ema(close, 5)
plot(total)
plot(ta.sma(fast, 9)[2])
if bar_index % 50 == 0
    label.new(bar_index, high, str.tostring(total))
`

const STRATEGY = `//@version=5
strategy("Cross", overlay=true)
if ta.crossover(ta.sma(close, 5), ta.sma(close, 20))
    strategy.entry("L", strategy.long)
if ta.crossunder(ta.sma(close, 5), ta.sma(close, 20))
    strategy.close("L")
plot(strategy.equity)
`

describe('a long run of Pine Script', () => {
  afterEach(() => { mock.restoreAll() })

  const whole = async (script: string, bars: CandleData[], params?: unknown[]): Promise<Run> => {
    mock.restoreAll()
    stoppedClock()
    return await run(script, bars, params)
  }

  it('gives the same in slices as in one go', async () => {
    const bars = walk(700)
    for (const script of [SCRIPT, STRATEGY]) {
      const expected = await whole(script, bars)
      mock.restoreAll()
      slowClock()
      const sliced = new Run(script)
      let pauses = 0
      const { setTimeout: wait } = globalThis
      mock.method(globalThis, 'setTimeout', (done: () => void) => { pauses++; return wait(done) })
      await sliced.on(bars)
      assert.ok(pauses > 5, `${pauses} pauses`)
      assert.deepEqual(sliced.rows, expected.rows)
      assert.deepEqual(sliced.paint(bars), expected.paint(bars))
      assert.deepEqual(strategyReport(sliced.indicator), strategyReport(expected.indicator))
    }
  })

  it('takes in the ticks and bars that come in meanwhile', async () => {
    const all = walk(500)
    const bars = all.slice(0, 480).map(bar => ({ ...bar }))
    bars[479].close += 5
    slowClock()
    const sliced = new Run(SCRIPT)
    const calls = [sliced.on(bars)]
    await new Promise(resolve => { setTimeout(resolve) })
    bars[479] = all[479]
    calls.push(sliced.on(bars))
    for (const bar of all.slice(480)) {
      bars.push(bar)
      calls.push(sliced.on(bars))
    }
    await Promise.all(calls)
    assert.deepEqual(sliced.rows, (await whole(SCRIPT, all)).rows)
  })

  it('gives up when something else is asked for', async () => {
    const script = 'n = input.int(5, "Length")\nplot(ta.sma(close, n))'
    const bars = walk(600)
    slowClock()
    const sliced = new Run(script)
    const first = sliced.on(bars)
    await new Promise(resolve => { setTimeout(resolve) })
    sliced.indicator.override({ calcParams: [9] })
    const second = sliced.on(bars)
    await first
    const afterFirst = sliced.rows
    await second
    const expected = (await whole(script, bars, [9])).rows
    assert.deepEqual(afterFirst, expected)
    assert.deepEqual(sliced.rows, expected)
  })

  it('starts over when the bars of another symbol are there', async () => {
    const script = 'plot(request.security("ETHUSDT", timeframe.period, close))'
    const bars = walk(400)
    const other = walk(400, HOUR, 11)
    const context = { symbol: SYMBOL, period: HOURLY, requestBars: async () => other }
    stoppedClock()
    const expected = await new Run(script).on(bars, context)
    assert.equal(expected.plot()[0], other[0].close)
    mock.restoreAll()
    slowClock()
    assert.deepEqual((await new Run(script).on(bars, context)).rows, expected.rows)
  })
})
