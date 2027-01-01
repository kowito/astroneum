/**
 * A live tick calculates only the newest bar of an indicator again. Whatever the
 * ticks and new bars were, the rows have to be those of a fresh calculation.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getIndicatorClass, getSupportedIndicators } from '../engine/extension/indicator/index'
import type { IndicatorCalcContext } from '../engine/component/Indicator'
import type { CandleData } from '../types'
import { random } from './pine-helpers'

type Market = 'normal' | 'flat' | 'no volume' | 'jumpy' | 'daily'
const MARKETS: Market[] = ['normal', 'flat', 'no volume', 'jumpy', 'daily']
const HOUR = 3_600_000

/** Short periods reach every branch within a few bars, and averages over one value read their own row. */
const PARAMS: Record<string, unknown[][]> = {
  BOLL: [[3, 2]], MACD: [[2, 4, 3]], CR: [[1, 1, 2, 3, 4], [10, 5, 7, 9, 11]], DMA: [[5, 3, 1]], DMI: [[3, 1]], EMV: [[1, 1], [3, 4]],
  HMA: [[1], [9]], Ichimoku: [[2, 3, 4], [1, 1, 1]], ZZ: [[0.5], [3]], TRIX: [[1, 1], [2, 3]], VR: [[1, 1], [4, 1]], SAR: [[5, 5, 50]],
  KDJ: [[1, 1, 1], [5, 2, 4]], MTM: [[1, 1]], ROC: [[2, 1]], PSY: [[1, 1]], OBV: [[1]], HV: [[1], [2]], AO: [[7, 3]], BBI: [[2, 4]]
}

function createMarket (market: Market, next: () => number): (previous: CandleData | undefined, timestamp: number) => CandleData {
  return (previous, timestamp) => {
    const open = previous?.close ?? 100
    if (market === 'flat' && next() < 0.8) return { timestamp, open, high: open, low: open, close: open, volume: next() < 0.5 ? 0 : 5 }
    const close = Math.max(1, Math.round((open + (next() - 0.5) * (market === 'jumpy' ? 14 : 2)) * 100) / 100)
    const bar: CandleData = { timestamp, open, close, high: Math.max(open, close) + next(), low: Math.max(0.5, Math.min(open, close) - next()) }
    if (market !== 'no volume' || next() < 0.3) bar.volume = Math.floor(next() * 900)
    return bar
  }
}

async function rowsOf (name: string, params: unknown[] | undefined, bars: CandleData[], context: IndicatorCalcContext): Promise<unknown[]> {
  const indicator = new (getIndicatorClass(name)!)()
  if (params !== undefined) indicator.override({ calcParams: params })
  await indicator.calcImp(bars, 'full', context)
  return indicator.result
}

describe('indicators on live ticks', () => {
  for (const name of getSupportedIndicators()) {
    it(`${name} equals a fresh calculation`, async () => {
      const next = random(11)
      for (const market of MARKETS) {
        for (const params of [undefined, ...(PARAMS[name] ?? [])]) {
          const create = createMarket(market, next)
          const gap = market === 'daily' ? 24 * HOUR : 7 * HOUR
          const context: IndicatorCalcContext = { symbol: { ticker: 'X', timezone: market === 'jumpy' ? 'America/New_York' : undefined }, period: null }
          const bars: CandleData[] = []
          let time = Date.UTC(2024, 2, 1)
          const add = (after = gap): void => { bars.push(create(bars.at(-1), time += after)) }

          const live = new (getIndicatorClass(name)!)()
          if (params !== undefined) live.override({ calcParams: params })
          await live.calcImp(bars, 'full', context)
          for (let i = 0; i < 120; i++) {
            const newest = bars.at(-1)
            if (newest !== undefined && next() < 0.55) Object.assign(newest, create(bars.at(-2), newest.timestamp))
            else add()
            if (next() < 0.05) add() // two at once
            if (market === 'daily' && i === 100) add(HOUR) // not daily after all
            await live.calcImp(bars, 'tail', context)
            if (i % 5 === 0 || i > 110) {
              assert.deepEqual(live.result, await rowsOf(name, params, bars.map(bar => ({ ...bar })), context), `${market}, ${JSON.stringify(params)}, ${bars.length} bars`)
            }
          }
        }
      }
    })
  }

  it('starts again when parameters or bars change', async () => {
    const next = random(5)
    const create = createMarket('normal', next)
    const context: IndicatorCalcContext = { symbol: null, period: null }
    const bars = Array.from({ length: 50 }, (_, i) => create(undefined, i * HOUR))
    const live = new (getIndicatorClass('ATR')!)()
    await live.calcImp(bars, 'full', context)

    live.override({ calcParams: [3] })
    await live.calcImp(bars, 'tail', context)
    assert.deepEqual(live.result, await rowsOf('ATR', [3], bars, context))

    const older = [create(undefined, -HOUR), ...bars]
    await live.calcImp(older, 'full', context)
    assert.deepEqual(live.result, await rowsOf('ATR', [3], older, context))

    await live.calcImp([], 'full', context)
    assert.deepEqual(live.result, [])
  })
})
