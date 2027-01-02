import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, describe, it } from 'node:test'
import vm from 'node:vm'

import movingAverage from '../engine/extension/indicator/movingAverage'
import exponentialMovingAverage from '../engine/extension/indicator/exponentialMovingAverage'
import relativeStrengthIndex from '../engine/extension/indicator/relativeStrengthIndex'
import bollingerBands from '../engine/extension/indicator/bollingerBands'
import volume from '../engine/extension/indicator/volume'
import movingAverageConvergenceDivergence from '../engine/extension/indicator/movingAverageConvergenceDivergence'
import type { IndicatorTemplate } from '../engine/component/Indicator'
import { createKernel, runKernel, type IndicatorKind } from '../engine/workers/TypedArrayIndicators'
import workerSource from '../engine/workers/indicatorWorkerSource.generated'
import { IndicatorWorkerPool } from '../engine/workers/IndicatorWorkerPool'
import { configureIndicatorWorkers, setIndicatorWorkerPoolFactory, withWorkerOffload } from '../engine/workers/indicatorOffload'
// @ts-expect-error — plain JS build script without type declarations
import { generate, OUTPUT } from '../../scripts/gen-indicator-worker.mjs'
import type { CandleData } from '../types'

type Template = IndicatorTemplate<any, any, any>

const TEMPLATES: Record<IndicatorKind, Template> = {
  MA: movingAverage,
  EMA: exponentialMovingAverage,
  RSI: relativeStrengthIndex,
  BOLL: bollingerBands,
  VOL: volume,
  MACD: movingAverageConvergenceDivergence
}

const PARAM_SETS: Record<IndicatorKind, number[][]> = {
  MA: [[5, 10, 30, 60], [1], [3, 7]],
  EMA: [[6, 12, 20], [1], [9, 26]],
  RSI: [[6, 12, 24], [1], [14]],
  BOLL: [[20, 2], [5, 2.5], [1, 3]],
  VOL: [[5, 10, 20], [1], [7, 25, 99]],
  MACD: [[12, 26, 9], [1, 1, 1], [5, 35, 5], [26, 12, 9]]
}

/** The series a kernel reads: volume for VOL, close otherwise. */
function seriesOf (kind: IndicatorKind, bars: CandleData[]): (i: number) => number {
  return kind === 'VOL' ? i => bars[i].volume ?? 0 : i => bars[i].close
}

function seeded (seed: number): () => number {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

function makeBars (n: number, seed = 1, closeOf?: (i: number, rnd: () => number) => number): CandleData[] {
  const rnd = seeded(seed)
  let price = 1000
  return Array.from({ length: n }, (_, i) => {
    price = closeOf !== undefined ? closeOf(i, rnd) : price + (rnd() - 0.5) * 8
    return { timestamp: i * 60_000, open: price - 0.5, high: price + 1, low: price - 1, close: price, volume: Math.round(rnd() * 1000) }
  })
}

// Edge cases for RSI: no changes at all, only losses before the first gain, and
// repeated equal closes.
const DATASETS: Array<[string, CandleData[]]> = [
  ['random walk', makeBars(400, 7)],
  ['flat', makeBars(60, 1, () => 50)],
  ['falling then rising', makeBars(80, 1, i => (i < 30 ? 100 - i : 70 + (i - 30) * 2))],
  ['steps', makeBars(120, 3, (i, r) => Math.round(r() * 4) + 100)],
  ['shorter than the period', makeBars(3, 9)]
]

function mockIndicator (template: Template, params: number[]): any {
  const figures = template.regenerateFigures?.(params) ?? template.figures
  return { calcParams: params, figures, result: [] }
}

function kernelRows (kind: IndicatorKind, params: number[], indicator: any, bars: CandleData[]): unknown[] {
  const kernel = createKernel(kind, params)
  const keys = kind === 'BOLL' ? ['up', 'mid', 'dn'] : indicator.figures.map((f: { key: string }) => f.key)
  const { outputs } = runKernel(kernel, seriesOf(kind, bars), bars.length)
  return bars.map((bar, i) => {
    const row: Record<string, number> = {}
    for (let s = 0; s < kernel.outputs; s++) {
      if (i >= kernel.firstIndex(s)) row[keys[s]] = outputs[s][i]
    }
    if (kind === 'VOL') Object.assign(row, { volume: bar.volume ?? 0, open: bar.open, close: bar.close })
    return row
  })
}

function nextBar (bars: CandleData[], close: number): CandleData {
  const t = bars[bars.length - 1].timestamp + 60_000
  return { timestamp: t, open: close, high: close + 1, low: close - 1, close, volume: Math.round(close) % 700 }
}

describe('indicator kernels', () => {
  for (const kind of Object.keys(TEMPLATES) as IndicatorKind[]) {
    it(`${kind} is bit-identical to the engine template`, () => {
      for (const params of PARAM_SETS[kind]) {
        for (const [name, bars] of DATASETS) {
          const indicator = mockIndicator(TEMPLATES[kind], params)
          const expected = TEMPLATES[kind].calc(bars, indicator)
          assert.deepStrictEqual(kernelRows(kind, params, indicator, bars), expected, `${kind}(${params}) on ${name}`)
        }
      }
    })
  }
})

describe('generated worker source', () => {
  it('is up to date with indicatorWorker.entry.ts and the kernels', async () => {
    assert.equal(readFileSync(OUTPUT as string, 'utf8'), await generate(), 'run `pnpm gen:worker`')
  })

  it('computes the same outputs as the main-thread kernels', () => {
    const replies: any[] = []
    const scope: any = { onmessage: null, postMessage: (message: unknown) => { replies.push(message) } }
    vm.runInNewContext(workerSource, { self: scope, Float64Array })
    const bars = makeBars(300, 5)
    for (const kind of Object.keys(TEMPLATES) as IndicatorKind[]) {
      const params = PARAM_SETS[kind][0]
      scope.onmessage({ data: { id: 1, kind, params, closes: Float64Array.from(bars, (_, i) => seriesOf(kind, bars)(i)) } })
      const reply = replies.pop()
      const expected = runKernel(createKernel(kind, params), seriesOf(kind, bars), bars.length)
      // Array.from: the reply's arrays come from the vm realm, which deepStrictEqual would compare by prototype.
      assert.deepStrictEqual(Array.from(reply.outputs as Float64Array[], o => Array.from(o)), expected.outputs.map(o => Array.from(o)), kind)
      assert.deepStrictEqual(Array.from(reply.stateBeforeLast as number[]), expected.stateBeforeLast, `${kind} state`)
    }
  })
})

describe('IndicatorWorkerPool', () => {
  const realWorker = (globalThis as any).Worker
  afterEach(() => { (globalThis as any).Worker = realWorker })

  class FakeWorker {
    static mode: 'answer' | 'silent' | 'throw' = 'answer'
    onmessage: ((e: { data: unknown }) => void) | null = null
    onerror: ((e: unknown) => void) | null = null
    onmessageerror: (() => void) | null = null
    constructor () { if (FakeWorker.mode === 'throw') throw new Error('blocked by CSP') }
    postMessage (job: any): void {
      if (FakeWorker.mode !== 'answer') return
      const run = runKernel(createKernel(job.kind, job.params), i => job.closes[i], job.closes.length)
      setTimeout(() => this.onmessage?.({ data: { id: job.id, ...run } }), 0)
    }
    terminate (): void {}
  }

  it('starts dead and rejects at once when workers cannot be created', async () => {
    (globalThis as any).Worker = FakeWorker
    FakeWorker.mode = 'throw'
    const pool = new IndicatorWorkerPool(2)
    assert.equal(pool.alive, false)
    await assert.rejects(pool.run('MA', [5], new Float64Array(10)), /unavailable/)
  })

  it('answers jobs, and rejects everything when a worker times out', async () => {
    (globalThis as any).Worker = FakeWorker
    FakeWorker.mode = 'answer'
    const pool = new IndicatorWorkerPool(2, 50)
    const result = await pool.run('EMA', [3], Float64Array.from([1, 2, 3, 4, 5]))
    assert.equal(result.outputs[0][4], runKernel(createKernel('EMA', [3]), i => i + 1, 5).outputs[0][4])
    FakeWorker.mode = 'silent'
    await assert.rejects(pool.run('EMA', [3], new Float64Array(5)), /timed out/)
    assert.equal(pool.alive, false)
  })

  it('rejects pending jobs on destroy', async () => {
    (globalThis as any).Worker = FakeWorker
    FakeWorker.mode = 'silent'
    const pool = new IndicatorWorkerPool(1, 10_000)
    const job = pool.run('MA', [2], new Float64Array(4))
    pool.destroy()
    await assert.rejects(job, /destroyed/)
  })
})

describe('withWorkerOffload', () => {
  afterEach(() => {
    configureIndicatorWorkers({ enabled: false, minBars: 20_000 })
    setIndicatorWorkerPoolFactory(null)
  })

  /** A pool stand-in that computes synchronously and counts jobs. */
  function fakePool (delayMs: (job: number) => number = () => 0): { runs: number, factory: () => Promise<any> } {
    const state = { runs: 0, factory: async () => await Promise.resolve(pool) }
    const pool = {
      alive: true,
      destroy: () => {},
      run: async (kind: IndicatorKind, params: number[], closes: Float64Array) => {
        const job = ++state.runs
        const run = runKernel(createKernel(kind, params), i => closes[i], closes.length)
        await new Promise(resolve => setTimeout(resolve, delayMs(job)))
        return run
      }
    }
    return state
  }

  for (const kind of Object.keys(TEMPLATES) as IndicatorKind[]) {
    it(`${kind}: full run in a worker, then ticks and new bars step only the tail`, async () => {
      const pool = fakePool()
      setIndicatorWorkerPoolFactory(pool.factory)
      configureIndicatorWorkers({ enabled: true, minBars: 50 })
      const template = TEMPLATES[kind]
      const wrapped = withWorkerOffload(template, kind)
      const params = PARAM_SETS[kind][0]
      const indicator = mockIndicator(template, params)
      const bars = makeBars(200, 11)

      assert.deepStrictEqual(await wrapped.calc(bars, indicator), template.calc(bars, indicator), 'full')
      assert.equal(pool.runs, 1)

      bars[bars.length - 1].close += 3.25 // tick
      assert.deepStrictEqual(await wrapped.calc(bars, indicator), template.calc(bars, indicator), 'tick')

      bars.push(nextBar(bars, 990)) // new bar
      bars.push(nextBar(bars, 995))
      bars[bars.length - 1].close -= 2 // and a tick on it
      assert.deepStrictEqual(await wrapped.calc(bars, indicator), template.calc(bars, indicator), 'append')
      assert.equal(pool.runs, 1, 'ticks and appends stay on the main thread')
    })
  }

  it('clears stale values at once when the data changes, then fills them', async () => {
    setIndicatorWorkerPoolFactory(fakePool().factory)
    configureIndicatorWorkers({ enabled: true, minBars: 50 })
    const wrapped = withWorkerOffload(exponentialMovingAverage, 'EMA')
    const indicator = mockIndicator(exponentialMovingAverage, [6, 12, 20])
    indicator.result = await wrapped.calc(makeBars(100, 1), indicator)
    const otherSymbol = makeBars(100, 2)
    const pending = wrapped.calc(otherSymbol, indicator)
    assert.deepStrictEqual(indicator.result, [], 'previous symbol values cleared before the worker answers')
    assert.deepStrictEqual(await pending, exponentialMovingAverage.calc(otherSymbol, indicator))
  })

  it('never lets an older full run land after a newer one', async () => {
    const pool = fakePool(job => (job === 1 ? 40 : 0)) // first job is slow
    setIndicatorWorkerPoolFactory(pool.factory)
    configureIndicatorWorkers({ enabled: true, minBars: 50 })
    const wrapped = withWorkerOffload(movingAverage, 'MA')
    const indicator = mockIndicator(movingAverage, [5, 10])
    const a = makeBars(100, 1)
    const b = makeBars(100, 2)
    const [first, second] = await Promise.all([wrapped.calc(a, indicator), wrapped.calc(b, indicator)])
    const expected = movingAverage.calc(b, indicator)
    assert.deepStrictEqual(second, expected)
    assert.deepStrictEqual(first, expected, 'the slow, older run resolves to the newest result')
  })

  const settle = async (ms = 20): Promise<void> => { await new Promise(resolve => setTimeout(resolve, ms)) }

  it('keeps the right state when bars arrive during a full run', async () => {
    for (const kind of Object.keys(TEMPLATES) as IndicatorKind[]) {
      setIndicatorWorkerPoolFactory(fakePool(() => 5).factory)
      configureIndicatorWorkers({ enabled: true, minBars: 50 })
      const wrapped = withWorkerOffload(TEMPLATES[kind], kind)
      const indicator = mockIndicator(TEMPLATES[kind], PARAM_SETS[kind][0])
      const bars = makeBars(100, 3)
      const first = wrapped.calc(bars, indicator)
      await settle(1) // the worker has its copy of the data
      bars.push(nextBar(bars, 980))
      const second = wrapped.calc(bars, indicator)
      await first
      const expected = TEMPLATES[kind].calc(bars, indicator)
      assert.deepStrictEqual(await second, expected, kind)
      bars[bars.length - 1].close += 1
      assert.deepStrictEqual(await wrapped.calc(bars, indicator), TEMPLATES[kind].calc(bars, indicator), `${kind} tick`)
    }
  })

  it('ends on the newest params when they change twice during a run', async () => {
    setIndicatorWorkerPoolFactory(fakePool(() => 5).factory)
    configureIndicatorWorkers({ enabled: true, minBars: 50 })
    const wrapped = withWorkerOffload(movingAverage, 'MA')
    const indicator = mockIndicator(movingAverage, [5])
    const bars = makeBars(100, 3)
    const results = [wrapped.calc(bars, indicator)]
    for (const period of [10, 30]) {
      indicator.calcParams = [period]
      results.push(wrapped.calc(bars, indicator))
    }
    await Promise.all(results)
    assert.deepStrictEqual(await results[2], movingAverage.calc(bars, indicator))
  })

  it('writes MACD under its own keys whatever the figure order', () => {
    const wrapped = withWorkerOffload(movingAverageConvergenceDivergence, 'MACD')
    const indicator = mockIndicator(movingAverageConvergenceDivergence, [12, 26, 9])
    indicator.figures = [...indicator.figures].reverse()
    const bars = makeBars(100, 3)
    assert.deepStrictEqual(wrapped.calc(bars, indicator), movingAverageConvergenceDivergence.calc(bars, indicator))
  })

  it('recomputes every row when the figure keys change', () => {
    const wrapped = withWorkerOffload(movingAverage, 'MA')
    const indicator = mockIndicator(movingAverage, [5])
    const bars = makeBars(100, 3)
    wrapped.calc(bars, indicator)
    indicator.figures = [{ key: 'renamed', title: '', type: 'line' }]
    assert.deepStrictEqual(wrapped.calc(bars, indicator), movingAverage.calc(bars, indicator))
  })

  it('keeps using workers after the options change during a run', async () => {
    let reject: (reason: Error) => void = () => {}
    const pools: number[] = []
    setIndicatorWorkerPoolFactory(async size => {
      pools.push(size)
      const broken = pools.length === 1
      return await Promise.resolve({
        alive: true,
        destroy: () => { reject(new Error('destroyed')) },
        run: async (kind: IndicatorKind, params: number[], closes: Float64Array) => await new Promise((resolve, _reject) => {
          if (broken) reject = _reject
          else resolve(runKernel(createKernel(kind, params), i => closes[i], closes.length))
        })
      } as any)
    })
    configureIndicatorWorkers({ enabled: true, minBars: 50, maxWorkers: 1 })
    const wrapped = withWorkerOffload(movingAverage, 'MA')
    const indicator = mockIndicator(movingAverage, [5])
    const pending = wrapped.calc(makeBars(100, 1), indicator)
    await settle(1)
    configureIndicatorWorkers({ enabled: true, minBars: 50, maxWorkers: 2 })
    await pending
    await wrapped.calc(makeBars(100, 2), indicator)
    assert.deepEqual(pools, [1, 2])
  })

  it('falls back to the main thread when the worker fails, and stops using workers', async () => {
    let runs = 0
    setIndicatorWorkerPoolFactory(async () => await Promise.resolve({
      alive: true, destroy: () => {}, run: async () => { runs++; throw new Error('boom') }
    } as any))
    configureIndicatorWorkers({ enabled: true, minBars: 50 })
    const wrapped = withWorkerOffload(relativeStrengthIndex, 'RSI')
    const indicator = mockIndicator(relativeStrengthIndex, [6, 12, 24])
    const bars = makeBars(120, 4)
    assert.deepStrictEqual(await wrapped.calc(bars, indicator), relativeStrengthIndex.calc(bars, indicator))
    assert.deepStrictEqual(await wrapped.calc(makeBars(120, 5), indicator), relativeStrengthIndex.calc(makeBars(120, 5), indicator))
    assert.equal(runs, 1)
  })

  for (const kind of Object.keys(TEMPLATES) as IndicatorKind[]) {
    it(`${kind}: without workers, a full run is synchronous and ticks and new bars step from it`, () => {
      const template = TEMPLATES[kind]
      const wrapped = withWorkerOffload(template, kind)
      const params = PARAM_SETS[kind][0]
      const indicator = mockIndicator(template, params)
      const bars = makeBars(200, 13)
      const full = wrapped.calc(bars, indicator)
      assert.ok(Array.isArray(full), 'synchronous')
      assert.deepStrictEqual(full, template.calc(bars, indicator), 'full')

      bars[bars.length - 1] = { ...bars[bars.length - 1], close: bars[bars.length - 1].close + 2.5, volume: 321 } // tick replaces the bar
      const ticked = wrapped.calc(bars, indicator)
      assert.equal(ticked, full, 'the same rows array is updated in place')
      assert.deepStrictEqual(ticked, template.calc(bars, indicator), 'tick')

      bars.push(nextBar(bars, 1010))
      bars.push(nextBar(bars, 1003))
      bars[bars.length - 1].close -= 1 // and a tick on the new bar
      assert.deepStrictEqual(wrapped.calc(bars, indicator), template.calc(bars, indicator), 'append')

      const other = makeBars(150, 14) // new array: a full run again
      assert.deepStrictEqual(wrapped.calc(other, indicator), template.calc(other, indicator), 'new data')
    })
  }

  it('stays synchronous when disabled or below minBars, and uses the template for unsupported params', () => {
    const wrapped = withWorkerOffload(bollingerBands, 'BOLL')
    const bars = makeBars(100, 6)
    const indicator = mockIndicator(bollingerBands, [20, 2])
    assert.ok(Array.isArray(wrapped.calc(bars, indicator)), 'disabled → synchronous result')
    configureIndicatorWorkers({ enabled: true, minBars: 500 })
    assert.ok(Array.isArray(wrapped.calc(bars, indicator)), 'below minBars → synchronous result')
    configureIndicatorWorkers({ enabled: true, minBars: 10 })
    // The kernels only take integer periods; anything else goes to the template's own calc.
    const sentinel = [{ up: 1, mid: 2, dn: 3 }]
    const stubbed = withWorkerOffload({ ...bollingerBands, calc: () => sentinel }, 'BOLL')
    assert.equal(stubbed.calc(bars, mockIndicator(bollingerBands, [20.5, 2])), sentinel, 'non-integer period → template')
  })
})
