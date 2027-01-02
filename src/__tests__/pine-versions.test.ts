import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { compilePine, onPineAlert, tilesOf, tooltipAt, type ScriptAlert } from '../scripting/pine'
import type { CandleData } from '../types'
import { DAY, HOUR, HOURLY, Run, START, SYMBOL, bars, closeTo, failure, flat, run, text, value, walk } from './pine-helpers'

/** The plots of a script as lists, without the bars before the first value. */
const plots = async (source: string, data: CandleData[], count = 1): Promise<Array<Array<number | undefined>>> => {
  const r = await run(source, data)
  assert.deepEqual(r.texts(data), [], 'the script failed')
  return Array.from({ length: count }, (_, i) => r.plot(i))
}

describe('Pine Script versions', () => {
  const data = walk(120)
  const modern = '//@version=5\nindicator("x", overlay=true)\n'

  const same: Record<string, [old: string, now: string]> = {
    'v4 study and functions without a namespace': [
      '//@version=4\nstudy("x", overlay=true)\nlen = input(9, title="Length", type=input.integer)\nsrc = input(hl2, "Source", input.source)\nplot(rsi(src, len))\nplot(nz(highest(len)[1], high))\nplot(security(syminfo.tickerid, "D", close))',
      'len = input.int(9)\nplot(ta.rsi(hl2, len))\nplot(nz(ta.highest(len)[1], high))\nplot(request.security(syminfo.tickerid, "D", close))'
    ],
    'v4 iff, tostring, abs and max': [
      '//@version=4\nstudy("x", overlay=true)\nplot(iff(close > open, abs(close - open), max(high, 5)))\nplot(tonumber(tostring(round(close))))\nplot(sma(offset(close, 2), 3))',
      'plot(close > open ? math.abs(close - open) : math.max(high, 5))\nplot(math.round(close))\nplot(ta.sma(close[2], 3))'
    ],
    'v3 without types': [
      '//@version=3\nstudy("x", overlay=true)\nfast = input(5, type=integer, minval=1)\ndiff = ema(close, fast) - ema(close, 20)\nplot(diff, color=diff > 0 ? green : red, style=histogram)\nx = 0.0\nx := nz(x[1]) + volume\nplot(x)\nplot(valuewhen(cross(close, sma(close, 9)), close, 0))',
      'plot(ta.ema(close, 5) - ta.ema(close, 20))\nplot(ta.cum(volume))\nplot(ta.valuewhen(ta.cross(close, ta.sma(close, 9)), close, 0))'
    ],
    'v2 variables that refer to themselves': [
      '//@version=2\nstudy("x", overlay=true)\ntotal = nz(total[1]) + close\nplot(total)\nup = close > open ? true : false\ntrend = up ? 1 : nz(trend[1], 1)\nplot(trend)\nplot(n)',
      'plot(ta.cum(close))\nvar t = 1\nif close > open\n    t := 1\nplot(1)\nplot(bar_index)'
    ],
    'v1 without a version line': [
      'study("x", overlay=true)\nplot(sma(close, 3))\nplot(stoch(close, high, low, 14))\nplot(atr(5))',
      'plot(ta.sma(close, 3))\nplot(ta.stoch(close, high, low, 14))\nplot(ta.atr(5))'
    ]
  }
  for (const [name, [old, now]] of Object.entries(same)) {
    it(`runs ${name}`, async () => {
      const source = old.startsWith('//') ? old : `//@version=1\n${old}`
      const [a, b] = [await plots(source, data, 3), await plots(modern + now, data, 3)]
      a.forEach((list, i) => { closeTo(list, b[i], `plot ${i}`) })
    })
  }

  it('knows the old names of colors and plot styles', async () => {
    const r = await run('//@version=3\nstudy("x", overlay=true)\nplot(close, color=red, style=line, linewidth=2, transp=50)\nbgcolor(close > 0 ? lime : na)', flat([1, 2]))
    assert.equal(r.rows[1].c0, '#FF0000')
    assert.ok(r.paint(flat([1, 2])).some(c => c.call === 'fillRect' && /^#00FF00/.test(c.fill)))
  })

  it('treats bools and division as v6 does', async () => {
    const v6 = async (expression: string, setup = ''): Promise<number | undefined> => (await run(`//@version=6\nindicator("x", overlay=true)\n${setup}\nplot(${expression})`, flat([1, 2, 4]))).plot()[2]
    assert.equal(await v6('5 / 2'), 2.5)
    assert.equal(await value('5 / 2'), 2)
    // `a[5]` has no value yet: false in v6, so `not` of it is true.
    assert.equal(await v6('not a[5] ? 1 : 0', 'a = close > 0'), 1)
    // The right side of `and` only runs when it matters.
    assert.equal(await v6('count', 'var count = 0\nf() =>\n    true\nvar arr = array.new<float>(0)\nif arr.size() > 0 and arr.first() > 0\n    count += 1'), 0)
    // The end of a loop is looked at each time round.
    assert.equal(await v6('rounds', 'rounds = 0\nend = 2\nfor i = 0 to end\n    rounds += 1\n    if i == 0\n        end := 5'), 6)
    assert.equal(await value('rounds', 'rounds = 0\nend = 2\nfor i = 0 to end\n    rounds += 1\n    if i == 0\n        end := 5'), 3)
  })

  it('reads multi-line strings and negative indices', async () => {
    assert.equal(await text('"""a\nb"""'), 'a|b')
    assert.equal(await value('array.get(a, -1) * 10 + a.get(-2)', '//@version=6\nindicator("Test", overlay=true)\na = array.from(1, 2, 3)'), 32)
  })

  it('refuses versions that do not exist', () => {
    assert.throws(() => compilePine('//@version=9\nindicator("x")\nplot(close)'), /v9/)
  })
})

describe('Pine Script language, beyond the basics', () => {
  it('has enums', async () => {
    const source = `//@version=6
indicator("x", overlay=true)
enum Mode
    fast = "Fast one"
    slow
mode = input.enum(Mode.slow, "Mode", options=[Mode.fast, Mode.slow])
pick(Mode m) =>
    switch m
        Mode.fast => 1
        Mode.slow => 2
plot(pick(mode))
plot(str.length(str.tostring(Mode.fast)))`
    const r = await run(source, flat([1, 2]))
    assert.deepEqual([r.plot(0)[1], r.plot(1)[1]], [2, 8])
    assert.deepEqual(r.template.inputs[0], { type: 'enum', title: 'Mode', defval: 'slow', options: ['Fast one', 'slow'] })
    assert.equal((await run(source, flat([1, 2]), ['Fast one'])).plot(0)[1], 1)
  })

  it('has libraries', async () => {
    const libraries: Record<string, string> = {
      'me/shapes/1': `//@version=5
library("shapes", overlay=true)
import me/numbers/2 as num
export type Box
    float top
    float bottom = 1.0
float factor = 10
inner(float x) => x * factor
export method area(Box this, float width = 2) => (this.top - this.bottom) * width
export scale(float x) => num.twice(inner(x))
export scale(string s) => str.length(s)
plot(ta.sma(close, 3))
label.new(bar_index, high, "demo")`,
      'me/numbers/2': '//@version=6\nlibrary("numbers")\nexport const float HALF = 0.5\nexport twice(float x) => x * 2\nexport broken(x) => no.such(x)'
    }
    const program = `//@version=5
indicator("x", overlay=true)
import me/shapes/1
import me/numbers/2 as n
s = shapes.Box.new(top = 5)
plot(s.area())
plot(s.area(3))
plot(shapes.scale(close))
plot(shapes.scale("four"))
plot(n.HALF)`
    const template = compilePine(program, 'x', path => libraries[path])
    const r = new Run(program, undefined, path => libraries[path])
    await r.on(flat([1, 2]))
    assert.equal(template.figures?.length, 5)
    assert.deepEqual([0, 1, 2, 3, 4].map(i => r.plot(i)[1]), [8, 12, 40, 4, 0.5])
    assert.throws(() => compilePine(`${program}\nplot(n.broken(1))`, 'x', path => libraries[path]), /In the library 'me\/numbers\/2', line 5/)
    assert.throws(() => compilePine(`${program}\nplot(shapes.inner(1))`, 'x', path => libraries[path]), /exports no function 'inner'/)
  })

  it('picks the function that fits the arguments', async () => {
    const setup = 'f(int a) => 1\nf(string a) => 2\nf(float a, float b) => 3\nmethod g(array<float> a) => 4\nmethod g(string a) => 5'
    assert.equal(await value('f(1) * 10000 + f("x") * 1000 + f(1.5, 2) * 100 + array.from(1.5).g() * 10 + "x".g()', setup), 12345)
  })

  it('keeps varip variables from tick to tick', async () => {
    const source = `varip ticks = 0
var bars = 0
ticks += 1
bars += 1
type Counter
    varip int a = 0
    int b = 0
var c = Counter.new()
c.a += 1
c.b += 1
plot(ticks)
plot(bars)
plot(c.a)
plot(c.b)`
    const r = new Run(source)
    const list = flat([1, 2])
    list.forEach((b, i) => { b.timestamp = Math.floor(Date.now() / HOUR) * HOUR - (1 - i) * HOUR })
    for (let i = 0; i < 4; i++) {
      await r.on(list)
      list[1] = { ...list[1], close: list[1].close + 1 }
    }
    assert.deepEqual([0, 1, 2, 3].map(i => r.plot(i)[1]), [5, 2, 5, 2])
  })

  it('has matrices', async () => {
    const m = 'm = matrix.new<float>(2, 2, 1)\nm.set(0, 0, 4)\nm.set(1, 1, 3)'
    assert.ok(Math.abs((await value('m.det()', m))! - 11) < 1e-9)
    assert.ok(Math.abs((await value('m.inv().mult(m).get(0, 0)', m))! - 1) < 1e-9)
    assert.ok(Math.abs((await value('m.eigenvalues().sum()', m))! - 7) < 1e-9)
    assert.equal(await value('m.is_symmetric() and m.is_square() and not m.is_identity() ? m.rank() : 0', m), 2)
    assert.equal(await value('matrix.kron(m, m).rows()', m), 4)
  })

  it('remembers built-in variables', async () => {
    const r = await run('//@version=5\nstrategy("x")\nif bar_index == 0\n    strategy.entry("L", strategy.long, 3)\nplot(strategy.position_size[1])\nplot(ta.change(strategy.position_size))', flat([1, 1, 1, 1]))
    assert.deepEqual(r.plot(0), [undefined, 0, 3, 3])
    assert.deepEqual(r.plot(1), [undefined, 3, 0, 0])
  })
})

describe('Pine Script alerts', () => {
  it('only tells about live bars, as often as asked', async () => {
    const alerts: ScriptAlert[] = []
    const off = onPineAlert(a => { alerts.push(a) })
    const r = new Run(`
if close > 1
    alert("price " + str.tostring(close), alert.freq_once_per_bar)
if close > 1
    alert("all", alert.freq_all)
if close > 1
    alert("closed", alert.freq_once_per_bar_close)
alertcondition(close > 2, "Above", "{{ticker}} at {{close}} on {{interval}}, {{plot_0}}")
plot(close * 2)`)
    const list = flat([5, 5, 2])
    list.forEach((b, i) => { b.timestamp = Math.floor(Date.now() / HOUR) * HOUR - (2 - i) * HOUR })
    await r.on(list)
    assert.equal(alerts.length, 0)
    for (const close of [3, 4]) {
      list[2] = { ...list[2], close }
      await r.on(list)
    }
    off()
    list[2] = { ...list[2], close: 9 }
    await r.on(list)
    assert.deepEqual(alerts.map(a => a.message), ['price 3', 'all', 'BTCUSDT at 3 on 60, 6', 'all'])
    assert.deepEqual([alerts[2].kind, alerts[2].title, alerts[2].ticker, alerts[2].timeframe], ['condition', 'Above', 'BINANCE:BTCUSDT', '60'])
  })

  it('tells about filled orders', async () => {
    const alerts: ScriptAlert[] = []
    const off = onPineAlert(a => { alerts.push(a) })
    const r = new Run('//@version=5\nstrategy("x")\nif bar_index == 1\n    strategy.entry("L", strategy.long, 2, alert_message="{{strategy.order.action}} {{strategy.order.contracts}} at {{strategy.order.price}}")')
    const now = Math.floor(Date.now() / HOUR) * HOUR
    const list = flat([5, 5]).map((b, i) => ({ ...b, timestamp: now - (2 - i) * HOUR }))
    await r.on(list)
    list.push({ ...list[1], timestamp: now, open: 6, close: 6, high: 6 })
    await r.on(list)
    off()
    assert.deepEqual(alerts.map(a => [a.kind, a.message]), [['order', 'buy 2 at 6']])
  })
})

describe('Pine Script on other charts', () => {
  it('makes Heikin-Ashi bars', async () => {
    const data = bars([10, 14, 9, 12], [12, 15, 11, 14], [14, 16, 10, 11])
    const [o, c] = await plots('[o, c] = request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, [open, close])\nplot(o)\nplot(c)', data, 2)
    closeTo(c, [11.25, 13, 12.75], 'close')
    closeTo(o, [11, 11.125, 12.0625], 'open')
  })

  it('makes Renko bricks', async () => {
    const data = flat([100, 104, 111, 125, 119, 104, 98])
    const [c] = await plots('plot(request.security(ticker.renko(syminfo.tickerid, "Traditional", 10), timeframe.period, close))', data)
    assert.equal(c[3], 120)
    assert.equal(c[6], 100)
  })

  it('runs an indicator on another timeframe', async () => {
    const data = walk(24 * 6)
    const source = '//@version=5\nindicator("x", timeframe="D", timeframe_gaps=false)\nplot(close)'
    const r = await run(source, data)
    assert.deepEqual(r.template.inputs.map(i => i.group), ['Calculation', 'Calculation'])
    // Each day shows once it has closed.
    assert.equal(r.plot()[46], data[23].close)
    assert.equal(r.plot()[47], data[47].close)
    assert.equal(r.plot()[60], data[47].close)
    const gaps = await run(source.replace('false', 'true'), data)
    assert.equal(gaps.plot()[47], data[47].close)
    assert.equal(gaps.plot()[48], undefined)
    const own = await run(source, data, ['', false])
    assert.equal(own.plot()[60], data[60].close)
  })

  it('only follows requests inside a request when they matter', async () => {
    const asked = new Set<string>()
    const requestBars = async ({ ticker, period }: { ticker: string, period: { multiplier: number, timespan: string } }): Promise<CandleData[]> => {
      asked.add(`${ticker} ${period.multiplier} ${period.timespan}`)
      return walk(50, DAY)
    }
    const r = new Run(`
next = timeframe.from_seconds(timeframe.in_seconds() * 24)
plot(request.security(syminfo.tickerid, next, close))`)
    await r.on(walk(100), { requestBars })
    assert.deepEqual([...asked], ['BTCUSDT 1 day'])
  })

  it('runs only what a request depends on when it runs elsewhere', async () => {
    const other = flat([10, 20, 30]).map((b, i) => ({ ...b, timestamp: START + i * DAY }))
    const r = new Run(`
f() =>
    a = array.new<float>()
    a.push(close)
    a
if barstate.islast
    x = request.security("OTHER", "1D", f())
    label.new(bar_index, close, str.tostring(x.size()) + " " + str.tostring(x.get(0)))
    y = request.security("OTHER", "1D", ta.cum(close))
    label.new(bar_index, close, str.tostring(y))`)
    const data = walk(24 * 3)
    await r.on(data, { requestBars: async () => other })
    assert.deepEqual(r.texts(data), ['1 30', '60'])
  })

  it('asks the datafeed for earnings and the like', async () => {
    const asked: string[] = []
    const requestBars = async ({ ticker }: { ticker: string }): Promise<CandleData[]> => {
      asked.push(ticker)
      return [{ timestamp: START, open: 7, high: 7, low: 7, close: 7, volume: 0 }]
    }
    const r = new Run('plot(request.economic("US", "GDP"))\nplot(request.earnings(syminfo.tickerid, earnings.actual, ignore_invalid_symbol=true))')
    await r.on(walk(30), { requestBars, symbol: SYMBOL, period: HOURLY })
    assert.ok(asked.includes('ECONOMICS:USGDP'), asked.join())
    assert.equal(r.plot(0)[29], 7)
  })
})

describe('Pine Script tiles', () => {
  it('collects tables and charts for the panel', async () => {
    const r = await run(`//@version=6
indicator("x")
plot(close)
t = tile.table("Numbers")
if barstate.islast
    t.cell(0, 0, "Close")
    t.cell(1, 0, str.tostring(close))`, flat([1, 2, 4]))
    const [tile, ...others] = tilesOf(r.indicator)
    assert.equal(others.length, 0)
    assert.ok(tile.kind === 'table')
    assert.equal(tile.title, 'Numbers')
    assert.deepEqual(tile.rows.map(row => row.map(cell => cell?.value)), [['Close', '4']])
  })

  it('describes charts', async () => {
    const r = await run(`//@version=6
indicator("x")
c = tile.chart("Closes", y_precision = 1)
var p = tile.chart.plot(c, "Close", color.red, 2, plot.style_columns)
c.push_x(bar_index)
p.set_y(c.length() - 1, bar_index == 1 ? na : close)`, flat([1, 2, 4]))
    const [tile] = tilesOf(r.indicator)
    assert.ok(tile.kind === 'chart')
    assert.deepEqual([tile.x, tile.precision, tile.plots[0].style, tile.plots[0].y], [[0, 1, 2], 1, 'columns', [1, null, 4]])
  })
})

describe('Pine Script mistakes', () => {
  it('explains them', async () => {
    const head = '//@version=5\nindicator("x")\n'
    assert.match(await failure(`${head}plot(sma(close, 3))`), /'ta\.sma'/)
    assert.match(await failure(`${head}enum A\n    x\nplot(A.y == A.x ? 1 : 0)`), /line 5: .*'y'/)
    assert.match(await failure(`${head}f(x) =>\n    y = x\nplot(f(1, 2))`), /line 5: f\(\)/)
    assert.match(await failure('//@version=5\nplot(close)'), /indicator\(\)/)
  })
})

describe('Pine Script drawing', () => {
  const data = bars([10, 12, 9, 11], [11, 13, 10, 12], [12, 14, 11, 13])
  const painted = (calls: ReturnType<Run['paint']>): string[] => calls.filter(c => c.call === 'fillText').map(c => String(c.args[0]))

  it('puts what a script forces onto the candles there, and nothing else', async () => {
    const r = await run(`//@version=5
indicator("x")
plot(close, "own")
plot(close, "forced", color.red, force_overlay=true)
barcolor(color.lime)
bgcolor(color.new(color.blue, 50))
if barstate.islast
    label.new(bar_index, close, "own")
    label.new(bar_index, close, "forced", force_overlay=true, tooltip="a tip")`, data)
    const own = r.paint(data)
    const candles = r.paint(data, 'drawOnCandles')
    assert.deepEqual([painted(own), painted(candles)], [['own'], ['forced']])
    assert.ok(candles.some(c => c.call === 'fillRect' && c.fill.startsWith('#00E676')))
    assert.ok(!own.some(c => c.call === 'fillRect' && c.fill.startsWith('#00E676')))
    assert.ok(!candles.some(c => c.fill === '#2962FF80' && c.call === 'fillRect'))
    // Only its own plot takes part in the axis of its pane.
    assert.deepEqual(r.template.figures?.map(f => f.key), ['p0'])
    const box = candles.find(c => c.call === 'roundRect')!.args as number[]
    assert.equal(tooltipAt(r.indicator, 'candles', box[0] + 2, box[1] + 2), 'a tip')
    assert.equal(tooltipAt(r.indicator, 'candles', 1, 1), null)
  })

  it('marks the trades of a strategy', async () => {
    const source = (overlay: boolean): string => `//@version=5\nstrategy("x", overlay=${overlay})\nif bar_index == 0\n    strategy.entry("Go", strategy.long, 3)\nif bar_index == 1\n    strategy.close("Go", comment="Stop")`
    const over = await run(source(true), data)
    assert.deepEqual(painted(over.paint(data)), ['Go', '+3', 'Stop', '-3'])
    const below = await run(source(false), data)
    assert.deepEqual([painted(below.paint(data)), painted(below.paint(data, 'drawOnCandles'))], [[], ['Go', '+3', 'Stop', '-3']])
  })

  it('layers plots by kind, or as the script orders them', async () => {
    const source = (order: string): string => `//@version=5\nindicator("x", overlay=true${order})\nplot(close, color=color.red)\nhline(10, color=color.blue)`
    const strokes = async (order: string): Promise<string[]> => (await run(source(order), data)).paint(data).filter(c => c.call === 'stroke').map(c => c.stroke.slice(0, 7))
    assert.deepEqual(await strokes(''), ['#2962FF', '#FF5252'])
    assert.deepEqual(await strokes(', explicit_plot_zorder=true'), ['#FF5252', '#2962FF'])
  })

  it('runs again when other bars come into view, for scripts that ask', async () => {
    const source = 'plot(time == chart.left_visible_bar_time ? close : na)'
    const r = new Run(source)
    let from = 0
    const visibleBars = (): { from: number, to: number } => ({ from, to: 2 })
    await r.on(data, { visibleBars })
    assert.ok(r.indicator.followsVisibleRange)
    assert.deepEqual(r.plot(), [11, undefined, undefined])
    from = 1
    await r.on(data, { visibleBars })
    assert.deepEqual(r.plot(), [undefined, 12, undefined])
  })

  it('knows the colors of the chart', async () => {
    const r = new Run('plot(close, color=chart.bg_color)\nplot(close, color=chart.fg_color)')
    await r.on(data, { colors: () => ({ background: 'rgb(19, 23, 34)', text: '#abc' }) })
    assert.deepEqual([r.rows[2].c0, r.rows[2].c1], ['#131722', '#AABBCC'])
  })
})
