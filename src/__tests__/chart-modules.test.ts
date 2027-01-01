import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'

import AlertManager from '../chart/AlertManager'
import BarReplay from '../chart/BarReplay'
import ChartTemplateManager from '../chart/ChartTemplateManager'
import createCompareIndicator from '../chart/CompareOverlay'
import { domPlugin } from '../chart/DOMPane'
import { snapAngle } from '../chart/DrawingSnapper'
import DrawingTemplates from '../chart/DrawingTemplates'
import { forwardFill, mtfIndicator, resampleBars } from '../chart/MultiTimeframe'
import { generateKagi, generateRangeBars, generateRenko } from '../chart/NonTimeBars'
import { computePFColumns, generatePointAndFigure } from '../chart/PointAndFigure'
import { transformCandles, untransformPrice } from '../chart/PriceScaleTransform'
import SessionVisualizer from '../chart/SessionVisualizer'
import UndoManager from '../chart/UndoManager'
import { findValueArea, volumeProfilePlugin } from '../chart/VolumeProfilePlugin'
import WatchlistManager from '../chart/WatchlistManager'
import { zigzag, zigzagPlugin } from '../chart/ZigzagPattern'
import { getOverlayClass } from '../engine'
import type { AstroneumHandle, CandleData, Chart, OverlayCreate, Period, Viewport } from '../types'
import { deepEqual } from '../utils'

const MINUTE = 60_000
const DAY = 86_400_000

/** One bar per close, a minute apart, that trades from the previous close to its own. */
const closes = (...values: number[]): CandleData[] => values.map((close, index) => {
  const open = values[index - 1] ?? close
  return { timestamp: index * MINUTE, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 10 }
})
const body = ({ open, close }: CandleData): [number, number] => [open, close]
const isAscending = (bars: CandleData[]): boolean => bars.every((bar, i) => i === 0 || bar.timestamp > bars[i - 1].timestamp)
const totalVolume = (bars: CandleData[]): number => bars.reduce((sum, bar) => sum + (bar.volume ?? 0), 0)

describe('BarReplay', () => {
  const period: Period = { multiplier: 1, timespan: 'minute', text: '1m' }
  const create = (options: Partial<ConstructorParameters<typeof BarReplay>[0]> = {}): BarReplay => new BarReplay({
    datafeed: {
      searchSymbols: async () => [],
      getHistoryData: async () => closes(1, 2, 3, 4),
      subscribe: () => {},
      unsubscribe: () => {}
    },
    symbol: { ticker: 'AAA' },
    period,
    initialBars: 1,
    ...options
  })

  afterEach(() => { mock.timers.reset() })

  it('accepts options that are explicitly undefined', async () => {
    const replay = create({ onBar: undefined, endTime: undefined, onStateChange: undefined })
    await replay.load()
    replay.stepForward()
    assert.equal(replay.cursor, 1)
  })

  it('finishes once and goes on after seeking back', async () => {
    let finished = 0
    const replay = create({ onFinish: () => { finished++ } })
    await replay.load()
    for (let i = 0; i < 6; i++) replay.stepForward()
    assert.equal(finished, 1)
    assert.equal(replay.state, 'finished')
    replay.seekTo(0)
    assert.equal(replay.state, 'paused')
    replay.stepForward()
    assert.equal(replay.cursor, 1)
  })

  it('stops the running replay when it loads again', async () => {
    mock.timers.enable({ apis: ['setInterval'] })
    const replay = create({ intervalMs: 100 })
    await replay.load()
    replay.play()
    mock.timers.tick(100)
    assert.equal(replay.cursor, 1)
    await replay.load()
    mock.timers.tick(500)
    assert.equal(replay.cursor, 0)
  })
})

describe('non-time bars', () => {
  it('Renko: turns around after two bricks, without covering the last one again', () => {
    assert.deepEqual(generateRenko(closes(100, 121, 110, 101, 100, 79), 10).map(body), [
      [100, 100], [100, 110], [110, 120], [110, 100], [100, 90], [90, 80]
    ])
  })

  it('Renko: keeps the volume of bars that form no brick, and survives rounding', () => {
    const data = closes(100, 100.1, 100.2, 100.3)
    const bricks = generateRenko(data, 0.1)
    assert.equal(bricks.length, 4)
    const quiet = generateRenko(closes(100, 104, 109, 110), 10)
    assert.equal(totalVolume(quiet), 40)
    assert.ok(isAscending(bricks))
  })

  it('Kagi: runs from turning point to turning point and includes the open line', () => {
    const lines = generateKagi(closes(100, 104, 110, 109, 100, 95, 96, 105), 3)
    assert.deepEqual(lines.map(body), [[100, 110], [110, 95], [95, 105]])
    assert.equal(totalVolume(lines), 80)
    assert.deepEqual(generateKagi(closes(100, 101, 100), 3), [])
  })

  it('Range bars: cover exactly the range and keep volume and price path', () => {
    const data = closes(100, 125, 104)
    const bars = generateRangeBars(data, 10)
    assert.deepEqual(bars.slice(0, -1).map(({ high, low }) => high - low), [10, 10, 10, 10])
    assert.deepEqual(bars.map(body), [[100, 110], [110, 120], [120, 115], [115, 105], [105, 104]])
    assert.ok(Math.abs(totalVolume(bars) - totalVolume(data)) < 1e-9)
    assert.ok(isAscending(bars))
  })
})

describe('Point & Figure', () => {
  const data = closes(100, 130, 110, 99, 128)

  it('counts the boxes of every column', () => {
    assert.deepEqual(computePFColumns(data, { boxSize: 10, reversal: 2, method: 'close' }), [
      { type: 'X', bottom: 110, top: 130, boxes: 3, columnIndex: 0 },
      { type: 'O', bottom: 100, top: 120, boxes: 3, columnIndex: 1 },
      { type: 'X', bottom: 110, top: 120, boxes: 2, columnIndex: 2 }
    ])
  })

  it('uses only the close when asked to', () => {
    const spike = closes(100, 101, 100).map(bar => ({ ...bar, high: 150 }))
    assert.equal(computePFColumns(spike, { boxSize: 10, method: 'close' }).length, 0)
    assert.deepEqual(computePFColumns(spike, { boxSize: 10, method: 'hilo' }).map(({ type }) => type), ['X', 'O', 'X'])
  })

  it('draws boxes of one size in the order of the price', () => {
    const bars = generatePointAndFigure(data, 10, 2)
    assert.deepEqual(bars.map(body), [
      [100, 110], [110, 120], [120, 130], [130, 120], [120, 110], [110, 100], [100, 110], [110, 120]
    ])
    assert.equal(bars[0].timestamp, data[0].timestamp)
    assert.ok(isAscending(bars))
  })

  it('finds a box size for very cheap symbols', () => {
    assert.ok(computePFColumns(closes(0.00002, 0.000022, 0.00002)).length > 0)
  })
})

describe('price scales', () => {
  it('converts every scale back to the price', () => {
    const data = closes(80, 100)
    for (const mode of ['log', 'percent', 'indexed'] as const) {
      const shown = transformCandles(data, mode, 80)[1].close
      assert.ok(Math.abs(untransformPrice(shown, mode, 80) - 100) < 1e-9, mode)
    }
  })
})

describe('multi-timeframe', () => {
  const week: Period = { multiplier: 1, timespan: 'week', text: 'W' }
  const month: Period = { multiplier: 1, timespan: 'month', text: 'M' }
  const days = Array.from({ length: 60 }, (_, i): CandleData => ({ timestamp: Date.UTC(2024, 0, 1) + i * DAY, open: i, high: i, low: i, close: i }))

  it('starts weeks on Monday and months on the first', () => {
    assert.ok(resampleBars(days, week).every(({ timestamp }) => new Date(timestamp).getUTCDay() === 1))
    assert.deepEqual(resampleBars(days, month).map(({ timestamp, close }) => [timestamp, close]), [
      [Date.UTC(2024, 0, 1), 30], [Date.UTC(2024, 1, 1), 59]
    ])
  })

  it('does not fill bars before the first value', () => {
    const at = (timestamp: number): { timestamp: number } => ({ timestamp })
    assert.deepEqual(forwardFill([1, 2], [at(10), at(20)], [at(5), at(10), at(15), at(25)]), [NaN, 1, 1, 2])
  })

  it('gives each bar the value of its own period', () => {
    const monthly = mtfIndicator(days, month, bars => bars.map(bar => bar.close))
    assert.deepEqual([monthly.getValue(0), monthly.getValue(30), monthly.getValue(31), monthly.getValue(60)], [30, 30, 59, null])
  })
})

describe('AlertManager', () => {
  const manager = AlertManager.getInstance()
  afterEach(() => { manager.clear() })

  it('fires an every_bar alert once per bar', () => {
    const fired: number[] = []
    const stop = manager.onTriggered((_alert, price) => { fired.push(price) })
    manager.add({ symbol: 'AAA', condition: 'above', price: 10, frequency: 'every_bar', soundEnabled: false })
    for (const [price, timestamp] of [[11, 0], [12, 0], [13, MINUTE], [14, MINUTE]]) manager.check({ symbol: 'AAA', price, timestamp })
    stop()
    assert.deepEqual(fired, [11, 13])
  })

  it('fires an every_bar alert once per bar when charts of two periods check it in turn', () => {
    let fired = 0
    const stop = manager.onTriggered(() => { fired++ })
    manager.add({ symbol: 'AAA', condition: 'above', price: 10, frequency: 'every_bar', soundEnabled: false })
    for (const timestamp of [5 * MINUTE, 0, 5 * MINUTE, 0, 6 * MINUTE, 0]) manager.check({ symbol: 'AAA', price: 11, timestamp })
    stop()
    assert.equal(fired, 2)
  })

  it('records when an alert fired, not when its bar began', () => {
    const before = Date.now()
    const id = manager.add({ symbol: 'AAA', condition: 'below', price: 10, soundEnabled: false })
    manager.check({ symbol: 'AAA', price: 9, timestamp: 0 })
    const alert = manager.getAll().find(a => a.id === id)
    assert.equal(alert?.status, 'triggered')
    assert.ok(Date.parse(alert?.triggeredAt ?? '') >= before)
  })

  it('goes on when the browser refuses to show a notification', () => {
    const scope = globalThis as { Notification?: unknown }
    const original = scope.Notification
    scope.Notification = class {
      static permission = 'granted'
      constructor () { throw new TypeError('Illegal constructor') }
    }
    let fired = 0
    const stop = manager.onTriggered(() => { fired++ })
    try {
      manager.add({ symbol: 'AAA', condition: 'above', price: 10, soundEnabled: false, notificationEnabled: true })
      manager.add({ symbol: 'AAA', condition: 'above', price: 10, soundEnabled: false })
      manager.check({ symbol: 'AAA', price: 11, timestamp: 0 })
    } finally {
      stop()
      scope.Notification = original
    }
    assert.equal(fired, 2)
  })
})

describe('SessionVisualizer', () => {
  const bar = (timestamp: number, price = 1): CandleData => ({
    timestamp, open: price, high: price + 1, low: price - 1, close: price + 0.5
  })
  const hour: Period = { multiplier: 1, timespan: 'hour', text: '1H' }

  /** A chart that keeps its overlays by group and counts the changes to them. */
  function createSessionChart (data: CandleData[], period: Period, visible = { from: 0, to: data.length }) {
    const state = { overlays: new Map<string, OverlayCreate[]>(), changes: 0, visible }
    const chart = {
      getDataList: () => data,
      getPeriod: () => period,
      getVisibleRange: () => state.visible,
      createOverlay: (overlay: OverlayCreate) => {
        state.changes++
        const group = overlay.groupId ?? ''
        state.overlays.set(group, [...state.overlays.get(group) ?? [], overlay])
      },
      overrideOverlay: ({ groupId = '', points }: OverlayCreate) => {
        const group = state.overlays.get(groupId)
        if (group === undefined) return false
        state.changes++
        for (const overlay of group) overlay.points = points
        return true
      },
      removeOverlay: ({ groupId }: { groupId: string }) => { state.overlays.delete(groupId) },
      subscribeAction: () => {},
      unsubscribeAction: () => {}
    } as unknown as Chart
    const times = (): string[] => [...state.overlays.values()].flat()
      .flatMap(({ points = [] }) => points.map(({ timestamp = NaN }) => new Date(timestamp).toISOString().slice(5, 16)))
    return { chart, state, times }
  }

  it('shows the levels of the last regular session in its timezone', () => {
    // New York is UTC-5 in January: the session is 14:30 to 21:00 UTC.
    const at = (day: number, hour: number, minute: number, price: number): CandleData => bar(Date.UTC(2024, 0, day, hour, minute), price)
    const data = [at(4, 15, 0, 50), at(5, 14, 0, 90), at(5, 14, 30, 100), at(5, 18, 0, 105), at(5, 20, 30, 102), at(5, 21, 0, 200), at(6, 1, 0, 300)]
    const { chart, state } = createSessionChart(data, hour)
    const sessions = new SessionVisualizer(chart, { showExtendedHours: false })
    sessions.enable()
    const levels = [...state.overlays.values()].flat().map(({ extendData, points }) => [extendData, points?.[0].value])
    assert.deepEqual(Object.fromEntries(levels), { Open: 100, Close: 102.5, High: 106, Low: 99 })
    sessions.disable()
    assert.equal(state.overlays.size, 0)
  })

  // The clocks in New York went forward on 10 March 2024: 14:30 to 21:00 UTC became 13:30 to 20:00.
  const start = Date.UTC(2024, 2, 9, 12)
  const halfHours = Array.from({ length: 96 }, (_, i) => bar(start + i * 30 * MINUTE))
  const halfHour: Period = { multiplier: 30, timespan: 'minute', text: '30m' }

  it('shades the bars outside the regular session, also when the clocks change', () => {
    const { chart, state, times } = createSessionChart(halfHours, halfHour)
    const sessions = new SessionVisualizer(chart, { showSessionLevels: false })
    sessions.enable()
    assert.deepEqual(times(), [
      '03-09T12:00', '03-09T14:00', '03-09T21:00', '03-10T13:00', '03-10T20:00', '03-11T11:30'
    ])
    sessions.disable()
    assert.equal(state.overlays.size, 0)
  })

  it('shades a screen ahead and leaves the chart alone while nothing changes', t => {
    const scope = globalThis as unknown as Record<string, unknown>
    const { requestAnimationFrame, cancelAnimationFrame } = scope
    scope.requestAnimationFrame = (callback: () => void) => { callback(); return 1 }
    scope.cancelAnimationFrame = () => {}
    t.after(() => { Object.assign(scope, { requestAnimationFrame, cancelAnimationFrame }) })

    const { chart, state, times } = createSessionChart(halfHours, halfHour, { from: 20, to: 30 })
    const sessions = new SessionVisualizer(chart, { showSessionLevels: false })
    sessions.enable()
    assert.deepEqual(times(), ['03-09T21:00', '03-10T07:30'])
    sessions.refresh()
    assert.equal(state.changes, 1)
    state.visible = { from: 50, to: 60 }
    sessions.refresh()
    assert.deepEqual(times(), ['03-10T08:00', '03-10T13:00', '03-10T20:00', '03-10T22:30'])
    assert.equal(state.changes, 2)
    // All of it lies in the regular session.
    state.visible = { from: 7, to: 9 }
    sessions.refresh()
    assert.deepEqual(times(), [])
    sessions.disable()
  })

  it('shades nothing on daily bars or when it is switched off', () => {
    const daily = createSessionChart(Array.from({ length: 5 }, (_, i) => bar(start + i * DAY)), { multiplier: 1, timespan: 'day', text: '1D' })
    new SessionVisualizer(daily.chart, { showSessionLevels: false }).enable()
    assert.equal(daily.state.overlays.size, 0)
    const off = createSessionChart(halfHours, halfHour)
    new SessionVisualizer(off.chart, { showSessionLevels: false, showExtendedHours: false }).enable()
    assert.equal(off.state.overlays.size, 0)
  })

  it('draws each band over the full width of its bars and the full height of the pane', () => {
    const { chart, state } = createSessionChart(halfHours, halfHour)
    new SessionVisualizer(chart, { showSessionLevels: false }).enable()
    const [[{ name }]] = [...state.overlays.values()]
    const Template = getOverlayClass(name)
    assert.ok(Template)
    const overlay = new Template()
    const figure = overlay.createPointFigures?.({
      chart: { getBarSpace: () => ({ bar: 10 }) } as unknown as Chart,
      overlay,
      coordinates: [{ x: 5, y: 0 }, { x: 45, y: 0 }, { x: 95, y: 0 }, { x: 95, y: 0 }],
      bounding: { width: 200, height: 80, left: 0, right: 0, top: 0, bottom: 0 },
      xAxis: null,
      yAxis: null
    })
    assert.ok(figure !== undefined && !Array.isArray(figure))
    assert.equal(figure.ignoreEvent, true)
    assert.deepEqual(figure.attrs, [{ x: 0, y: 0, width: 50, height: 80 }, { x: 90, y: 0, width: 10, height: 80 }])
  })
})

describe('row and line plugins', () => {
  const viewport: Viewport = {
    priceMin: 100, priceMax: 200, timeMin: 0, timeMax: 0, barFrom: 2, barTo: 12, resolution: [100, 100]
  } as unknown as Viewport

  /** A 2D context that records what the plugins draw. */
  function createContext (): { ctx: CanvasRenderingContext2D; rects: number[][]; points: number[][]; texts: string[] } {
    const rects: number[][] = []
    const points: number[][] = []
    const texts: string[] = []
    const ctx = {
      fillRect: (...rect: number[]) => { rects.push(rect) },
      moveTo: (...point: number[]) => { points.push(point) },
      lineTo: (...point: number[]) => { points.push(point) },
      fillText: (text: string) => { texts.push(text) },
      beginPath: () => {}, stroke: () => {}, fill: () => {}, arc: () => {}, save: () => {}, restore: () => {}, setLineDash: () => {}
    }
    return { ctx: ctx as unknown as CanvasRenderingContext2D, rects, points, texts }
  }

  it('draws volume rows where their prices are', () => {
    const rows = [110, 130, 150, 170, 190].map(price => ({ price, volume: 10, cumulative: 0 }))
    const { ctx, rects } = createContext()
    volumeProfilePlugin.render2D?.(ctx, rows, viewport)
    assert.deepEqual(rects.map(([, y, , height]) => [Math.round(y), Math.round(height)]), [[80, 19], [60, 19], [40, 19], [20, 19], [0, 19]])
  })

  it('counts bars that trade at one price, also at the very top', async () => {
    const flat = (price: number, volume: number): CandleData => ({ timestamp: 0, open: price, high: price, low: price, close: price, volume })
    const data = [flat(100, 3), flat(200, 7)]
    const profile = await volumeProfilePlugin.calc(data, [5])
    assert.deepEqual(profile.map(({ volume }) => volume), [3, 0, 0, 0, 7])
    const levels = await domPlugin.calc(data, [5])
    assert.deepEqual(levels.map(({ totalVolume: volume }) => volume), [7, 0, 0, 0, 3])
  })

  it('builds the value area around the busiest price', () => {
    const rows = [30, 1, 5, 50, 20, 2].map((volume, index) => ({ price: index, volume, cumulative: 0 }))
    assert.deepEqual(findValueArea(rows), { poc: 3, low: 2, high: 5 })
  })

  it('zigzag keeps the highest of several highs and draws pivots at their bars', () => {
    const data = closes(5, 6, 9, 7, 8, 12, 7, 6, 3, 4, 5).map(bar => ({ ...bar, high: bar.close, low: bar.close - 0.5 }))
    const pivots = zigzag(data, 2)
    assert.deepEqual(pivots.flatMap((price, index) => isNaN(price) ? [] : [[index, price]]), [[5, 12], [8, 2.5]])

    const { ctx, points } = createContext()
    const output = new Array<number>(20).fill(NaN)
    output[2] = 100
    output[7] = 200
    zigzagPlugin.render2D?.(ctx, output, viewport)
    assert.deepEqual(points, [[0, 100], [50, 0]])
  })

  it('compares symbols by time, scaled to the same start', async () => {
    const requests: Array<[number, number]> = []
    const compare = createCompareIndicator({ ticker: 'BBB' }, {
      searchSymbols: async () => [],
      getHistoryData: async (_symbol, _period, from, to) => {
        requests.push([from, to])
        // No bar in minute 2.
        return [[1, 50], [3, 75], [4, 100]].map(([minute, close]) => ({ ...closes(close)[0], timestamp: minute * MINUTE }))
          .filter(({ timestamp }) => timestamp >= from && timestamp <= to)
      },
      subscribe: () => {},
      unsubscribe: () => {}
    }, { multiplier: 1, timespan: 'minute', text: '1m' }, '#f60')

    const data = closes(10, 20, 30, 40)
    assert.deepEqual(await compare.calc(data, []), [NaN, 20, 20, 30])
    await compare.calc(data, [])
    assert.equal(requests.length, 1)
    assert.deepEqual(await compare.calc([...data, { ...data[3], timestamp: 4 * MINUTE }], []), [NaN, 20, 20, 30, 40])
    assert.deepEqual(requests[1], [3 * MINUTE, 4 * MINUTE])
  })
})

describe('chart state helpers', () => {
  it('undoes and redoes drawings only', () => {
    let state = { symbol: { ticker: 'AAA' }, overlays: [] as string[] }
    const chart = {
      serializeState: () => structuredClone(state),
      loadState: (next: typeof state) => { state = next }
    } as unknown as AstroneumHandle
    const undo = new UndoManager(chart)
    state.overlays = ['line']
    undo.record()
    state.overlays = ['line', 'circle']
    undo.record()
    state.symbol = { ticker: 'BBB' }

    assert.equal(undo.undo(), true)
    assert.deepEqual(state, { symbol: { ticker: 'BBB' }, overlays: ['line'] })
    assert.equal(undo.undo(), true)
    assert.equal(undo.undo(), false)
    assert.equal(undo.redo(), true)
    assert.deepEqual(state.overlays, ['line'])
    state.overlays = ['text']
    undo.record()
    assert.equal(undo.redo(), false)
  })

  it('applies a template without changing symbol and period', () => {
    const templates = ChartTemplateManager.getInstance()
    const period: Period = { multiplier: 1, timespan: 'day', text: 'D' }
    let loaded: unknown = null
    const chart = { getSymbol: () => ({ ticker: 'BBB' }), getPeriod: () => period, loadState: (state: unknown) => { loaded = state } } as unknown as AstroneumHandle
    const state = { version: 1, theme: 'dark', symbol: { ticker: 'AAA' }, period, overlays: [] } as unknown as Parameters<typeof templates.save>[1]
    templates.save(' mine ', state)
    assert.equal(templates.load('mine', chart), true)
    assert.deepEqual(loaded, { ...state, symbol: { ticker: 'BBB' }, period })
    assert.equal(templates.delete('mine'), true)
  })

  it('gives back the styles of a drawing after a preview', () => {
    const overlay = { id: 'a', styles: { line: { color: 'red' } } as Record<string, Record<string, unknown>> }
    const chart = {
      getOverlays: () => [overlay],
      getStyles: () => ({ overlay: { line: { color: 'black', size: 1, style: 'solid', smooth: false } } }),
      // Merges into the drawing, like the engine does.
      overrideOverlay: ({ styles }: { styles?: unknown }) => {
        for (const [part, values] of Object.entries(styles as typeof overlay.styles)) overlay.styles[part] = Object.assign(overlay.styles[part] ?? {}, values)
      }
    }
    const revert = DrawingTemplates.getInstance().preview('thick_orange', 'a', chart)
    assert.deepEqual(overlay.styles.line, { color: '#f77c00', size: 3, style: 'solid' })
    revert?.()
    assert.deepEqual(overlay.styles.line, { color: 'red', size: 1, style: 'solid' })
  })

  it('ignores watchlist moves to places that do not exist', () => {
    const manager = WatchlistManager.getInstance()
    const { id } = manager.createList('Test')
    manager.addSymbol(id, { ticker: 'AAA' })
    manager.addSymbol(id, { ticker: 'BBB' })
    manager.reorderSymbols(id, 5, 0)
    manager.reorderSymbols(id, 0, -1)
    manager.reorderSymbols(id, 0, 1)
    assert.deepEqual(manager.getSymbols(id).map(({ ticker }) => ticker), ['BBB', 'AAA'])
    manager.deleteList(id)
  })

  it('snaps angles to the nearest direction and keeps their half', () => {
    const degrees = (angle: number | null): number | null => angle === null ? null : Math.round(angle * 180 / Math.PI)
    const snap = (angle: number): number | null => degrees(snapAngle(angle * Math.PI / 180))
    assert.deepEqual([2, 43, 178, 20, 182, 226, -44].map(snap), [0, 45, 180, null, 180, 225, -45])
  })

  it('compares props by value', () => {
    assert.ok(deepEqual({ a: [1, { b: NaN }] }, { a: [1, { b: NaN }] }))
    assert.ok(!deepEqual({ a: undefined }, { b: undefined }))
    assert.ok(!deepEqual([1, 2], { 0: 1, 1: 2 }))
    assert.ok(!deepEqual(new Date(0), new Date(1)))
  })
})
