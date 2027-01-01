/**
 * Pine Script v5 indicators.
 *
 * A script is parsed and compiled to closures (no `eval`), then run bar by bar
 * like on TradingView. Live ticks undo and recalculate the last bar only.
 */
import type { CandleData, Nullable, Period, SymbolInfo } from '@/types'
import type { Indicator, IndicatorFigure, IndicatorTemplate } from '@/engine/component/Indicator'
import { compile, type InputInfo, type Program } from './compiler'
import { drawPine } from './render'
import { Bars, Runtime, type Market, type PlotOutput } from './runtime'
import { Security, type RequestBars } from './security'
import { barEnd, inferTimeframe, timeframeOf } from './time'
import { PineError, isNa, type Drawing, type Value } from './values'

export type { InputInfo as PineInput, InputType as PineInputType } from './compiler'
export type { RequestBars } from './security'
export { PineError } from './values'
export { SOURCES } from './builtins/core'

/** What a script needs to know about the chart it runs on. */
export interface PineChart {
  symbol?: Nullable<SymbolInfo>
  period?: Nullable<Period>
  requestBars?: RequestBars
}

export interface PineIndicator extends IndicatorTemplate {
  /** The script. */
  _source: string
  language: 'pine'
  /** Belongs on the price pane. */
  overlay: boolean
  /** The script's `input.*()` calls; `calcParams` holds their values in the same order. */
  inputs: InputInfo[]
}

/** Everything a run of a script puts on the chart. */
export interface PineOutput {
  plots: PlotOutput[]
  drawings: () => Drawing[]
  overlay: boolean
  error: PineError | null
}

type Row = Record<string, number | string>

/** What belongs to a list of rows the engine holds as `indicator.result`. */
const outputs = new WeakMap<object, PineOutput>()

const VERSION = /^[ \t]*\/\/[ \t]*@version[ \t]*=[ \t]*(\d+)/m

/** Is this Pine Script, rather than a script in the JavaScript dialect? */
export function isPineScript (source: string): boolean {
  return VERSION.test(source) || /^(indicator|strategy|library)[ \t]*\(/m.test(source)
}

export function compilePine (source: string, name?: string): PineIndicator {
  const version = VERSION.exec(source)?.[1]
  if (version !== undefined && version !== '5') {
    throw new PineError(`This is a Pine Script v${version} script; only v5 is supported`, source.slice(0, VERSION.exec(source)!.index).split('\n').length)
  }
  const program = compile(source)
  const sample = tryOut(program)
  const { info } = sample
  const title = name ?? info.title ?? 'Pine Script'
  const overlay = info.overlay === true
  const big = info.format === 'format.volume'

  return {
    name: title,
    shortName: info.shorttitle ?? info.title ?? title,
    series: overlay ? 'price' : 'normal',
    // Without a precision, an overlay follows the precision of the price.
    ...(info.precision !== undefined ? { precision: info.precision } : overlay ? {} : { precision: big ? 0 : info.format === 'format.percent' ? 2 : 4 }),
    shouldFormatBigNumber: big,
    figures: figuresOf(sample.plots),
    calcParams: sample.inputInfo.map(i => i.defval),
    calc (dataList: CandleData[], indicator: Indicator, chart?: PineChart) {
      let session = sessions.get(indicator)
      if (session?.program !== program) {
        session = new Session(program, overlay)
        sessions.set(indicator, session)
      }
      return session.calc(dataList, indicator, chart ?? {})
    },
    draw: params => {
      const output = outputs.get(params.indicator.result)
      if (output !== undefined) drawPine(params, output)
      return true
    },
    _source: source,
    language: 'pine',
    overlay,
    inputs: sample.inputInfo
  }
}

/** Run a few made-up bars to learn the script's inputs and plots. Errors wait until it runs on real bars. */
function tryOut (program: Program): Runtime {
  const bars = new Bars()
  const day = 86_400_000
  for (let i = 0; i < 3; i++) bars.set(i, (19_000 + i) * day, 100 + i, 102 + i, 99 + i, 101 + i, 1000)
  const market: Market = { symbol: { ticker: 'SAMPLE' }, timeframe: { unit: 'D', n: 1 }, timezone: 'Etc/UTC' }
  const security = new Security(program, market, () => new Promise(() => { /* never answers */ }), () => 0)
  security.reset(bars, [])
  const rt = new Runtime(program, bars, market, [], security, () => false)
  rt.quiet = true
  try {
    rt.advance()
  } catch {
    // Reported on the chart if it happens there as well.
  }
  // An input that was not reached keeps its place.
  for (let i = 0; i < rt.inputInfo.length; i++) rt.inputInfo[i] ??= { type: 'string', title: '', defval: '' }
  return rt
}

// ---------------------------------------------------------------------------
// One script on one chart
// ---------------------------------------------------------------------------

const sessions = new WeakMap<Indicator, Session>()

/** Rounds of loading bars before giving up; each round can ask for more symbols. */
const MAX_ROUNDS = 10

class Session {
  private rt: Runtime | null = null
  private security: Security | null = null
  private bars = new Bars()
  private rows: Row[] = []
  /** What the last run was for. */
  private list: CandleData[] | null = null
  private key = ''
  private marketKey = ''
  private version = 0
  private requestBars: RequestBars | undefined
  /** Number of bars the last run failed on, or -1 when it did not fail. */
  private failedAt = -1

  constructor (readonly program: Program, private readonly overlay: boolean) {}

  calc (dataList: CandleData[], indicator: Indicator, chart: PineChart, round = 0): Row[] | Promise<Row[]> {
    if (dataList.length === 0) return []
    const inputs = indicator.calcParams
    const timezone = chart.symbol?.timezone
    const market: Market = {
      symbol: chart.symbol ?? null,
      timeframe: isNa(chart.period) ? inferTimeframe(dataList.slice(-500).map(d => d.timestamp)) : timeframeOf(chart.period!),
      timezone: typeof timezone === 'string' && timezone !== '' ? timezone : 'Etc/UTC'
    }
    const marketKey = JSON.stringify([market.symbol?.ticker, market.symbol?.exchange, market.symbol?.pricePrecision, market.timeframe, market.timezone])
    const key = JSON.stringify([marketKey, inputs])
    const same = dataList === this.list && key === this.key && this.version === this.security?.version

    // A script that failed fails again until something other than the last price changes.
    if (same && this.failedAt === dataList.length) return this.rows

    const step = same && this.rt !== null && this.continues(dataList)
    if (!step) {
      if (this.security === null || marketKey !== this.marketKey || chart.requestBars !== this.requestBars) {
        this.security = new Security(this.program, market, chart.requestBars ?? null, Date.now)
      }
      this.bars = new Bars()
      this.rows = []
      this.security.reset(this.bars, inputs)
      const { bars, security } = this
      this.rt = new Runtime(this.program, bars, market, inputs, security, () => Date.now() < barEnd(bars.time[bars.n - 1], market.timeframe, market.timezone))
    }
    const rt = this.rt!
    const security = this.security!
    const from = Math.max(0, rt.done - 1)
    this.list = dataList
    this.key = key
    this.marketKey = marketKey
    this.requestBars = chart.requestBars
    this.version = security.version
    this.failedAt = -1
    for (let i = from; i < dataList.length; i++) {
      const d = dataList[i]
      this.bars.set(i, d.timestamp, d.open, d.high, d.low, d.close, d.volume ?? 0)
    }

    let error: PineError | null = null
    try {
      security.refresh()
      rt.advance()
    } catch (e) {
      error = e as PineError
    }

    if (security.waiting.size > 0 && round < MAX_ROUNDS) {
      const waiting = [...security.waiting]
      this.rt = null
      return Promise.all(waiting).then(() => this.calc(dataList, indicator, chart, round + 1))
    }

    if (error !== null) {
      this.rt = null
      this.failedAt = dataList.length
      this.rows = dataList.map(() => ({}))
      outputs.set(this.rows, { plots: [], drawings: () => [], overlay: this.overlay, error })
      console.error(`[Pine] ${indicator.name}, line ${error.line}: ${error.message}`)
      return this.rows
    }

    this.fill(rt, from)
    const figures = figuresOf(rt.plots)
    const signature = (list: IndicatorFigure[]): string => JSON.stringify(list.map(f => [f.key, f.title, f.type]))
    if (signature(figures) !== signature(indicator.figures)) indicator.figures = figures
    if (!step) {
      // Keep the levels of an oscillator in view.
      const levels = this.overlay ? [] : rt.plots.filter(p => p !== undefined && p.kind === 'hline' && shows(p, 1) && !isNa(p.opts.price)).map(p => p.opts.price as number)
      if (levels.length > 0) {
        indicator.minValue = Math.min(...levels)
        indicator.maxValue = Math.max(...levels)
      }
      outputs.set(this.rows, { plots: rt.plots, drawings: () => rt.drawings, overlay: this.overlay, error: null })
    }
    return this.rows
  }

  /** Are these the bars of the last run, apart from the last one and any new ones? */
  private continues (dataList: CandleData[]): boolean {
    const { done } = this.rt!
    const { time } = this.bars
    return done > 0 && dataList.length >= done && dataList[0].timestamp === time[0] && (done < 2 || dataList[done - 2].timestamp === time[done - 2])
  }

  /** Copy plotted values into the rows the legend and the axis read. */
  private fill (rt: Runtime, from: number): void {
    const columns: Array<{ key: string, color: string, values: Value[], colors: Value[] | undefined, offset: number }> = []
    rt.plots.forEach((p, i) => {
      for (const { key, name } of valuesOf(p, i)) {
        columns.push({ key, color: `c${i}`, values: p.series[name], colors: p.series.color, offset: offsetOf(p) })
      }
    })
    const first = Math.max(0, from + Math.min(0, ...columns.map(c => c.offset)))
    for (let i = first; i < rt.n; i++) {
      const row: Row = {}
      for (const { key, color, values, colors, offset } of columns) {
        const v: Value = values[i - offset]
        if (typeof v === 'number' && Number.isFinite(v)) row[key] = v
        // A plot moved to the left has no colors of its own for the newest bars.
        const c: Value = colors?.[Math.max(0, Math.min(rt.n - 1, i - offset))]
        // Transparency is for the plot; text in the legend has to be readable.
        if (typeof c === 'string') row[color] = c.slice(0, 7)
      }
      this.rows[i] = row
    }
  }
}

// ---------------------------------------------------------------------------
// Figures: what the engine's legend and axis know of a script's plots
// ---------------------------------------------------------------------------

/** Is the plot shown in this part (a `display.*` flag) of the chart? */
export function shows (p: PlotOutput, part: number): boolean {
  const { display } = p.opts
  return display === undefined || isNa(display) || (Number(display) & part) !== 0
}

export function offsetOf (p: PlotOutput): number {
  return isNa(p.opts.offset) ? 0 : Math.trunc(p.opts.offset as number)
}

/** Series of a plot that are values on the axis. */
function valuesOf (p: PlotOutput, i: number): Array<{ key: string, name: string }> {
  if (!shows(p, 1)) return []
  switch (p.kind) {
    case 'plot': return [{ key: `p${i}`, name: 'series' }]
    case 'plotcandle': case 'plotbar': return ['open', 'high', 'low', 'close'].map(name => ({ key: `p${i}${name}`, name }))
    case 'plotshape': case 'plotchar': return p.opts.location === 'location.absolute' ? [{ key: `p${i}`, name: 'series' }] : []
  }
  return []
}

function figuresOf (plots: PlotOutput[]): IndicatorFigure[] {
  const figures: IndicatorFigure[] = []
  plots.forEach((p, i) => {
    for (const { key } of valuesOf(p, i)) {
      // A figure without a type only takes part in the range of the axis.
      if (p.kind !== 'plot' || !shows(p, 8)) { figures.push({ key }); continue }
      const title: Value = p.opts.title
      figures.push({
        key,
        title: typeof title === 'string' && title !== '' ? `${title}: ` : '',
        type: 'line',
        styles: ({ data }) => {
          const color = (data.current as Row | null | undefined)?.[`c${i}`]
          return { color: typeof color === 'string' ? color : DEFAULT_COLOR }
        }
      })
    }
  })
  return figures
}

/** Color of a plot that does not choose one. */
export const DEFAULT_COLOR = '#2962FF'
