import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getIndicatorClass, getSupportedIndicators } from '../engine/extension/indicator/index'
import IndicatorImp from '../engine/component/Indicator'
import type { CandleData } from '../types'

type Row = Record<string, number | undefined>

function bar (i: number, close: number, volume = 10, spread = 1): CandleData {
  return { timestamp: i * 60_000, open: close, high: close + spread, low: close - spread, close, volume }
}

async function run (name: string, data: CandleData[], calcParams?: number[]): Promise<Row[]> {
  const Indicator = getIndicatorClass(name)
  assert.ok(Indicator !== null, name)
  const indicator = new Indicator()
  if (calcParams !== undefined) indicator.override({ calcParams })
  await indicator.calcImp(data)
  return indicator.result as Row[]
}

const last = (rows: Row[]): Row => rows[rows.length - 1]

function near (actual: number | undefined, expected: number, message?: string): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${message ?? ''} ${String(actual)} ≈ ${expected}`)
}

/** Deterministic walk with prices and volumes that leave float residue in rolling sums. */
function walk (n: number, seed = 1): CandleData[] {
  let price = 100
  const random = (): number => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  return Array.from({ length: n }, (_, i) => {
    price = Math.round((price + (random() - 0.5) * 4) * 10) / 10
    return bar(i, price, random() * 3)
  })
}

describe('indicator formulas', () => {
  it('RSI uses Wilder averages and covers the whole 0 to 100 range', async () => {
    // Worked example: the 14-period table in Wilder's "New Concepts", as widely republished.
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
      45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64
    ]
    const rows = await run('RSI', closes.map((c, i) => bar(i, c)), [14])
    assert.equal(rows[13].rsi1, undefined)
    assert.deepEqual(rows.slice(14).map(r => Math.round(r.rsi1 ?? NaN)), [70, 66, 66, 69, 66, 58])

    const rising = await run('RSI', Array.from({ length: 30 }, (_, i) => bar(i, 100 + i)), [14])
    assert.equal(last(rising).rsi1, 100)
    const falling = await run('RSI', Array.from({ length: 30 }, (_, i) => bar(i, 100 - i)), [14])
    assert.equal(last(falling).rsi1, 0)
  })

  it('windowed ratios stay in range once the window has no volume or movement', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const moving = walk(80, seed)
      const price = moving[moving.length - 1].close
      const data = moving.concat(Array.from({ length: 40 }, (_, i) => bar(80 + i, price, 0, 0)))
      assert.equal(last(await run('VWMA', data)).vwma, undefined)
      assert.equal(last(await run('CMF', data)).cmf, undefined)
      assert.equal(last(await run('MFI', data)).mfi, 50)
      assert.equal(last(await run('VR', data)).vr, 0)
      assert.equal(last(await run('CCI', data)).cci, 0)
      assert.equal(last(await run('CORR', data)).corr, 0)
      for (const row of await run('VWMA', data)) {
        assert.ok(row.vwma === undefined || (row.vwma > 50 && row.vwma < 150))
      }
    }
  })

  it('PVT multiplies the price change by volume', async () => {
    const rows = await run('PVT', [bar(0, 100, 5), bar(1, 110, 20), bar(2, 99, 30)])
    near(rows[1].pvt, 0.1 * 20)
    near(rows[2].pvt, 0.1 * 20 - 0.1 * 30)
  })

  it('CR sums over its period, around the previous bar\'s midpoint', async () => {
    const data: CandleData[] = [[10, 8], [12, 9], [11, 7], [13, 10]].map(([high, low], i) => ({ timestamp: i, open: low, high, low, close: high }))
    // Midpoints 9, 10.5, 9: up 3 + 0.5 + 4, down 0 + 3.5 + 0
    near(last(await run('CR', data, [3, 1, 1, 1, 1])).cr, 7.5 / 3.5 * 100)
  })

  it('EMV is the N-bar sum and MAEMV its M-bar average', async () => {
    const data = Array.from({ length: 6 }, (_, i) => bar(i, 100 + i * i, 1e8))
    // One-bar EM = midpoint move * range: 2, 6, 10, 14, 18
    const rows = await run('EMV', data, [2, 3])
    assert.deepEqual(rows.map(r => r.emv), [undefined, undefined, 8, 16, 24, 32])
    assert.deepEqual(rows.map(r => r.maEmv), [undefined, undefined, undefined, undefined, 16, 24])
  })

  it('DEMA and TEMA follow a straight line without lag or overshoot', async () => {
    const ramp = Array.from({ length: 400 }, (_, i) => bar(i, i))
    assert.ok(Math.abs((last(await run('DEMA', ramp)).dema ?? 0) - 399) < 1e-6)
    assert.ok(Math.abs((last(await run('TEMA', ramp)).tema ?? 0) - 399) < 1e-6)
  })

  it('Ichimoku plots both Senkou spans ahead', async () => {
    const data = walk(120)
    const rows = await run('Ichimoku', data)
    const window = data.slice(100 - 26 - 51, 100 - 26 + 1)
    near(rows[100].senkouB, (Math.max(...window.map(b => b.high)) + Math.min(...window.map(b => b.low))) / 2)
    near(rows[100].senkouA, ((rows[74].tenkan ?? 0) + (rows[74].kijun ?? 0)) / 2)
    assert.equal(rows[52 - 1 + 26 - 1].senkouB, undefined)
  })

  it('ZigZag has a value on every bar between two pivots', async () => {
    const data = Array.from({ length: 80 }, (_, i) => bar(i, 100 + 20 * Math.sin(i / 6), 1, 0))
    const values = (await run('ZZ', data)).map(r => r.zigzag)
    const first = values.findIndex(v => v !== undefined)
    const end = values.length - [...values].reverse().findIndex(v => v !== undefined)
    assert.ok(end - first > 30)
    assert.ok(values.slice(first, end).every(v => v !== undefined))
  })

  it('SAR accelerates the same way in both directions', async () => {
    const data = walk(300)
    const mirrored = data.map(b => ({ ...b, high: 200 - b.low, low: 200 - b.high, close: 200 - b.close }))
    const up = await run('SAR', data)
    const down = await run('SAR', mirrored)
    // The first bars differ: the indicator always starts by assuming a downtrend.
    for (let i = 150; i < data.length; i++) near(200 - (down[i].sar ?? 0), up[i].sar ?? NaN, `bar ${i}`)
  })

  it('AVP falls back to the typical price without turnover', async () => {
    near(last(await run('AVP', [bar(0, 100, 1), bar(1, 200, 3)])).avp, 175)
  })

  it('AMA measures efficiency over N changes', async () => {
    const closes = [10, 11, 12, 11]
    const rows = await run('AMA', closes.map((c, i) => bar(i, c)), [3])
    const efficiency = Math.abs(11 - 10) / 3
    const smoothing = (efficiency * (2 / 3 - 2 / 31) + 2 / 31) ** 2
    near(rows[3].ama, 11 + smoothing * (11 - 11))
    near(rows[2].ama, 11)
  })

  it('ROC and TRIX start once they have a value to compare with', async () => {
    const data = Array.from({ length: 12 }, (_, i) => bar(i, 100 + i))
    const roc = await run('ROC', data, [3, 2])
    assert.equal(roc[2].roc, undefined)
    near(roc[3].roc, 3)
    near(roc[4].maRoc, (3 + 3 / 101 * 100) / 2)
    const trix = await run('TRIX', data, [2, 2])
    assert.equal(trix[3].trix, undefined)
    assert.ok((trix[4].trix ?? 0) > 0)
    near(trix[5].maTrix, ((trix[4].trix ?? 0) + (trix[5].trix ?? 0)) / 2)
  })

  it('BBI averages however many periods it is given', async () => {
    near(last(await run('BBI', Array.from({ length: 30 }, (_, i) => bar(i, 50)), [3, 6])).bbi, 50)
  })

  it('HV needs two returns', async () => {
    assert.equal(last(await run('HV', walk(20), [1])).hv, undefined)
  })

  it('VOL titles its averages with their real periods', () => {
    const Vol = getIndicatorClass('VOL')
    assert.ok(Vol !== null)
    const { calcParams, figures } = new Vol()
    assert.deepEqual(figures.slice(0, 3).map(f => f.title), calcParams.map(p => `MA${String(p)}: `))
  })

  describe('VWAP', () => {
    const HOUR = 3_600_000
    /** Flat bars, so that the average of a day is easy to tell. */
    const bars = (times: number[], price: (i: number) => number): CandleData[] =>
      times.map((timestamp, i) => ({ ...bar(0, price(i), 10, 0), timestamp }))
    const vwap = async (data: CandleData[], timezone?: string): Promise<Array<number | undefined>> => {
      const Indicator = getIndicatorClass('VWAP')
      assert.ok(Indicator !== null)
      const indicator = new Indicator()
      await indicator.calcImp(data, 'full', { symbol: { ticker: 'A', timezone }, period: null })
      return (indicator.result as Row[]).map(row => row.vwap)
    }
    const every = (from: number, hours: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i * hours * HOUR)

    it('starts again with every UTC day', async () => {
      const data = bars(every(Date.UTC(2026, 0, 5, 22), 1, 4), i => [10, 20, 40, 60][i])
      assert.deepEqual(await vwap(data), [10, 15, 40, 50])
    })

    it('goes by the time zone of the symbol, also when the clocks change', async () => {
      // 23:00 to 02:00 UTC is one evening in New York, whose day ends at 05:00 in winter and 04:00 in summer
      assert.deepEqual(await vwap(bars(every(Date.UTC(2026, 0, 5, 23), 1, 4), i => [10, 20, 30, 40][i]), 'America/New_York'), [10, 15, 20, 25])
      // 8 March 2026: the day is 23 hours long, from 05:00 to 04:00 UTC
      const data = bars(every(Date.UTC(2026, 2, 8, 4), 1, 25), i => i)
      const values = await vwap(data, 'America/New_York')
      assert.deepEqual([values[0], values[1], values[23], values[24]], [0, 1, 12, 24])
    })

    it('goes by UTC when the time zone is unknown', async () => {
      assert.deepEqual(await vwap(bars(every(Date.UTC(2026, 0, 5, 23), 1, 2), i => [10, 20][i]), 'Mars/Olympus'), [10, 20])
    })

    it('sums up daily bars over the whole chart', async () => {
      const data = bars(every(Date.UTC(2026, 2, 6, 5), 24, 3), i => [10, 20, 30][i])
      data[2].timestamp -= HOUR // midnight in New York after the clocks went forward
      assert.deepEqual(await vwap(data, 'America/New_York'), [10, 15, 20])
    })
  })

  it('every built-in accepts a period of 1', async () => {
    for (const name of getSupportedIndicators()) {
      const Indicator = getIndicatorClass(name)
      assert.ok(Indicator !== null)
      const defaults = new Indicator().calcParams as number[]
      for (let i = 0; i < defaults.length; i++) {
        const indicator: InstanceType<typeof Indicator> = new Indicator()
        indicator.override({ calcParams: defaults.map((p, k) => k === i ? 1 : p) })
        assert.equal(await indicator.calcImp(walk(150)), true, `${name} param ${i}`)
      }
    }
  })

  it('every built-in survives short, flat and volume-less data', async () => {
    for (const name of getSupportedIndicators()) {
      for (const data of [walk(1), walk(3), walk(30).map(({ volume, ...rest }) => rest), Array.from({ length: 120 }, (_, i) => bar(i, 50, 0, 0))]) {
        for (const row of await run(name, data)) {
          for (const [key, value] of Object.entries(row)) {
            assert.ok(value === undefined || Number.isFinite(value), `${name}.${key} on ${data.length} bars: ${value}`)
          }
        }
      }
    }
  })
})

describe('IndicatorImp', () => {
  const Custom = (calc: () => unknown[] | Promise<unknown[]>): IndicatorImp =>
    new (IndicatorImp.extend({ name: 'CUSTOM', figures: [], calc }))()

  it('ignores an async result that lands after a newer one', async () => {
    const resolvers: Array<(rows: unknown[]) => void> = []
    const indicator = Custom(async () => await new Promise<unknown[]>(resolve => { resolvers.push(resolve) }))
    const first = indicator.calcImp([])
    const second = indicator.calcImp([])
    resolvers[1](['new'])
    assert.equal(await second, true)
    resolvers[0](['old'])
    assert.equal(await first, false)
    assert.deepEqual(indicator.result, ['new'])
  })

  it('does not chain the snapshots of earlier overrides', () => {
    const indicator = Custom(() => [])
    for (let i = 0; i < 5; i++) indicator.override({ calcParams: [i] })
    const previous = (indicator as unknown as { _prevIndicator: Record<string, unknown> })._prevIndicator
    assert.deepEqual(previous.calcParams, [3])
    assert.equal('_prevIndicator' in previous, false)
  })
})
