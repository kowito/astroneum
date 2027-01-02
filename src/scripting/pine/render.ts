import type { CandleData } from '@/types'
import type { IndicatorDrawParams } from '@/engine/component/Indicator'
import { channel, fromCss, withTransparency } from './builtins/core'
import type { StrategyFill } from './broker'
import { cellAt, type Cell } from './builtins/drawing'
import { DEFAULT_COLOR, offsetOf, shows, type PineOutput } from './index'
import { lastAtOrBefore, type PlotOutput } from './runtime'
import { PlotRef, isNa, type Drawing, type PineError, type Value } from './values'

interface View {
  ctx: CanvasRenderingContext2D
  width: number
  height: number
  /** Visible bars, `to` not included. It can lie beyond the last bar, where plots with an offset go on. */
  from: number
  to: number
  n: number
  /** Distance between bars and width of a candle, in pixels. */
  space: number
  candle: number
  x: (index: number) => number
  y: (value: number) => number
  /** A bar of the chart. */
  bar: (index: number) => CandleData | undefined
  high: (index: number) => number
  low: (index: number) => number
  indexAt: (time: number) => number
  /** Places that show a text when pointed at. */
  hints: Hint[]
}

export interface Hint { x: number, y: number, width: number, height: number, text: string }

/** Part of the chart that is drawn: the pane of the script itself, or the candles for a script in another pane. */
export type Place = 'own' | 'candles'

/**
 * A script on the price pane is drawn in two parts: its plots and drawings behind the candles,
 * and in front of them what could not be seen there.
 */
export type Part = 'behind' | 'front' | 'all'

const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
const MONO = 'Menlo, Consolas, monospace'
const TEXT_SIZES: Record<string, number> = { auto: 12, tiny: 9, small: 11, normal: 13, large: 18, huge: 26 }
const SHAPE_SIZES: Record<string, number> = { auto: 10, tiny: 7, small: 10, normal: 15, large: 24, huge: 36 }

const sizeOf = (sizes: Record<string, number>, v: Value, fallback: string): number => typeof v === 'number' && v > 0 ? v : sizes[v as string] ?? sizes[fallback]
const textOf = (v: Value): string => isNa(v) ? '' : String(v)
/** `formatting` is the sum of `text.format_bold` (1) and `text.format_italic` (2). */
const fontOf = (size: number, family: Value = null, formatting: Value = 0): string =>
  `${(formatting & 2) !== 0 ? 'italic ' : ''}${(formatting & 1) !== 0 ? 'bold ' : ''}${size}px ${family === 'font.family_monospace' ? MONO : SANS}`
/** Is there something to paint with this color? */
const visible = (color: Value): color is string => typeof color === 'string' && (color.length === 7 || !color.endsWith('00'))
const isSet = (v: Value): boolean => v === true || (typeof v === 'number' && v !== 0 && !isNa(v))

/** Draw everything a script put on the chart. */
export function drawPine ({ ctx, chart, bounding, xAxis, yAxis }: IndicatorDrawParams<unknown, unknown, unknown>, output: PineOutput, place: Place, part: Part = 'all'): void {
  if (output.error !== null) {
    if (place === 'own' && part !== 'behind') drawError(ctx, bounding.height, output.error)
    return
  }
  const data = chart.getDataList()
  const range = chart.getVisibleRange()
  const space = chart.getBarSpace()
  let times: number[] | null = null
  // The script may have left out the first bars of the chart, and counts from the first one it got.
  const { skipped } = output
  const bar = (i: number): CandleData | undefined => data[i + skipped]
  const view: View = {
    ctx,
    width: bounding.width,
    height: bounding.height,
    from: Math.max(0, range.from - 1 - skipped),
    to: range.realTo + 1 - skipped,
    n: data.length - skipped,
    space: space.bar,
    candle: space.gapBar,
    x: i => xAxis.convertToPixel(i + skipped),
    y: v => yAxis.convertToPixel(v),
    bar,
    high: i => bar(i)?.high ?? NaN,
    low: i => bar(i)?.low ?? NaN,
    indexAt: t => {
      times ??= data.map(d => d.timestamp)
      const i = lastAtOrBefore(times, t)
      const step = times.length > 1 ? times[times.length - 1] - times[times.length - 2] : 1
      if (i < 0) return (t - times[0]) / step - skipped
      return (i === times.length - 1 ? i + (t - times[i]) / step : i) - skipped
    },
    hints: output.hints[part === 'behind' ? part : place] = []
  }

  // A script in a pane of its own can still put things on the candles.
  const onCandles = output.overlay || place === 'candles'
  const belongs = (forced: Value): boolean => output.overlay || (forced === true) === (place === 'candles')
  const isNow = (inFront: boolean): boolean => part === 'all' || inFront === (part === 'front')
  const plots = output.plots.filter(p => p !== undefined && shows(p, 1) && isNow(p.kind === 'barcolor') &&
    (p.kind === 'barcolor' ? onCandles : belongs(isForced(p, output.plots))))
  ctx.lineJoin = 'round'
  // `explicit_plot_zorder` draws in the order of the script; otherwise that only decides within a kind.
  for (const layer of output.info.ordered === true ? ORDERED_LAYERS : LAYERS) {
    for (const p of plots) if (layer.includes(p.kind)) DRAW_PLOT[p.kind](view, p, output.plots)
  }

  const drawings = output.drawings().filter(d => !d.deleted && isNow(d.kind === 'table') && belongs(d.kind === 'linefill' ? (d.p.line1 as Drawing).p.force_overlay : d.p.force_overlay))
  for (const kind of ['box', 'linefill', 'polyline', 'line', 'label', 'table'] as const) {
    for (const d of drawings) if (d.kind === kind) DRAW[kind](view, d.p, d)
  }
  const fills = output.strategy?.broker?.fills
  if (onCandles && part !== 'behind' && fills !== undefined) drawTrades(view, fills, outlineFor(chart.getStyles().yAxis.tickText.color))
}

/** Does the plot go on the candles, whatever the pane of the script? A fill goes where its plots are. */
export function isForced (p: PlotOutput, plots: PlotOutput[]): boolean {
  const of: Value = p.kind === 'fill' ? p.opts.plot1 : undefined
  return (of instanceof PlotRef ? plots[of.index].opts : p.opts).force_overlay === true
}

const LAYERS: Array<Array<PlotOutput['kind']>> = [['bgcolor'], ['fill'], ['barcolor'], ['hline'], ['plotcandle'], ['plotbar'], ['plot'], ['plotshape'], ['plotchar'], ['plotarrow']]
const ORDERED_LAYERS: typeof LAYERS = [['bgcolor'], ['barcolor'], ['fill', 'hline', 'plotcandle', 'plotbar', 'plot', 'plotshape', 'plotchar', 'plotarrow']]

function drawError (ctx: CanvasRenderingContext2D, height: number, error: PineError): void {
  const text = `Pine Script, line ${error.line}: ${error.message}`
  ctx.font = fontOf(12)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = 'rgba(239, 83, 80, 0.15)'
  ctx.fillRect(8, height - 30, ctx.measureText(text).width + 16, 22)
  ctx.fillStyle = '#EF5350'
  ctx.fillText(text, 16, height - 19)
}

// ---------------------------------------------------------------------------
// Plots
// ---------------------------------------------------------------------------

/** First bar that `show_last` leaves visible. */
function startOf (view: View, p: PlotOutput): number {
  const last: Value = p.opts.show_last
  return isNa(last) ? view.from : Math.max(view.from, view.n - last)
}

/** Bars whose plotted position is in view, as indexes into the series. */
function barsOf (view: View, p: PlotOutput): { from: number, to: number, offset: number } {
  const offset = offsetOf(p)
  return { from: Math.max(0, startOf(view, p) - Math.max(0, offset), view.from - offset), to: Math.min(view.n, view.to - offset), offset }
}

type DrawPlot = (view: View, p: PlotOutput, plots: PlotOutput[]) => void

function drawBackground (view: View, p: PlotOutput): void {
  const { ctx } = view
  const { from, to, offset } = barsOf(view, p)
  const colors = p.series.color
  const edge = (i: number): number => Math.round(view.x(i + offset) - view.space / 2)
  for (let i = from; i < to;) {
    const color: Value = colors[i]
    let end = i + 1
    // One rectangle for a run of the same color, or seams would show between bars.
    while (end < to && colors[end] === color) end++
    if (visible(color)) {
      ctx.fillStyle = color
      ctx.fillRect(edge(i), 0, edge(end) - edge(i), view.height)
    }
    i = end
  }
}

function drawLevel (view: View, p: PlotOutput): void {
  const { ctx } = view
  const { price, color = '#787B86FF', linestyle = 'hline.style_dashed', linewidth = 1 } = p.opts
  if (isNa(price) || !visible(color)) return
  const y = crisp(view.y(price), linewidth)
  stroke(ctx, color, linewidth, linestyle)
  ctx.beginPath()
  ctx.moveTo(0, y)
  ctx.lineTo(view.width, y)
  ctx.stroke()
  ctx.setLineDash([])
}

const crisp = (v: number, width: number): number => Math.round(v) + (Math.round(width) % 2 === 1 ? 0.5 : 0)

function stroke (ctx: CanvasRenderingContext2D, color: string, width: number, style: string): void {
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, width)
  ctx.setLineDash(style.endsWith('dashed') ? [6, 4] : style.endsWith('dotted') ? [Math.max(1, width), 3] : [])
}

function drawPlot (view: View, p: PlotOutput): void {
  const { ctx } = view
  const { linewidth = 1, style = 'plot.style_line', histbase = 0, trackprice, join, linestyle = '' } = p.opts
  const values: number[] = p.series.series
  const colors = p.series.color
  const colorAt = (i: number): Value => colors === undefined ? DEFAULT_COLOR : colors[i]
  const { from, to, offset } = barsOf(view, p)
  const width = Math.max(1, linewidth)

  switch (style) {
    case 'plot.style_histogram': case 'plot.style_columns': {
      const base = Math.max(-1, Math.min(view.height + 1, view.y(histbase)))
      const w = style === 'plot.style_columns' ? Math.max(1, view.candle) : Math.min(width, Math.max(1, view.space))
      for (let i = from; i < to; i++) {
        const color = colorAt(i)
        if (isNa(values[i]) || !visible(color)) continue
        const y = view.y(values[i])
        ctx.fillStyle = color
        ctx.fillRect(view.x(i + offset) - w / 2, Math.min(y, base), w, Math.max(1, Math.abs(base - y)))
      }
      break
    }
    case 'plot.style_circles': case 'plot.style_cross': {
      if (join === true) strokeSeries(view, values, colorAt, from, to, offset, 1, false, false, '')
      for (let i = from; i < to; i++) {
        const color = colorAt(i)
        if (isNa(values[i]) || !visible(color)) continue
        drawShape(ctx, style === 'plot.style_circles' ? 'circle' : 'cross', view.x(i + offset), view.y(values[i]), style === 'plot.style_circles' ? width + 1 : width * 2 + 2, color)
      }
      break
    }
    case 'plot.style_area': case 'plot.style_areabr': {
      const base = Math.max(-1, Math.min(view.height + 1, view.y(histbase)))
      eachSegment(values, from, to, style === 'plot.style_areabr', (a, b) => {
        const color = colorAt(b)
        if (!visible(color)) return
        // Never more opaque than this, or the area would hide what is behind it.
        ctx.fillStyle = color.slice(7) < '66' && color.length === 9 ? color : `${color.slice(0, 7)}66`
        ctx.beginPath()
        ctx.moveTo(view.x(a + offset), base)
        ctx.lineTo(view.x(a + offset), view.y(values[a]))
        ctx.lineTo(view.x(b + offset), view.y(values[b]))
        ctx.lineTo(view.x(b + offset), base)
        ctx.fill()
      })
      strokeSeries(view, values, colorAt, from, to, offset, width, style === 'plot.style_areabr', false, linestyle)
      break
    }
    default:
      strokeSeries(view, values, colorAt, from, to, offset, width, style.endsWith('br'), style.startsWith('plot.style_stepline'), linestyle)
      if (style === 'plot.style_stepline_diamond') {
        for (let i = Math.max(1, from); i < to; i++) {
          const color = colorAt(i)
          if (!isNa(values[i]) && values[i] !== values[i - 1] && visible(color)) drawShape(ctx, 'diamond', view.x(i + offset), view.y(values[i]), 6 + width, color)
        }
      }
  }

  if (trackprice === true) {
    const last = lastValue(values)
    const color = colorAt(last)
    if (last >= 0 && visible(color)) {
      stroke(ctx, color, 1, 'dotted')
      ctx.beginPath()
      ctx.moveTo(0, crisp(view.y(values[last]), 1))
      ctx.lineTo(view.width, crisp(view.y(values[last]), 1))
      ctx.stroke()
      ctx.setLineDash([])
    }
  }
}

function lastValue (values: number[]): number {
  let i = values.length - 1
  while (i >= 0 && isNa(values[i])) i--
  return i
}

/** Pairs of neighbouring values. Without `breaks`, a pair can span bars that have none. */
function eachSegment (values: number[], from: number, to: number, breaks: boolean, f: (a: number, b: number) => void): void {
  let prev = from - 1
  if (!breaks) while (prev > 0 && isNa(values[prev])) prev--
  if (prev < 0 || isNa(values[prev])) prev = -1
  for (let i = Math.max(0, from); i < values.length; i++) {
    if (isNa(values[i])) {
      if (breaks) prev = -1
      if (i >= to && breaks) break
      continue
    }
    if (prev >= 0) f(prev, i)
    prev = i
    if (i >= to) break
  }
}

function strokeSeries (view: View, values: number[], colorAt: (i: number) => Value, from: number, to: number, offset: number, width: number, breaks: boolean, steps: boolean, linestyle: string): void {
  const { ctx } = view
  let current: Value = null
  const flush = (): void => { if (current !== null) ctx.stroke() }
  stroke(ctx, DEFAULT_COLOR, width, linestyle)
  eachSegment(values, from, to, breaks, (a, b) => {
    const color = colorAt(b)
    const x0 = view.x(a + offset)
    const y0 = view.y(values[a])
    const x1 = view.x(b + offset)
    const y1 = view.y(values[b])
    if (!visible(color)) { flush(); current = null; return }
    if (color !== current) {
      flush()
      current = color
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x0, y0)
    }
    if (steps) {
      const mid = (x0 + x1) / 2
      ctx.lineTo(mid, y0)
      ctx.lineTo(mid, y1)
    }
    ctx.lineTo(x1, y1)
  })
  flush()
  ctx.setLineDash([])
}

function drawFill (view: View, p: PlotOutput, plots: PlotOutput[]): void {
  const { ctx } = view
  const a: Value = p.opts.plot1 ?? p.opts.hline1
  const b: Value = p.opts.plot2 ?? p.opts.hline2
  if (!(a instanceof PlotRef) || !(b instanceof PlotRef)) return
  const edge = (ref: PlotRef): { at: (i: number) => number, offset: number } => {
    const plot = plots[ref.index]
    return ref.kind === 'hline' ? { at: () => plot.opts.price as number, offset: 0 } : { at: i => (plot.series.series[i] as number | undefined) ?? NaN, offset: offsetOf(plot) }
  }
  const top = edge(a)
  const bottom = edge(b)
  const from = startOf(view, p)
  const valid = (i: number): boolean => !isNa(top.at(i - top.offset)) && !isNa(bottom.at(i - bottom.offset))
  const { color: colors, top_value: topValue, bottom_value: bottomValue, top_color: topColor, bottom_color: bottomColor } = p.series
  const gradient = topValue !== undefined
  const plain = withTransparency('#2962FFFF', 90) as string
  const to = Math.min(view.to, Math.max(view.n + Math.min(top.offset, bottom.offset), view.from))
  const allLevels = a.kind === 'hline' && b.kind === 'hline'
  // The colors move along with the plots.
  const shift = a.kind === 'hline' ? bottom.offset : top.offset
  // Between two levels, the whole width of the pane is filled.
  const x = (i: number): number => allLevels && i === from ? 0 : allLevels && i === to - 1 ? view.width : view.x(i)

  for (let i = from; i < to;) {
    const k = i - shift
    const color: Value = gradient ? i : colors === undefined ? plain : colors[k]
    let end = i + 1
    while (!gradient && end < to && (colors === undefined || colors[end - shift] === color)) end++
    if (gradient ? !isNa(topValue[k]) && !isNa(bottomValue[k]) : visible(color)) {
      // Each run starts at the bar before it, where the run before ends.
      let start = Math.max(0, i - 1)
      const last = end - 1
      if (gradient) {
        const g = ctx.createLinearGradient(0, view.y(topValue[k]), 0, view.y(bottomValue[k]))
        const stop = (c: Value): string => visible(c) ? c : 'rgba(0, 0, 0, 0)'
        g.addColorStop(0, stop(topColor[k]))
        g.addColorStop(1, stop(bottomColor[k]))
        ctx.fillStyle = g
      } else {
        ctx.fillStyle = color
      }
      while (start <= last) {
        while (start <= last && !valid(start)) start++
        let stop = start
        while (stop < last && valid(stop + 1)) stop++
        if (start > last) break
        ctx.beginPath()
        for (let k = start; k <= stop; k++) ctx.lineTo(x(k), view.y(top.at(k - top.offset)))
        for (let k = stop; k >= start; k--) ctx.lineTo(x(k), view.y(bottom.at(k - bottom.offset)))
        ctx.fill()
        start = stop + 1
      }
    }
    i = end
  }
}

function drawCandles (view: View, p: PlotOutput): void {
  const { ctx } = view
  const { open, high, low, close, color: colors, wickcolor, bordercolor } = p.series as Record<string, number[]> & Record<'color' | 'wickcolor' | 'bordercolor', Value[] | undefined>
  const { from, to, offset } = barsOf(view, p)
  for (let i = from; i < to; i++) {
    if (isNa(open[i]) || isNa(high[i]) || isNa(low[i]) || isNa(close[i])) continue
    const color: Value = colors === undefined ? DEFAULT_COLOR : colors[i]
    if (p.kind === 'plotbar') {
      if (!visible(color)) continue
      const x = crisp(view.x(i + offset), 1)
      const half = Math.max(1, view.candle / 2)
      ctx.strokeStyle = color
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x, view.y(high[i]))
      ctx.lineTo(x, view.y(low[i]))
      ctx.moveTo(x - half, view.y(open[i]))
      ctx.lineTo(x, view.y(open[i]))
      ctx.moveTo(x, view.y(close[i]))
      ctx.lineTo(x + half, view.y(close[i]))
      ctx.stroke()
    } else {
      candle(view, i + offset, open[i], high[i], low[i], close[i], color, wickcolor?.[i] ?? color, bordercolor?.[i] ?? color)
    }
  }
}

function candle (view: View, index: number, open: number, high: number, low: number, close: number, color: Value, wick: Value, border: Value): void {
  const { ctx } = view
  const x = view.x(index)
  const top = Math.round(view.y(Math.max(open, close)))
  const bottom = Math.round(view.y(Math.min(open, close)))
  const w = Math.max(1, view.candle)
  const left = Math.round(x - w / 2)
  if (visible(wick)) {
    ctx.fillStyle = wick
    const y0 = view.y(high)
    const y1 = view.y(low)
    ctx.fillRect(Math.round(x - 0.5), y0, 1, Math.max(0, top - y0))
    ctx.fillRect(Math.round(x - 0.5), bottom, 1, Math.max(0, y1 - bottom))
  }
  if (visible(color)) {
    ctx.fillStyle = color
    ctx.fillRect(left, top, w, Math.max(1, bottom - top))
  }
  if (visible(border) && border !== color && w > 2) {
    ctx.strokeStyle = border
    ctx.lineWidth = 1
    ctx.setLineDash([])
    ctx.strokeRect(left + 0.5, top + 0.5, w - 1, Math.max(0, bottom - top - 1))
  }
}

const drawBarColor: DrawPlot = (view, p) => {
  const { from, to, offset } = barsOf(view, p)
  for (let i = from; i < to; i++) {
    const bar = view.bar(i + offset)
    const color: Value = p.series.color[i]
    if (bar !== undefined && visible(color)) candle(view, i + offset, bar.open, bar.high, bar.low, bar.close, color, color, color)
  }
}

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

function drawMarks (view: View, p: PlotOutput): void {
  const { ctx } = view
  const isChar = p.kind === 'plotchar'
  const { location = 'location.abovebar', text, size, style = 'shape.xcross', char = '★' } = p.opts
  const { from, to, offset } = barsOf(view, p)
  const values = p.series.series
  const shape = (style as string).slice('shape.'.length)
  const r = sizeOf(SHAPE_SIZES, size, 'auto')
  const lines = textOf(text).split('\n').filter(l => l !== '')
  const inLabel = !isChar && shape.startsWith('label')
  for (let i = from; i < to; i++) {
    const v: Value = values[i]
    const absolute = location === 'location.absolute'
    if (absolute ? isNa(v) || v === false : !isSet(v)) continue
    const color: Value = p.series.color === undefined ? DEFAULT_COLOR : p.series.color[i]
    const x = view.x(i + offset)
    // Marks above a bar grow upwards, those below it grow downwards.
    const up = location === 'location.abovebar' || location === 'location.bottom'
    let y: number
    switch (location) {
      case 'location.abovebar': y = view.y(view.high(i + offset)) - r / 2 - 4; break
      case 'location.belowbar': y = view.y(view.low(i + offset)) + r / 2 + 4; break
      case 'location.top': y = r / 2 + 4; break
      case 'location.bottom': y = view.height - r / 2 - 4; break
      default: y = view.y(v === true ? 1 : v as number)
    }
    if (isNa(y)) continue
    const textColor: Value = p.series.textcolor?.[i] ?? (inLabel ? '#FFFFFFFF' : color)
    if (inLabel) {
      if (visible(color)) bubble(view, x, up ? y + r / 2 : y - r / 2, shape === 'labeldown' ? 'down' : 'up', lines, color, textColor, Math.max(9, r * 0.9), fontOf(Math.max(9, r * 0.9)), 'center')
      continue
    }
    if (visible(color)) {
      if (isChar) {
        ctx.font = fontOf(r + 4)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = color
        ctx.fillText([...textOf(char)][0] ?? '', x, y)
      } else {
        drawShape(ctx, shape, x, y, r, color)
      }
    }
    if (lines.length > 0 && visible(textColor)) {
      const line = 12
      const y0 = up ? y - r / 2 - 3 - line * (lines.length - 0.5) : y + r / 2 + 3 + line / 2
      writeLines(ctx, lines, x, y0, line, fontOf(10), textColor, 'center')
    }
  }
}

function drawArrows (view: View, p: PlotOutput): void {
  const { ctx } = view
  const { minheight = 5, maxheight = 100 } = p.opts
  const { from, to, offset } = barsOf(view, p)
  const values: number[] = p.series.series
  let max = 0
  for (let i = from; i < to; i++) if (!isNa(values[i])) max = Math.max(max, Math.abs(values[i]))
  for (let i = from; i < to; i++) {
    const v = values[i]
    if (isNa(v) || v === 0) continue
    const up = v > 0
    const color: Value = up ? p.series.colorup?.[i] ?? '#00E676FF' : p.series.colordown?.[i] ?? '#FF5252FF'
    if (!visible(color)) continue
    const length = minheight + (maxheight - minheight) * Math.abs(v) / max
    const x = view.x(i + offset)
    const w = Math.max(3, Math.min(12, view.candle))
    const sign = up ? 1 : -1
    const tip = up ? view.y(view.low(i + offset)) + 4 : view.y(view.high(i + offset)) - 4
    const head = Math.min(w, length)
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(x, tip)
    ctx.lineTo(x + w / 2, tip + sign * head)
    ctx.lineTo(x + w / 5, tip + sign * head)
    ctx.lineTo(x + w / 5, tip + sign * length)
    ctx.lineTo(x - w / 5, tip + sign * length)
    ctx.lineTo(x - w / 5, tip + sign * head)
    ctx.lineTo(x - w / 2, tip + sign * head)
    ctx.fill()
  }
}

/** A shape centered on (x, y) and `size` pixels high. */
function drawShape (ctx: CanvasRenderingContext2D, shape: string, x: number, y: number, size: number, color: string): void {
  const h = size / 2
  const path = (points: Array<[number, number]>): void => {
    ctx.beginPath()
    for (const [px, py] of points) ctx.lineTo(x + px * h, y + py * h)
    ctx.closePath()
    ctx.fill()
  }
  const strokes = (lines: Array<[number, number, number, number]>): void => {
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(1.5, size / 6)
    ctx.setLineDash([])
    ctx.beginPath()
    for (const [x0, y0, x1, y1] of lines) {
      ctx.moveTo(x + x0 * h, y + y0 * h)
      ctx.lineTo(x + x1 * h, y + y1 * h)
    }
    ctx.stroke()
  }
  ctx.fillStyle = color
  switch (shape) {
    case 'circle':
      ctx.beginPath()
      ctx.arc(x, y, h, 0, Math.PI * 2)
      ctx.fill()
      break
    case 'cross': strokes([[-1, 0, 1, 0], [0, -1, 0, 1]]); break
    case 'triangleup': path([[0, -1], [1, 1], [-1, 1]]); break
    case 'triangledown': path([[0, 1], [1, -1], [-1, -1]]); break
    case 'arrowup': path([[0, -1], [1, 0], [0.35, 0], [0.35, 1], [-0.35, 1], [-0.35, 0], [-1, 0]]); break
    case 'arrowdown': path([[0, 1], [1, 0], [0.35, 0], [0.35, -1], [-0.35, -1], [-0.35, 0], [-1, 0]]); break
    case 'square': path([[-1, -1], [1, -1], [1, 1], [-1, 1]]); break
    case 'diamond': path([[0, -1], [1, 0], [0, 1], [-1, 0]]); break
    case 'flag': path([[-0.7, -1], [0.9, -0.5], [-0.45, 0], [-0.45, 1], [-0.7, 1]]); break
    default: strokes([[-0.8, -0.8, 0.8, 0.8], [0.8, -0.8, -0.8, 0.8]])
  }
}

function writeLines (ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, lineHeight: number, font: string, color: string, align: CanvasTextAlign, outline?: string): void {
  ctx.font = font
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  if (outline !== undefined) {
    ctx.strokeStyle = outline
    ctx.lineWidth = 3
    ctx.setLineDash([])
    lines.forEach((line, i) => { ctx.strokeText(line, x, y + i * lineHeight) })
  }
  ctx.fillStyle = color
  lines.forEach((line, i) => { ctx.fillText(line, x, y + i * lineHeight) })
}

// ---------------------------------------------------------------------------
// Drawings
// ---------------------------------------------------------------------------

const alignOf = (v: Value): 'left' | 'center' | 'right' => v === 'text.align_left' ? 'left' : v === 'text.align_right' ? 'right' : 'center'

type Pointer = 'up' | 'down' | 'left' | 'right' | 'none' | 'upper_left' | 'upper_right' | 'lower_left' | 'lower_right'

/** A text bubble whose pointer touches (x, y). `up` means the pointer points up, so the bubble is below. Gives the place it takes up. */
function bubble (view: View, x: number, y: number, pointer: Pointer, lines: string[], color: string, textColor: Value, size: number, font: string, align: 'left' | 'center' | 'right'): Omit<Hint, 'text'> | null {
  const { ctx } = view
  const line = size * 1.3
  ctx.font = font
  const textWidth = Math.max(0, ...lines.map(l => ctx.measureText(l).width))
  const w = Math.max(size, textWidth + size)
  const h = Math.max(size * 0.8, lines.length * line + size * 0.5)
  const tip = Math.min(6, size / 2)
  let left = x - w / 2
  let top = y - h / 2
  if (pointer === 'down') top = y - h - tip
  if (pointer === 'up') top = y + tip
  if (pointer === 'left') left = x + tip
  if (pointer === 'right') left = x - w - tip
  if (pointer.startsWith('lower')) top = y - h - tip
  if (pointer.startsWith('upper')) top = y + tip
  if (pointer.endsWith('_left')) left = x
  if (pointer.endsWith('_right')) left = x - w
  if (left > view.width || left + w < 0 || top > view.height || top + h < 0) return null
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(left, top, w, h, 3)
  ctx.fill()
  if (pointer !== 'none') {
    ctx.beginPath()
    ctx.moveTo(x, y)
    if (pointer === 'left' || pointer === 'right') {
      const edge = pointer === 'left' ? left : left + w
      ctx.lineTo(edge, y - tip)
      ctx.lineTo(edge, y + tip)
    } else {
      const edge = top > y ? top : top + h
      const dx = pointer.endsWith('_left') ? [0, 2 * tip] : pointer.endsWith('_right') ? [-2 * tip, 0] : [-tip, tip]
      ctx.lineTo(x + dx[0], edge)
      ctx.lineTo(x + dx[1], edge)
    }
    ctx.fill()
  }
  if (visible(textColor)) {
    const tx = align === 'left' ? left + size / 2 : align === 'right' ? left + w - size / 2 : left + w / 2
    writeLines(ctx, lines, tx, top + h / 2 - (lines.length - 1) * line / 2, line, font, textColor, align)
  }
  return { x: left, y: top, width: w, height: h }
}

const position = (view: View, x: Value, xloc: Value): number => view.x(xloc === 'xloc.bar_time' ? view.indexAt(x) : x)

function drawLabel (view: View, p: Record<string, Value>): void {
  if (isNa(p.x)) return
  const { ctx } = view
  const index: number = p.xloc === 'xloc.bar_time' ? Math.round(view.indexAt(p.x)) : p.x
  const x = position(view, p.x, p.xloc)
  const above = p.yloc === 'yloc.abovebar'
  const y = above ? view.y(view.high(index)) - 4 : p.yloc === 'yloc.belowbar' ? view.y(view.low(index)) + 4 : view.y(p.y)
  if (isNa(y)) return
  const style = (isNa(p.style) ? 'label.style_label_down' : p.style as string).slice('label.style_'.length)
  const size = sizeOf(TEXT_SIZES, p.size, 'normal')
  const font = fontOf(size, p.text_font_family, p.text_formatting)
  const align = alignOf(p.textalign)
  const hint = (area: Omit<Hint, 'text'> | null): void => {
    const tip = textOf(p.tooltip)
    if (tip !== '' && area !== null) view.hints.push({ ...area, text: tip })
  }
  const text = textOf(p.text)
  const lines = text === '' ? [] : text.split('\n')
  if (style.startsWith('label_')) {
    const side = style.slice('label_'.length)
    if (visible(p.color)) {
      hint(bubble(view, x, y, side === 'center' ? 'none' : side as Pointer, lines, p.color, p.textcolor, size, font, align))
      return
    }
  }
  const line = size * 1.3
  if (style === 'text_outline' && visible(p.color)) {
    ctx.font = font
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.strokeStyle = p.color
    ctx.lineWidth = 3
    ctx.setLineDash([])
    lines.forEach((l, i) => { ctx.strokeText(l, x, y + (i - (lines.length - 1) / 2) * line) })
  }
  const shape = style !== 'none' && style !== 'text_outline' && !style.startsWith('label_')
  const r = sizeOf(SHAPE_SIZES, p.size, 'normal')
  if (shape && visible(p.color)) drawShape(ctx, style, x, y, r, p.color)
  if (lines.length > 0 && visible(p.textcolor)) {
    const below = p.yloc === 'yloc.belowbar'
    const block = (lines.length - 1) * line
    // Text of a mark goes beside it, on the side away from the bar.
    let y0 = y - block / 2
    if (shape || style === 'label_down') y0 = y - r / 2 - line / 2 - block
    if ((shape && below) || style === 'label_up') y0 = y + r / 2 + line / 2
    writeLines(ctx, lines, x, y0, line, font, p.textcolor, 'center')
  }
  ctx.font = font
  const width = Math.max(r, ...lines.map(l => ctx.measureText(l).width))
  hint({ x: x - width / 2, y: y - r / 2 - (shape ? 0 : lines.length * line / 2), width, height: r + (shape ? 0 : lines.length * line) })
}

/** Ends of a line on screen, after `extend`. */
function ends (view: View, p: Record<string, Value>): [number, number, number, number] | null {
  if (isNa(p.x1) || isNa(p.y1) || isNa(p.x2) || isNa(p.y2)) return null
  let x1 = position(view, p.x1, p.xloc)
  let y1 = view.y(p.y1)
  let x2 = position(view, p.x2, p.xloc)
  let y2 = view.y(p.y2)
  const left = p.extend === 'extend.left' || p.extend === 'extend.both'
  const right = p.extend === 'extend.right' || p.extend === 'extend.both'
  if (x1 === x2) {
    if (left && right) { y1 = 0; y2 = view.height }
    return [x1, y1, x2, y2]
  }
  const slope = (y2 - y1) / (x2 - x1)
  const at = (x: number): number => y1 + slope * (x - x1)
  // `left` and `right` are sides of the chart, whichever end is drawn first.
  const forward = x1 < x2
  const lo = Math.min(x1, x2)
  const hi = Math.max(x1, x2)
  const from = left ? Math.min(lo, 0) : lo
  const to = right ? Math.max(hi, view.width) : hi
  const a = at(from)
  const b = at(to)
  ;[x1, y1, x2, y2] = forward ? [from, a, to, b] : [to, b, from, a]
  return [x1, y1, x2, y2]
}

function drawLine (view: View, p: Record<string, Value>): void {
  const e = ends(view, p)
  if (e === null || !visible(p.color)) return
  const [x1, y1, x2, y2] = e
  if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > view.width) return
  const { ctx } = view
  const width: number = isNa(p.width) ? 1 : p.width
  stroke(ctx, p.color, width, String(p.style))
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  ctx.setLineDash([])
  const head = (x: number, y: number, fromX: number, fromY: number): void => {
    const angle = Math.atan2(y - fromY, x - fromX)
    const size = 6 + width * 2
    ctx.fillStyle = p.color as string
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45))
    ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45))
    ctx.fill()
  }
  if (p.style === 'line.style_arrow_left' || p.style === 'line.style_arrow_both') head(x1, y1, x2, y2)
  if (p.style === 'line.style_arrow_right' || p.style === 'line.style_arrow_both') head(x2, y2, x1, y1)
}

function drawLineFill (view: View, p: Record<string, Value>): void {
  const one = p.line1 as Drawing
  const two = p.line2 as Drawing
  if (one.deleted || two.deleted || !visible(p.color)) return
  const a = ends(view, one.p)
  const b = ends(view, two.p)
  if (a === null || b === null) return
  const { ctx } = view
  ctx.fillStyle = p.color
  ctx.beginPath()
  ctx.moveTo(a[0], a[1])
  ctx.lineTo(a[2], a[3])
  ctx.lineTo(b[2], b[3])
  ctx.lineTo(b[0], b[1])
  ctx.fill()
}

function drawPolyline (view: View, p: Record<string, Value>): void {
  const { ctx } = view
  const points = (p.points as Array<[Value, Value]>).filter(([x, y]) => !isNa(x) && !isNa(y)).map(([x, y]): [number, number] => [position(view, x, p.xloc), view.y(y)])
  if (points.length < 2) return
  const n = points.length
  const at = (i: number): [number, number] => p.closed === true ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]
  ctx.beginPath()
  ctx.moveTo(...points[0])
  for (let i = 0; i < (p.closed === true ? n : n - 1); i++) {
    const to = at(i + 1)
    if (p.curved === true) {
      const from = at(i)
      const before = at(i - 1)
      const after = at(i + 2)
      ctx.bezierCurveTo(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6, to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6, to[0], to[1])
    } else {
      ctx.lineTo(...to)
    }
  }
  if (visible(p.fill_color)) {
    ctx.fillStyle = p.fill_color
    ctx.fill()
  }
  if (visible(p.line_color)) {
    stroke(ctx, p.line_color, p.line_width as number, String(p.line_style))
    ctx.stroke()
    ctx.setLineDash([])
  }
}

function drawBox (view: View, p: Record<string, Value>): void {
  if (isNa(p.left) || isNa(p.right) || isNa(p.top) || isNa(p.bottom)) return
  const { ctx } = view
  let x0 = position(view, p.left, p.xloc)
  let x1 = position(view, p.right, p.xloc)
  if (x0 > x1) [x0, x1] = [x1, x0]
  if (p.extend === 'extend.left' || p.extend === 'extend.both') x0 = Math.min(x0, 0)
  if (p.extend === 'extend.right' || p.extend === 'extend.both') x1 = Math.max(x1, view.width)
  const y0 = Math.min(view.y(p.top), view.y(p.bottom))
  const y1 = Math.max(view.y(p.top), view.y(p.bottom))
  if (x1 < 0 || x0 > view.width || y1 < 0 || y0 > view.height) return
  if (visible(p.bgcolor)) {
    ctx.fillStyle = p.bgcolor
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
  }
  if (visible(p.border_color) && p.border_width > 0) {
    stroke(ctx, p.border_color, p.border_width as number, String(p.border_style))
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)
    ctx.setLineDash([])
  }
  const text = textOf(p.text)
  if (text !== '' && visible(p.text_color)) {
    const auto = isNa(p.text_size) || p.text_size === 'auto'
    let lines = text.split('\n')
    let size = sizeOf(TEXT_SIZES, p.text_size, 'normal')
    ctx.font = fontOf(size, p.text_font_family, p.text_formatting)
    const room = Math.max(1, x1 - x0 - 8)
    if (p.text_wrap === 'text.wrap_auto') lines = wrap(ctx, lines, room)
    if (auto) {
      // Automatic text is as large as fits the box.
      const widest = Math.max(1, ...lines.map(l => ctx.measureText(l).width))
      size = Math.min(26, size * room / widest, Math.max(1, y1 - y0 - 4) / (lines.length * 1.3))
      if (size < 4) return
    }
    const line = size * 1.3
    const align = alignOf(p.text_halign)
    const block = (lines.length - 1) * line
    const x = align === 'left' ? x0 + 4 : align === 'right' ? x1 - 4 : (x0 + x1) / 2
    const y = p.text_valign === 'text.align_top' ? y0 + 2 + line / 2 : p.text_valign === 'text.align_bottom' ? y1 - 2 - line / 2 - block : (y0 + y1 - block) / 2
    writeLines(ctx, lines, x, y, line, fontOf(size, p.text_font_family, p.text_formatting), p.text_color, align)
  }
}

function wrap (ctx: CanvasRenderingContext2D, lines: string[], width: number): string[] {
  return lines.flatMap(text => {
    const out: string[] = []
    let line = ''
    for (const word of text.split(' ')) {
      const longer = line === '' ? word : `${line} ${word}`
      if (line !== '' && ctx.measureText(longer).width > width) {
        out.push(line)
        line = word
      } else {
        line = longer
      }
    }
    return [...out, line]
  })
}

function drawTable (view: View, p: Record<string, Value>, table: Drawing): void {
  const { ctx } = view
  const columns: number = p.columns
  const rows: number = p.rows
  const sum = (list: number[], from: number, to: number): number => list.slice(from, to).reduce((a, b) => a + b, 0)
  const widths = new Array<number>(columns).fill(0)
  const heights = new Array<number>(rows).fill(0)
  const merged = p.merged as Array<[number, number, number, number]>
  const spanOf = (c: number, r: number): [number, number, number, number] | undefined => merged.find(m => c >= m[0] && c <= m[2] && r >= m[1] && r <= m[3])
  const textIn = (cell: Cell): { size: number, font: string, lines: string[] } => {
    const size = sizeOf(TEXT_SIZES, cell.text_size, 'normal')
    return { size, font: fontOf(size, cell.text_font_family, cell.text_formatting), lines: textOf(cell.text).split('\n') }
  }
  const grow = (list: number[], from: number, to: number, size: number): void => {
    const missing = size - sum(list, from, to)
    for (let i = from; i < to && missing > 0; i++) list[i] += missing / (to - from)
  }
  const spans: Array<{ span: [number, number, number, number], w: number, h: number }> = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const cell = cellAt(table, c, r)
      const span = spanOf(c, r)
      if (cell === undefined || (span !== undefined && (span[0] !== c || span[1] !== r))) continue
      const { size, font, lines } = textIn(cell)
      ctx.font = font
      const w = cell.width > 0 ? cell.width / 100 * view.width : Math.max(...lines.map(l => ctx.measureText(l).width)) + 10
      const h = cell.height > 0 ? cell.height / 100 * view.height : lines.length * size * 1.3 + 4
      if (span !== undefined) {
        spans.push({ span, w, h })
      } else {
        widths[c] = Math.max(widths[c], w)
        heights[r] = Math.max(heights[r], h)
      }
    }
  }
  // Merged cells take the room of the others and share out what they need on top.
  for (const { span: [c0, r0, c1, r1], w, h } of spans) {
    grow(widths, c0, c1 + 1, w)
    grow(heights, r0, r1 + 1, h)
  }
  const frame: number = isNa(p.frame_width) ? 0 : p.frame_width
  const width = sum(widths, 0, columns)
  const height = sum(heights, 0, rows)
  if (width === 0 || height === 0) return
  const [vertical, horizontal] = (p.position as string).split('_')
  const margin = 4 + frame
  const x0 = Math.round(horizontal === 'left' ? margin : horizontal === 'right' ? view.width - width - margin : (view.width - width) / 2)
  const y0 = Math.round(vertical === 'top' ? margin : vertical === 'bottom' ? view.height - height - margin : (view.height - height) / 2)
  if (visible(p.bgcolor)) {
    ctx.fillStyle = p.bgcolor
    ctx.fillRect(x0, y0, width, height)
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const span = spanOf(c, r)
      if (span !== undefined && (span[0] !== c || span[1] !== r)) continue
      const cell = cellAt(table, c, r)
      const x = x0 + sum(widths, 0, c)
      const y = y0 + sum(heights, 0, r)
      const w = sum(widths, c, (span?.[2] ?? c) + 1)
      const h = sum(heights, r, (span?.[3] ?? r) + 1)
      if (cell !== undefined && visible(cell.bgcolor)) {
        ctx.fillStyle = cell.bgcolor
        ctx.fillRect(x, y, w, h)
      }
      if (p.border_width > 0 && visible(p.border_color)) {
        stroke(ctx, p.border_color, p.border_width as number, '')
        ctx.strokeRect(x, y, w, h)
      }
      if (cell !== undefined && visible(cell.text_color)) {
        const { size, font, lines } = textIn(cell)
        const line = size * 1.3
        const align = alignOf(cell.text_halign)
        const block = (lines.length - 1) * line
        const ty = cell.text_valign === 'text.align_top' ? y + 2 + line / 2 : cell.text_valign === 'text.align_bottom' ? y + h - 2 - line / 2 - block : y + (h - block) / 2
        writeLines(ctx, lines, align === 'left' ? x + 5 : align === 'right' ? x + w - 5 : x + w / 2, ty, line, font, cell.text_color, align)
      }
      if (cell !== undefined && textOf(cell.tooltip) !== '') view.hints.push({ x, y, width: w, height: h, text: textOf(cell.tooltip) })
    }
  }
  if (frame > 0 && visible(p.frame_color)) {
    stroke(ctx, p.frame_color, frame, '')
    ctx.strokeRect(x0 - frame / 2, y0 - frame / 2, width + frame, height + frame)
  }
}

const DRAW = { box: drawBox, linefill: drawLineFill, polyline: drawPolyline, line: drawLine, label: drawLabel, table: drawTable }

const DRAW_PLOT: Record<PlotOutput['kind'], DrawPlot> = {
  bgcolor: drawBackground,
  fill: drawFill,
  barcolor: drawBarColor,
  hline: drawLevel,
  plotcandle: drawCandles,
  plotbar: drawCandles,
  plot: drawPlot,
  plotshape: drawMarks,
  plotchar: drawMarks,
  plotarrow: drawArrows
}

// ---------------------------------------------------------------------------
// Trades of a strategy
// ---------------------------------------------------------------------------

const BUY = '#2962FF'
const SELL = '#F23645'

/** A color like the background, going by the color of the text on it. */
function outlineFor (textColor: string): string {
  const color = fromCss(textColor, '#FFFFFFFF')
  return channel(color, 0) * 0.3 + channel(color, 1) * 0.59 + channel(color, 2) * 0.11 > 127 ? '#131722' : '#FFFFFF'
}

/** An arrow for each filled order, with its name and size, and a tick at its price. */
function drawTrades (view: View, fills: readonly StrategyFill[], outline: string): void {
  const { ctx } = view
  const lineHeight = 12
  // Names would only cover each other when the bars are this close.
  const named = view.space >= 6
  let bar = -1
  let above = 0
  let below = 0
  for (const { bar: i, side, qty, text, price } of fills) {
    if (i < view.from) continue
    if (i >= view.to) break
    if (i !== bar) { bar = i; above = below = 0 }
    const x = view.x(i)
    const color = side > 0 ? BUY : SELL
    const lines = named ? [...text.split('\n'), `${side > 0 ? '+' : '-'}${Number(qty.toPrecision(8))}`].filter(l => l !== '') : []
    const size = Math.max(6, Math.min(11, view.space))
    const height = size + 4 + lines.length * lineHeight
    if (side > 0) {
      const top = view.y(view.low(i)) + 5 + below
      drawShape(ctx, 'arrowup', x, top + size / 2, size, color)
      writeLines(ctx, lines, x, top + size + 3 + lineHeight / 2, lineHeight, fontOf(10), color, 'center', outline)
      below += height + 2
    } else {
      const bottom = view.y(view.high(i)) - 5 - above
      drawShape(ctx, 'arrowdown', x, bottom - size / 2, size, color)
      writeLines(ctx, lines, x, bottom - size - 3 - lineHeight * (lines.length - 0.5), lineHeight, fontOf(10), color, 'center', outline)
      above += height + 2
    }
    const half = view.candle / 2 + 3
    const y = crisp(view.y(price), 1)
    stroke(ctx, color, 1, '')
    ctx.beginPath()
    ctx.moveTo(x - half, y)
    ctx.lineTo(x + half, y)
    ctx.stroke()
  }
}
