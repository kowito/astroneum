import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import IndicatorImp, { type IndicatorCalcContext, type IndicatorDrawParams } from '../engine/component/Indicator'
import { getIndicatorClass } from '../engine/extension/indicator/index'
import ScriptEngine from '../scripting/ScriptEngine'
import { compilePine, isPineScript, type PineIndicator } from '../scripting/pine'
import type { CandleData, Period, SymbolInfo } from '../types'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const HOUR = 3_600_000
const DAY = 24 * HOUR
const START = Date.UTC(2024, 0, 1) // a Monday
const SYMBOL: SymbolInfo = { ticker: 'BTCUSDT', exchange: 'BINANCE', pricePrecision: 2 }
const HOURLY: Period = { multiplier: 1, timespan: 'hour', text: '1H' }

function random (seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

function walk (n: number, step = HOUR, seed = 7): CandleData[] {
  const next = random(seed)
  let price = 100
  return Array.from({ length: n }, (_, i) => {
    const open = price
    const close = price = Math.round((open + (next() - 0.49) * 3) * 100) / 100
    return { timestamp: START + i * step, open, high: Math.max(open, close) + next(), low: Math.min(open, close) - next(), close, volume: 100 + Math.floor(next() * 900) }
  })
}

const flat = (closes: number[]): CandleData[] =>
  closes.map((close, i) => ({ timestamp: START + i * HOUR, open: close, high: close, low: close, close, volume: 1 }))

type Row = Record<string, number | string | undefined>
const HEADER = '//@version=5\nindicator("Test", overlay=true, max_labels_count=500)\n'
const scripted = (body: string): string => body.startsWith('//@version') ? body : HEADER + body

class Run {
  readonly template: PineIndicator
  readonly indicator: IndicatorImp<Row>

  constructor (script: string, params?: unknown[]) {
    this.template = compilePine(scripted(script))
    this.indicator = new (IndicatorImp.extend(this.template))() as IndicatorImp<Row>
    if (params !== undefined) this.indicator.override({ calcParams: params })
  }

  async on (bars: CandleData[], context: Partial<IndicatorCalcContext> = {}): Promise<this> {
    await this.indicator.calcImp(bars, 'full', { symbol: SYMBOL, period: HOURLY, ...context })
    return this
  }

  get rows (): Row[] { return this.indicator.result }

  plot (i = 0): Array<number | undefined> { return this.rows.map(r => r[`p${i}`] as number | undefined) }

  /** Everything the script paints: canvas calls with the colors they used. */
  paint (bars: CandleData[]): Array<{ call: string, args: unknown[], fill: string, stroke: string }> {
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
    this.indicator.draw!({
      ctx,
      chart: {
        getDataList: () => bars,
        getVisibleRange: () => ({ from: 0, to: bars.length, realFrom: 0, realTo: bars.length + 5 }),
        getBarSpace: () => ({ bar: 10, halfBar: 5, gapBar: 8, halfGapBar: 4 })
      },
      indicator: this.indicator,
      bounding: { width: bars.length * 10, height: 1000 },
      xAxis: { convertToPixel: (i: number) => i * 10 },
      yAxis: { convertToPixel: (v: number) => 1000 - v }
    } as unknown as IndicatorDrawParams<Row, unknown, unknown>)
    return calls
  }

  texts (bars: CandleData[]): string[] {
    return this.paint(bars).filter(c => c.call === 'fillText').map(c => String(c.args[0]))
  }
}

const run = async (script: string, bars: CandleData[], params?: unknown[]): Promise<Run> => await new Run(script, params).on(bars)

/** What an expression is on the last of three bars with closes 1, 2, 4. */
async function value (expression: string, setup = ''): Promise<number | undefined> {
  const r = await run(`${setup}\nplot(${expression})`, flat([1, 2, 4]))
  return r.plot()[2]
}

async function text (expression: string, setup = ''): Promise<string> {
  const bars = flat([1, 2, 4])
  const r = await run(`${setup}\nif barstate.islast\n    label.new(bar_index, close, ${expression})`, bars)
  return r.texts(bars).join('|')
}

function closeTo (actual: Array<number | undefined>, expected: Array<number | undefined>, message: string): void {
  assert.equal(actual.length, expected.length, message)
  actual.forEach((v, i) => {
    const e = expected[i]
    if (e === undefined || v === undefined) assert.equal(v, e, `${message}, bar ${i}`)
    else assert.ok(Math.abs(v - e) <= 1e-7 * Math.max(1, Math.abs(e)), `${message}, bar ${i}: ${v} instead of ${e}`)
  })
}

async function failure (script: string): Promise<string> {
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

// ---------------------------------------------------------------------------

describe('Pine Script v5: language', () => {
  it('recognises Pine scripts', () => {
    assert.ok(isPineScript('// by me\n//@version=5\nplot(close)'))
    assert.ok(isPineScript('indicator("x")\nplot(close)'))
    assert.ok(!isPineScript("study('x')\nplot(close)"))
    assert.ok(!isPineScript("const indicator = 1\nplot(close)"))
  })

  it('keeps v5 number rules', async () => {
    assert.equal(await value('5 / 2'), 2, 'two int constants divide to an int')
    assert.equal(await value('5 / 2.0'), 2.5)
    assert.equal(await value('bar_index / 4'), 0.5, 'other ints keep the fraction')
    assert.equal(await value('7 % 4'), 3)
    assert.equal(await value('1 + 2 * 3 - -1'), 8)
    assert.equal(await value('int(3.9) + math.round(2.5)'), 6)
    assert.equal(await value('1e3 + .5'), 1000.5)
  })

  it('treats na as false and never equal', async () => {
    assert.equal(await value('na == na ? 1 : 0'), 0)
    assert.equal(await value('close[9] > 0 ? 1 : 0'), 0)
    assert.equal(await value('na(close[9]) ? 1 : 0'), 1)
    assert.equal(await value('nz(close[9], 7)'), 7)
    assert.equal(await value('na + 1'), undefined)
  })

  it('reads history of expressions, variables and functions', async () => {
    assert.equal(await value('close[1]'), 2)
    assert.equal(await value('(close + 1)[2]'), 2)
    assert.equal(await value('x[1]', 'x = close * 10'), 20)
    assert.equal(await value('change(close)', 'change(s) => s - s[1]'), 2)
    assert.equal(await value('f(close) + f(open)', 'f(s) =>\n    var t = 0.0\n    t := t + s\n    t'), 14, 'each call keeps its own var')
  })

  it('keeps var and reassigns with := and +=', async () => {
    assert.equal(await value('n', 'var n = 0\nn += 1'), 3)
    assert.equal(await value('n', 'n = 0\nn += 1'), 1)
    assert.equal(await value('n', 'var n = 10.0\nif close > 1\n    n := n - close'), 4)
  })

  it('returns the last value of if, switch, for and while', async () => {
    assert.equal(await value('x', 'x = if close > 3\n    1\nelse if close > 1\n    2\nelse\n    3'), 1)
    assert.equal(await value('x', 'x = switch\n    close > 5 => 1\n    close > 3 => 2\n    => 3'), 2)
    assert.equal(await value('x', 'kind = "b"\nx = switch kind\n    "a" => 1\n    "b" =>\n        y = 20\n        y + 2'), 22)
    assert.equal(await value('x', 'x = 0\nfor i = 1 to 4\n    if i == 2\n        continue\n    x += i'), 8)
    assert.equal(await value('x', 'x = 0\nfor i = 4 to 1 by 2\n    x := x * 10 + i'), 42, 'counts down')
    assert.equal(await value('x', 'x = 0\nwhile true\n    x += 1\n    if x == 5\n        break'), 5)
    assert.equal(await value('x', 'x = for i = 1 to 3\n    i * 2'), 6)
  })

  it('unpacks tuples and takes named arguments', async () => {
    assert.equal(await value('a * 10 + b', 'f(x, y = 3) => [x, y]\n[a, b] = f(2)'), 23)
    assert.equal(await value('a * 10 + b', 'f(x, y = 3) => [x, y]\n[a, b] = f(y = 5, x = 1)'), 15)
    assert.equal(await value('ta.sma(length = 2, source = close)'), 3)
  })

  it('wraps lines by indentation and brackets', async () => {
    assert.equal(await value('x', 'x = 1 +\n  2 +\n  3'), 6)
    assert.equal(await value('x', 'x = math.max(\n    1,\n    9)'), 9)
    assert.equal(await value('x', 'x = close > 1 and\n     close > 2 ? 5\n     : 6 // comment'), 5)
  })

  it('supports user-defined types, methods and collections', async () => {
    const type = 'type Point\n    float x = 1.5\n    float y\n'
    assert.equal(await value('p.x + p.y', `${type}p = Point.new(y = 2)`), 3.5)
    assert.equal(await value('q.x', `${type}p = Point.new()\nq = p.copy()\np.x := 9`), 1.5)
    assert.equal(await value('p.sum(4)', `${type}method sum(Point this, float more) => this.x + more\np = Point.new()`), 5.5)
    assert.equal(await value('a.sum()', 'a = array.from(1, 2, 3)\na.push(4)\na.remove(0)'), 9)
    assert.equal(await value('s', 's = 0\nfor [i, v] in array.from(5, 6)\n    s += i * 10 + v'), 21)
    assert.equal(await value('m.get("b") + m.size()', 'm = map.new<string, float>()\nm.put("a", 1)\nm.put("b", 5)'), 7)
    assert.equal(await value('m.mult(m).get(0, 1)', 'm = matrix.new<float>(2, 2, 1)\nm.set(0, 1, 3)'), 6)
    assert.equal(await value('array.size(a)', 'var a = array.new<float>()\narray.push(a, close)'), 3)
  })

  it('formats text', async () => {
    assert.equal(await text('str.tostring(1234.5)'), '1234.5')
    assert.equal(await text('str.tostring(1234.567, "#,###.00")'), '1,234.57')
    assert.equal(await text('str.tostring(0.126, "#.##%")'), '12.6%')
    assert.equal(await text('str.format("{0} is {1, number, #.#}", "pi", 3.14159)'), 'pi is 3.1')
    assert.equal(await text('str.upper("a") + str.replace_all("b-b", "b", "c")'), 'Ac-c')
    assert.equal(await text('str.format_time(time, "yyyy-MM-dd HH:mm", "UTC")'), '2024-01-01 02:00')
    assert.equal(await text('syminfo.tickerid + " " + timeframe.period'), 'BINANCE:BTCUSDT 60')
  })

  it('knows symbols whose ticker starts with the exchange', async () => {
    const bars = flat([1])
    const r = await new Run('label.new(bar_index, 1, syminfo.tickerid + " " + syminfo.ticker + " " + syminfo.prefix)')
      .on(bars, { symbol: { ticker: 'OKX:ETHUSDT', exchange: 'OKX' } })
    assert.deepEqual(r.texts(bars), ['OKX:ETHUSDT ETHUSDT OKX'])
  })
})

// The Pine reference manual gives these definitions of its built-in functions.
const DEFINITIONS: Record<string, [builtin: string, definition: string]> = {
  sma: ['ta.sma(close, 15)', 'f() =>\n    sum = 0.0\n    for i = 0 to 14\n        sum := sum + close[i] / 15\n    sum'],
  rma: ['ta.rma(close, 15)', 'f() =>\n    alpha = 1 / 15.0\n    sum = 0.0\n    sum := na(sum[1]) ? ta.sma(close, 15) : alpha * close + (1 - alpha) * nz(sum[1])'],
  wma: ['ta.wma(close, 15)', 'f() =>\n    norm = 0.0\n    sum = 0.0\n    for i = 0 to 14\n        weight = (15 - i) * 15\n        norm := norm + weight\n        sum := sum + close[i] * weight\n    sum / norm'],
  vwma: ['ta.vwma(close, 15)', 'f() => ta.sma(close * volume, 15) / ta.sma(volume, 15)'],
  swma: ['ta.swma(close)', 'f() => close[3] * 1 / 6.0 + close[2] * 2 / 6.0 + close[1] * 2 / 6.0 + close[0] * 1 / 6.0'],
  hma: ['ta.hma(close, 16)', 'f() => ta.wma(2 * ta.wma(close, 8) - ta.wma(close, 16), 4)'],
  rsi: ['ta.rsi(close, 7)', 'f() =>\n    u = math.max(close - close[1], 0)\n    d = math.max(close[1] - close, 0)\n    rs = ta.rma(u, 7) / ta.rma(d, 7)\n    100 - 100 / (1 + rs)'],
  atr: ['ta.atr(14)', 'f() =>\n    trueRange = na(high[1]) ? high - low : math.max(math.max(high - low, math.abs(high - close[1])), math.abs(low - close[1]))\n    ta.rma(trueRange, 14)'],
  stoch: ['ta.stoch(close, high, low, 14)', 'f() => 100 * (close - ta.lowest(low, 14)) / (ta.highest(high, 14) - ta.lowest(low, 14))'],
  cci: ['ta.cci(close, 20)', 'f() => (close - ta.sma(close, 20)) / (0.015 * ta.dev(close, 20))'],
  dev: ['ta.dev(close, 10)', 'f() =>\n    mean = ta.sma(close, 10)\n    sum = 0.0\n    for i = 0 to 9\n        sum := sum + math.abs(close[i] - mean)\n    sum / 10'],
  stdev: ['ta.stdev(close, 5)', 'f() =>\n    avg = ta.sma(close, 5)\n    sum = 0.0\n    for i = 0 to 4\n        sum := sum + math.pow(close[i] - avg, 2)\n    math.sqrt(sum / 5)'],
  mfi: ['ta.mfi(hlc3, 14)', 'f() =>\n    upper = math.sum(volume * (ta.change(hlc3) <= 0.0 ? 0.0 : hlc3), 14)\n    lower = math.sum(volume * (ta.change(hlc3) >= 0.0 ? 0.0 : hlc3), 14)\n    100.0 - (100.0 / (1.0 + upper / lower))'],
  cmo: ['ta.cmo(close, 5)', 'f() =>\n    mom = ta.change(close)\n    sm1 = math.sum((mom >= 0) ? mom : 0.0, 5)\n    sm2 = math.sum((mom >= 0) ? 0.0 : -mom, 5)\n    100 * (sm1 - sm2) / (sm1 + sm2)'],
  tsi: ['ta.tsi(close, 5, 9)', 'f() =>\n    pc = ta.change(close)\n    ta.ema(ta.ema(pc, 9), 5) / ta.ema(ta.ema(math.abs(pc), 9), 5)'],
  wpr: ['ta.wpr(14)', 'f() => 100 * (close - ta.highest(14)) / (ta.highest(14) - ta.lowest(14))'],
  obv: ['ta.obv', 'f() => ta.cum(math.sign(ta.change(close)) * volume)'],
  roc: ['ta.roc(close, 9)', 'f() => 100 * (close - close[9]) / close[9]'],
  supertrend: ['array.sum(array.from(st, dir * 1000))', `f() =>
    src = hl2
    atr = ta.atr(10)
    upperBand = src + 3 * atr
    lowerBand = src - 3 * atr
    prevLowerBand = nz(lowerBand[1])
    prevUpperBand = nz(upperBand[1])
    lowerBand := lowerBand > prevLowerBand or close[1] < prevLowerBand ? lowerBand : prevLowerBand
    upperBand := upperBand < prevUpperBand or close[1] > prevUpperBand ? upperBand : prevUpperBand
    int direction = na
    float superTrend = na
    prevSuperTrend = superTrend[1]
    if na(atr[1])
        direction := 1
    else if prevSuperTrend == prevUpperBand
        direction := close > upperBand ? -1 : 1
    else
        direction := close < lowerBand ? 1 : -1
    superTrend := direction == -1 ? lowerBand : upperBand
    superTrend + direction * 1000
[st, dir] = ta.supertrend(3, 10)`],
  kc: ['kcu - kcl', 'f() =>\n    span = ta.tr\n    2 * ta.ema(span, 20) * 1.5\n[kcm, kcu, kcl] = ta.kc(close, 20, 1.5)'],
  dmi: ['plus + minus * 1000 + adx * 1000000', `f() =>
    up = ta.change(high)
    down = -ta.change(low)
    plusDM = na(up) ? na : (up > down and up > 0 ? up : 0)
    minusDM = na(down) ? na : (down > up and down > 0 ? down : 0)
    trur = ta.rma(ta.tr, 14)
    p = fixnan(100 * ta.rma(plusDM, 14) / trur)
    m = fixnan(100 * ta.rma(minusDM, 14) / trur)
    sum = p + m
    a = 100 * ta.rma(math.abs(p - m) / (sum == 0 ? 1 : sum), 14)
    p + m * 1000 + a * 1000000
[plus, minus, adx] = ta.dmi(14, 14)`],
  sar: ['ta.sar(0.02, 0.02, 0.2)', `f() =>
    var float result = na
    var float maxMin = na
    var float acceleration = na
    var bool isBelow = na
    bool isFirstTrendBar = false
    if bar_index == 1
        if close > close[1]
            isBelow := true
            maxMin := high
            result := low[1]
        else
            isBelow := false
            maxMin := low
            result := high[1]
        isFirstTrendBar := true
        acceleration := 0.02
    result := result + acceleration * (maxMin - result)
    if isBelow
        if result > low
            isFirstTrendBar := true
            isBelow := false
            result := math.max(high, maxMin)
            maxMin := low
            acceleration := 0.02
    else
        if result < high
            isFirstTrendBar := true
            isBelow := true
            result := math.min(low, maxMin)
            maxMin := high
            acceleration := 0.02
    if not isFirstTrendBar
        if isBelow
            if high > maxMin
                maxMin := high
                acceleration := math.min(acceleration + 0.02, 0.2)
        else
            if low < maxMin
                maxMin := low
                acceleration := math.min(acceleration + 0.02, 0.2)
    if isBelow
        result := math.min(result, low[1])
        if bar_index > 1
            result := math.min(result, low[2])
    else
        result := math.max(result, high[1])
        if bar_index > 1
            result := math.max(result, high[2])
    result`]
}

describe('Pine Script v5: built-in functions', () => {
  for (const [name, [builtin, definition]] of Object.entries(DEFINITIONS)) {
    it(`ta.${name} matches its definition in the reference manual`, async () => {
      const r = await run(`${definition}\nplot(${builtin})\nplot(f())`, walk(300))
      closeTo(r.plot(0).slice(40), r.plot(1).slice(40), name)
      assert.ok(r.plot(0).slice(40).every(v => v !== undefined))
    })
  }

  it('averages have no value before their window is full', async () => {
    for (const f of ['sma', 'ema', 'rma', 'wma']) {
      assert.deepEqual((await run(`plot(ta.${f}(close, 3))`, flat([1, 2, 3, 4]))).plot().map(v => v === undefined), [true, true, false, false], f)
    }
  })

  it('finds pivots, crosses and events', async () => {
    const bars = flat([1, 2, 5, 2, 1, 2, 4, 2, 1])
    assert.deepEqual((await run('plot(ta.pivothigh(close, 2, 2))', bars)).plot(), [undefined, undefined, undefined, undefined, 5, undefined, undefined, undefined, 4])
    assert.deepEqual((await run('plot(ta.barssince(close == 5))', bars)).plot(), [undefined, undefined, 0, 1, 2, 3, 4, 5, 6])
    assert.deepEqual((await run('plot(ta.valuewhen(close == 2, bar_index, 1))', bars)).plot(), [undefined, undefined, undefined, 1, 1, 3, 3, 5, 5])
    assert.deepEqual((await run('up = ta.crossover(close, 3)\ndown = ta.crossunder(close, 3)\nplot(up ? 1 : down ? -1 : 0)', bars)).plot(), [0, 0, 1, -1, 0, 0, 1, -1, 0])
  })

  it('calculates pivot point levels from the period before', async () => {
    const bars = walk(72)
    const first = bars.slice(24, 48)
    const h = Math.max(...first.map(b => b.high))
    const l = Math.min(...first.map(b => b.low))
    const c = first[23].close
    const level = async (type: string, i: number): Promise<number> =>
      (await run(`plot(ta.pivot_point_levels("${type}", timeframe.change("D")).get(${i}))`, bars)).plot()[60]!
    const p = (h + l + c) / 3
    closeTo([await level('Traditional', 0), await level('Traditional', 1), await level('Traditional', 6)], [p, 2 * p - l, 2 * p - (2 * h - l)], 'Traditional')
    closeTo([await level('Fibonacci', 3), await level('Classic', 5)], [p + 0.618 * (h - l), p + 2 * (h - l)], 'Fibonacci and Classic')
    closeTo([await level('Camarilla', 7), await level('Woodie', 0)], [c + 1.1 * (h - l) / 2, (h + l + 2 * bars[48].open) / 4], 'Camarilla and Woodie')
    assert.equal(await level('DM', 3), undefined)
  })

  it('finds the time of a bar and the start of a session', async () => {
    const r = await run('plot(hour)\nplot(dayofweek)\nplot(timeframe.change("D") ? 1 : 0)\nplot(na(time(timeframe.period, "0200-0400", "UTC")) ? 0 : 1)', walk(30))
    assert.deepEqual(r.plot(0).slice(22, 26), [22, 23, 0, 1])
    assert.deepEqual(r.plot(1).slice(22, 26), [2, 2, 3, 3])
    assert.deepEqual(r.plot(2).slice(22, 26), [0, 0, 1, 0])
    assert.deepEqual(r.plot(3).slice(0, 6), [0, 0, 1, 1, 0, 0])
  })
})

describe('Pine Script v5: inputs', () => {
  const script = `len = input.int(3, "Length", minval=1, maxval=50, group="Main", tooltip="Bars")
src = input.source(close, "Source")
kind = input.string("SMA", "Kind", options=["SMA", "EMA"])
on = input.bool(true, "Show")
tint = input.color(color.red, "Color")
plot(on ? (kind == "SMA" ? ta.sma(src, len) : ta.ema(src, len)) : na, color=tint)`

  it('describes them', () => {
    const { inputs, calcParams } = compilePine(scripted(script))
    assert.deepEqual(inputs, [
      { type: 'int', title: 'Length', defval: 3, minval: 1, maxval: 50, group: 'Main', tooltip: 'Bars' },
      { type: 'source', title: 'Source', defval: 'close' },
      { type: 'string', title: 'Kind', defval: 'SMA', options: ['SMA', 'EMA'] },
      { type: 'bool', title: 'Show', defval: true },
      { type: 'color', title: 'Color', defval: '#FF5252FF' }
    ])
    assert.deepEqual(calcParams, [3, 'close', 'SMA', true, '#FF5252FF'])
  })

  it('uses the values of calcParams', async () => {
    const bars = walk(20)
    const r = await run(script, bars, [2, 'high', 'SMA', true, '#0000FF'])
    assert.equal(r.plot()[19], (bars[19].high + bars[18].high) / 2)
    assert.equal(r.rows[19].c0, '#0000FF')
    const off = await run(script, bars, [2, 'high', 'SMA', false, '#0000FF'])
    assert.equal(off.plot()[19], undefined)
  })
})

describe('Pine Script v5: errors', () => {
  it('names the line', async () => {
    assert.match(await failure('x = 1\nplot(y)'), /line 4: .*y/)
    assert.match(await failure('plot(ta.nothing(close))'), /line 3: .*ta\.nothing/)
    assert.match(await failure('x = (1 + \nplot(x'), /line \d+/)
    assert.match(await failure('x = 1\nx = 2'), /line 4: .*x/)
    assert.match(await failure('a = array.new<float>(1)\nplot(array.get(a, 5))'), /line 4: .*5/)
    assert.match(await failure('if close > 1\n    runtime.error("stop here")\nplot(close)'), /line 4: stop here/)
  })

  it('says what is not supported', async () => {
    assert.match(await failure('//@version=4\nstudy("x")\nplot(close)'), /v4/)
    assert.match(await failure('//@version=6\nindicator("x")\nplot(close)'), /v6/)
    assert.match(await failure('//@version=5\nstrategy("x")\nplot(close)'), /strateg/)
    assert.match(await failure('//@version=5\nlibrary("x")\nplot(close)'), /librar/i)
  })

  it('stops endless loops', async () => {
    assert.match(await failure('x = 0\nwhile true\n    x += 1\nplot(x)'), /loop/i)
  })
})

describe('Pine Script v5: request.security', () => {
  const hours = walk(24 * 10)
  const day = (i: number): CandleData[] => hours.slice(i * 24, i * 24 + 24)
  const security = 'plot(request.security(syminfo.tickerid, "D", close))'

  it('shows a higher timeframe once its bar has closed', async () => {
    const r = await run(security, hours)
    assert.equal(r.plot()[22], undefined)
    assert.equal(r.plot()[23], day(0)[23].close)
    assert.equal(r.plot()[30], day(0)[23].close)
    assert.equal(r.plot()[47], day(1)[23].close)
  })

  it('follows the developing bar at the end', async () => {
    const part = hours.slice(0, 60)
    const r = await run(security, part)
    assert.equal(r.plot()[59], part[59].close)
    assert.equal(r.plot()[58], day(1)[23].close)
  })

  it('lookahead shows a higher timeframe from its first bar', async () => {
    const r = await run('plot(request.security(syminfo.tickerid, "D", high[1], lookahead=barmerge.lookahead_on))', hours)
    assert.equal(r.plot()[24], Math.max(...day(0).map(b => b.high)))
    assert.equal(r.plot()[47], Math.max(...day(0).map(b => b.high)))
  })

  it('runs functions with state in the other timeframe', async () => {
    const r = await run('f() =>\n    var n = 0\n    n += 1\n    [n, ta.sma(close, 2)]\n[n, avg] = request.security(syminfo.tickerid, "D", f())\nplot(n)\nplot(avg)', hours)
    assert.equal(r.plot(0)[239], 10)
    assert.equal(r.plot(1)[239], (day(9)[23].close + day(8)[23].close) / 2)
  })

  it('loads other symbols and older bars of the same one', async () => {
    const asked: string[] = []
    const requestBars = async ({ ticker, period, from }: { ticker: string, period: Period, from: number }): Promise<CandleData[]> => {
      asked.push(`${ticker} ${period.multiplier} ${period.timespan}`)
      assert.ok(from < START)
      return Array.from({ length: 40 }, (_, i) => {
        const close = ticker === 'BTCUSDT' ? 50 : i
        return { timestamp: START + (i - 30) * DAY, open: close, high: close, low: close, close, volume: 1 }
      })
    }
    const r = await new Run('plot(request.security("BINANCE:ETHUSDT", "D", close))\nplot(request.security(syminfo.tickerid, "D", ta.sma(close, 20)))').on(hours, { requestBars })
    assert.deepEqual(asked.sort(), ['BINANCE:ETHUSDT 1 day', 'BTCUSDT 1 day'])
    assert.equal(r.plot(0)[23], 30)
    assert.equal(r.plot(0)[22], 29)
    assert.notEqual(r.plot(1)[0], undefined, 'the average reaches back before the chart')
  })

  it('explains what could not be loaded', async () => {
    const requestBars = async (): Promise<CandleData[]> => { throw new Error('no such symbol') }
    const { error } = console
    console.error = () => { /* expected */ }
    const r = await new Run('plot(request.security("NOPE", "D", close))').on(hours, { requestBars })
    const ignored = await new Run('plot(request.security("NOPE", "D", close, ignore_invalid_symbol=true))\nplot(close)').on(hours, { requestBars })
    console.error = error
    assert.match(r.texts(hours).join(), /line 3: .*NOPE.*no such symbol/)
    assert.equal(ignored.plot(0)[200], undefined)
    assert.equal(ignored.plot(1)[200], hours[200].close)
  })
})

describe('Pine Script v5: on the chart', () => {
  it('paints plots, marks and drawings', async () => {
    const bars = walk(30)
    const r = await run(`plot(close, "Close", color.blue, 2)
plot(close - open, style=plot.style_histogram, color=close > open ? color.green : color.red)
plotshape(bar_index == 3, style=shape.triangleup, location=location.belowbar, color=color.lime, text="Go")
bgcolor(bar_index == 5 ? color.new(color.red, 80) : na)
hline(50)
if bar_index == 10
    line.new(bar_index - 5, low, bar_index, high, color=color.purple)
    box.new(2, 110, 6, 90, bgcolor=color.new(color.aqua, 50), text="Box")
    label.new(bar_index, high, "Label")
var t = table.new(position.top_right, 1, 1)
table.cell(t, 0, 0, "Cell")`, bars)
    const calls = r.paint(bars)
    const texts = calls.filter(c => c.call === 'fillText').map(c => c.args[0])
    for (const expected of ['Go', 'Box', 'Label', 'Cell']) assert.ok(texts.includes(expected), expected)
    assert.ok(calls.some(c => c.call === 'stroke' && c.stroke.startsWith('#2962FF')))
    assert.ok(calls.some(c => c.call === 'stroke' && c.stroke.startsWith('#9C27B0')))
    assert.ok(calls.some(c => c.call === 'fillRect' && c.fill === '#FF525233'), 'the background has its transparency')
    const numbers = calls.flatMap(c => c.args).filter(a => typeof a === 'number')
    assert.ok(numbers.every(Number.isFinite), 'no coordinate is NaN')
  })

  it('draws plots with an offset beyond the last bar, with their colors', async () => {
    const bars = walk(20)
    const r = await run(`a = plot(close, offset=3)
b = plot(close - 1, offset=3)
fill(a, b, bar_index == 19 ? color.red : color.green)
plot(close, "Left", color.purple, offset=-4)`, bars)
    const calls = r.paint(bars)
    const last = (fill: string): number => Math.max(...calls.filter((c, i) => c.call === 'lineTo' && calls.slice(i).find(d => d.call === 'fill' || d.call === 'stroke')?.call === 'fill' && c.fill === fill).map(c => c.args[0] as number))
    assert.equal(last('#4CAF50FF'), 210, 'bar 18 shows at 21')
    assert.equal(last('#FF5252FF'), 220, 'bar 19 shows at 22')
    assert.equal(r.rows[19].c3, '#9C27B0', 'the legend keeps the color')
  })

  it('makes room for merged table cells', async () => {
    const bars = walk(40)
    const calls = (await run(`var t = table.new(position.top_left, 2, 2, bgcolor=color.black)
t.cell(0, 0, "A title that needs far more room than the cells")
t.merge_cells(0, 0, 1, 0)
t.cell(0, 1, "a")
t.cell(1, 1, "b")`, bars)).paint(bars)
    const background = calls.find(c => c.call === 'fillRect' && c.fill === '#363A45FF')!
    assert.ok(background.args[2] as number >= 47 * 7)
  })

  it('keeps the newest drawings within the limit', async () => {
    const bars = walk(80)
    const script = (limit: string): string => `//@version=5\nindicator("L", overlay=true${limit})\nlabel.new(bar_index, high, str.tostring(bar_index))`
    const texts = (await run(script(''), bars)).texts(bars)
    assert.equal(texts.length, 50)
    assert.equal(texts[texts.length - 1], '79')
    assert.equal((await run(script(', max_labels_count=70'), bars)).texts(bars).length, 70)
  })

  it('tells the legend and the axis what to show', async () => {
    const { template, indicator } = await run('//@version=5\nindicator("Long name", "Short", precision=3)\nplot(close, "A")\nplot(open, "B", display=display.none)\nhline(0)\nhline(200)', walk(10))
    assert.equal(template.shortName, 'Short')
    assert.equal(template.precision, 3)
    assert.equal(template.series, 'normal')
    assert.deepEqual(indicator.figures.map(f => f.title), ['A: '])
    assert.deepEqual([indicator.minValue, indicator.maxValue], [0, 200])
  })
})

// ---------------------------------------------------------------------------
// Live ticks
// ---------------------------------------------------------------------------

const LIVE: Record<string, string> = {
  'averages and oscillators': `plot(ta.ema(close, 9))
plot(ta.rsi(close, 14))
plot(ta.sma(close, 20))
plot(ta.atr(14))
plot(ta.stdev(close, 20))
plot(ta.linreg(close, 14, 0))
plot(ta.cci(close, 20))
plot(ta.mfi(hlc3, 14))
plot(ta.obv)
plot(ta.vwap(hlc3))
plot(ta.cum(volume))
plot(ta.hma(close, 9))
plot(ta.percentrank(close, 20))
plot(ta.sar(0.02, 0.02, 0.2))
[m, s, h] = ta.macd(close, 12, 26, 9)
plot(h)
[st, d] = ta.supertrend(3, 10)
plot(st)
[p, n, adx] = ta.dmi(14, 14)
plot(adx)
plot(ta.valuewhen(close > open, high, 1))
plot(ta.barssince(close > open))
plot(ta.highest(high, 10) - ta.lowest(low, 10))
plot(ta.pivothigh(3, 3))
plot(ta.pivot_point_levels("Traditional", timeframe.change("D")).get(1))`,
  'state in variables and functions': `count(cond) =>
    var n = 0
    if cond
        n += 1
    n
var highs = array.new<float>()
if high > high[1]
    highs.push(high)
if highs.size() > 5
    highs.shift()
var last = 0.0
if close > open
    last := close
plot(count(close > open))
plot(highs.size() > 0 ? highs.avg() : na)
plot(last)
plot(close > open ? ta.ema(close, 5) : na)`,
  'objects, maps and drawings': `type Zone
    float top
    box shape
    int hits = 0
var zones = array.new<Zone>()
var seen = map.new<int, float>()
var matrix<float> grid = matrix.new<float>(2, 2, 0)
if ta.crossover(close, ta.sma(close, 10))
    zones.push(Zone.new(high, box.new(bar_index - 2, high, bar_index, low)))
    label.new(bar_index, high, str.tostring(close))
for z in zones
    if close > z.top
        z.hits += 1
    z.shape.set_right(bar_index)
if zones.size() > 4
    gone = zones.shift()
    gone.shape.delete()
seen.put(bar_index % 7, close)
grid.set(bar_index % 2, 0, grid.get(bar_index % 2, 0) + volume)
var t = table.new(position.top_right, 1, 1)
t.cell(0, 0, str.tostring(zones.size()))
var l = line.new(0, 0, 0, 0)
l.set_xy2(bar_index, close)
plot(zones.size() > 0 ? zones.last().hits : na)
plot(array.sum(seen.values()))
plot(grid.sum(grid).get(0, 0))`,
  'other timeframes': `f() =>
    var n = 0.0
    n += close
    ta.ema(n, 3)
plot(request.security(syminfo.tickerid, "D", close))
plot(request.security(syminfo.tickerid, "240", f()))
plot(request.security(syminfo.tickerid, "D", high[1], lookahead=barmerge.lookahead_on))
plot(ta.ema(request.security(syminfo.tickerid, "120", ta.rsi(close, 5)), 4))
plot(request.security(ticker.heikinashi(syminfo.tickerid), "240", open))`
}

describe('Pine Script v5: live ticks', () => {
  for (const [name, body] of Object.entries(LIVE)) {
    it(`give the same as a full run: ${name}`, async () => {
      const source = walk(400)
      const next = random(99)
      // The engine changes its list in place, as done here.
      const bars = source.slice(0, 150).map(b => ({ ...b }))
      const live = await run(body, bars)
      for (let i = 150; i < 260; i++) {
        bars.push({ ...source[i], high: source[i].open, low: source[i].open, close: source[i].open, volume: 1 })
        for (let tick = 0; tick < 3; tick++) {
          await live.on(bars)
          const close = source[i].low + next() * (source[i].high - source[i].low)
          const b = bars[i]
          bars[i] = { ...b, close, high: Math.max(b.high, close), low: Math.min(b.low, close), volume: (b.volume ?? 0) + 10 }
        }
        if (i % 9 !== 0) continue
        await live.on(bars)
        const fresh = await run(body, bars)
        assert.deepEqual(live.rows, fresh.rows, `rows at bar ${i}`)
        assert.deepEqual(live.paint(bars), fresh.paint(bars), `drawings at bar ${i}`)
      }
    })
  }

  it('recalculate the last bar only', async () => {
    const bars = walk(5000)
    const live = await run('x = 0.0\nfor i = 0 to 50\n    x += close[i]\nplot(x)', bars)
    const start = performance.now()
    for (let i = 0; i < 100; i++) {
      bars[4999] = { ...bars[4999], close: 100 + i }
      await live.on(bars)
    }
    // 100 full runs take seconds.
    assert.ok(performance.now() - start < 500)
  })

  it('start over when older bars arrive, the symbol changes or an input changes', async () => {
    const all = walk(120)
    const bars = all.slice(20)
    const script = 'n = input.int(5)\nplot(ta.sma(close, n))\nplot(bar_index)'
    const live = await run(script, bars)
    bars.unshift(...all.slice(0, 20))
    await live.on(bars)
    assert.deepEqual(live.rows, (await run(script, all)).rows)
    live.indicator.override({ calcParams: [9] })
    await live.on(bars)
    assert.deepEqual(live.rows, (await run(script, all, [9])).rows)
  })
})

describe('Pine Script v5: ScriptEngine', () => {
  const engine = ScriptEngine.getInstance()

  it('compiles and registers Pine scripts', () => {
    const template = engine.compile('//@version=5\nindicator("UNIT_PINE", overlay=true)\nplot(close)')
    assert.equal(template.name, 'UNIT_PINE')
    assert.equal(template.language, 'pine')
    assert.equal(template.overlay, true)
    assert.deepEqual(template.inputs, [])
    assert.notEqual(getIndicatorClass('UNIT_PINE'), null)
    assert.equal(engine.get('UNIT_PINE'), template)
  })

  it('leaves built-in indicators alone', () => {
    const rsi = getIndicatorClass('RSI')
    for (let i = 0; i < 2; i++) {
      assert.equal(engine.compile('//@version=5\nindicator("RSI")\nplot(ta.rsi(close, 14))').name, 'RSI (Pine)')
    }
    assert.equal(getIndicatorClass('RSI'), rsi)
  })

  it('reports the line of an error', () => {
    assert.throws(() => engine.compile('//@version=5\nindicator("x")\nplot(oops)'), /Line 3: .*oops/)
  })

  it('still runs the JavaScript dialect', () => {
    const template = engine.compile("study('UNIT_JS', { overlay: true })\nplot(close)")
    assert.equal(template.language, 'javascript')
    assert.equal(template.overlay, true)
  })
})
