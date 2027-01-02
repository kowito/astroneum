/** What the tests of Pine Script share. */
import assert from 'node:assert/strict'

import IndicatorImp, { type IndicatorCalcContext, type IndicatorDrawParams } from '../engine/component/Indicator'
import { compilePine, type PineIndicator } from '../scripting/pine'
import type { CandleData, Period, SymbolInfo } from '../types'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const START = Date.UTC(2024, 0, 1) // a Monday
export const SYMBOL: SymbolInfo = { ticker: 'BTCUSDT', exchange: 'BINANCE', pricePrecision: 2 }
export const HOURLY: Period = { multiplier: 1, timespan: 'hour', text: '1H' }

export function random (seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

export function walk (n: number, step = HOUR, seed = 7): CandleData[] {
  const next = random(seed)
  let price = 100
  return Array.from({ length: n }, (_, i) => {
    const open = price
    const close = price = Math.round((open + (next() - 0.49) * 3) * 100) / 100
    return { timestamp: START + i * step, open, high: Math.max(open, close) + next(), low: Math.min(open, close) - next(), close, volume: 100 + Math.floor(next() * 900) }
  })
}

export const flat = (closes: number[]): CandleData[] =>
  closes.map((close, i) => ({ timestamp: START + i * HOUR, open: close, high: close, low: close, close, volume: 1 }))

type Row = Record<string, number | string | undefined>
const HEADER = '//@version=5\nindicator("Test", overlay=true, max_labels_count=500)\n'
export const scripted = (body: string): string => body.startsWith('//@version') ? body : HEADER + body

export class Run {
  readonly template: PineIndicator
  readonly indicator: IndicatorImp<Row>

  constructor (script: string, params?: unknown[], libraries?: (path: string) => string | undefined) {
    this.template = compilePine(scripted(script), undefined, libraries)
    this.indicator = new (IndicatorImp.extend(this.template))() as IndicatorImp<Row>
    if (params !== undefined) this.indicator.override({ calcParams: params })
  }

  async on (bars: CandleData[], context: Partial<IndicatorCalcContext> = {}): Promise<this> {
    await this.indicator.calcImp(bars, 'full', { symbol: SYMBOL, period: HOURLY, ...context })
    return this
  }

  get rows (): Row[] { return this.indicator.result }

  plot (i = 0): Array<number | undefined> { return this.rows.map(r => r[`p${i}`] as number | undefined) }

  /** Everything the script paints in its pane, or on the candles from another pane: canvas calls with the colors they used. */
  paint (bars: CandleData[], how: 'draw' | 'drawOnCandles' = 'draw'): ReturnType<Run['layer']> {
    return how === 'draw' && this.template.overlay ? [...this.layer(bars, 'drawBehindCandles'), ...this.layer(bars, 'draw')] : this.layer(bars, how)
  }

  /** What one of the callbacks paints. */
  layer (bars: CandleData[], how: 'draw' | 'drawOnCandles' | 'drawBehindCandles'): Array<{ call: string, args: unknown[], fill: string, stroke: string }> {
    const calls: Array<{ call: string, args: unknown[], fill: string, stroke: string }> = []
    const state: Record<string, unknown> = { fillStyle: '', strokeStyle: '' }
    const ctx = new Proxy({}, {
      get: (_, name: string) => name in state ? state[name] : (...args: unknown[]) => {
        calls.push({ call: name, args, fill: String(state.fillStyle), stroke: String(state.strokeStyle) })
        if (name === 'measureText') return { width: String(args[0]).length * 7 }
        return { addColorStop: () => { /* ignored */ } }
      },
      set: (_, name: string, value) => { state[name] = value; return true }
    })
    this.indicator[how]!({
      ctx,
      chart: {
        getDataList: () => bars,
        getVisibleRange: () => ({ from: 0, to: bars.length, realFrom: 0, realTo: bars.length + 5 }),
        getBarSpace: () => ({ bar: 10, halfBar: 5, gapBar: 8, halfGapBar: 4 }),
        getStyles: () => ({ yAxis: { tickText: { color: '#929AA5' } } })
      },
      indicator: this.indicator,
      bounding: { width: bars.length * 10, height: 1000 },
      xAxis: { convertToPixel: (i: number) => i * 10 },
      yAxis: { convertToPixel: (v: number) => 1000 - v, isInCandle: () => this.template.overlay }
    } as unknown as IndicatorDrawParams<Row, unknown, unknown>)
    return calls
  }

  texts (bars: CandleData[]): string[] {
    return this.paint(bars).filter(c => c.call === 'fillText').map(c => String(c.args[0]))
  }
}

export const run = async (script: string, bars: CandleData[], params?: unknown[]): Promise<Run> => await new Run(script, params).on(bars)

/** What an expression is on the last of three bars with closes 1, 2, 4. */
export async function value (expression: string, setup = ''): Promise<number | undefined> {
  const r = await run(`${setup}\nplot(${expression})`, flat([1, 2, 4]))
  return r.plot()[2]
}

export async function text (expression: string, setup = ''): Promise<string> {
  const bars = flat([1, 2, 4])
  const r = await run(`${setup}\nif barstate.islast\n    label.new(bar_index, close, ${expression})`, bars)
  return r.texts(bars).join('|')
}

export function closeTo (actual: Array<number | undefined>, expected: Array<number | undefined>, message: string): void {
  assert.equal(actual.length, expected.length, message)
  actual.forEach((v, i) => {
    const e = expected[i]
    if (e === undefined || v === undefined) assert.equal(v, e, `${message}, bar ${i}`)
    else assert.ok(Math.abs(v - e) <= 1e-7 * Math.max(1, Math.abs(e)), `${message}, bar ${i}: ${v} instead of ${e}`)
  })
}

export async function failure (script: string): Promise<string> {
  const bars = flat([1, 2, 4])
  const { error } = console
  console.error = () => { /* expected */ }
  try {
    const r = await run(script, bars)
    return r.texts(bars).join('|')
  } catch (e) {
    return `line ${(e as { line: number }).line}: ${(e as Error).message}`
  } finally {
    console.error = error
  }
}

/** Bars given as [open, high, low, close]. */
export const bars = (...list: Array<[number, number, number, number]>): CandleData[] =>
  list.map(([open, high, low, close], i) => ({ timestamp: START + i * HOUR, open, high, low, close, volume: 100 }))
