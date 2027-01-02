/**
 * Pine Script indicators and strategies.
 *
 * A script is parsed and compiled to closures (no `eval`), then run bar by bar
 * like on TradingView. Live ticks undo and recalculate the last bar only.
 */
import type { CandleData, Nullable, Period, SymbolInfo } from '@/types'
import type { Indicator, IndicatorFigure, IndicatorTemplate } from '@/engine/component/Indicator'
import { pause } from '../pause'
import { marketHours } from './builtins/core'
import { propertyInputs } from './builtins/strategy'
import { historyOf, type RequestBars } from './history'
import { compile, type FindLibrary, type InputInfo, type Program, type ScriptInfo } from './compiler'
import { drawPine, isForced, type Hint, type Part, type Place } from './render'
import { reportOf, type StrategyReport } from './report'
import { Bars, Runtime, nameSymbol, type Market, type PineAlert, type PlotOutput } from './runtime'
import { Security, type RequestSymbol, type SecurityContext } from './security'
import { describeTile, type ScriptTile } from './tiles'
import { hoursOf } from './sessions'
import { formatTimeframe, inferTimeframe, parseTimeframe, timeframeOf, type Timeframe } from './time'
import { PineError, isNa, type Drawing, type PineObject, type Value } from './values'
import { versionOf } from './versions'

export type { InputInfo as PineInput, InputType as PineInputType } from './compiler'
export type { RequestBars } from './history'
export type { RequestSymbol } from './security'
export type { StrategyReport, TradeStats } from './report'
export type { StrategyTrade } from './broker'
export type { ScriptTable, ScriptTableCell, ScriptTile, ScriptTileChart, TileFormat } from './tiles'
export { PineError } from './values'

/** What a script needs to know about the chart it runs on. */
export interface PineChart {
  symbol?: Nullable<SymbolInfo>
  period?: Nullable<Period>
  requestBars?: RequestBars
  requestSymbol?: RequestSymbol
  /** Heikin-Ashi bars carry the real prices as `standard`. */
  barStyle?: 'candle' | 'heikin_ashi'
  /** Number of bars to calculate at least. Those that the chart does not have are requested. */
  scriptBars?: number
  /** Calculate this script again. With it, a script is shown before its older bars are there. */
  recalculate?: (indicator: Indicator) => void
  /** First and last bar in view. */
  visibleBars?: () => { from: number, to: number } | null
  /** Colors of the chart. */
  colors?: () => { background: string, text: string }
}

/** An alert of a script on a chart. */
export interface ScriptAlert extends PineAlert {
  /** Name of the indicator. */
  script: string
  ticker: string
  /** Timeframe of the chart, as Pine writes it: "5", "60", "1D". */
  timeframe: string
}

const listeners = new Set<(alert: ScriptAlert) => void>()

/** Be told about alerts of all scripts. Gives a function that ends it. */
export function onPineAlert (listener: (alert: ScriptAlert) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export interface PineIndicator extends IndicatorTemplate {
  /** The script. */
  _source: string
  language: 'pine'
  kind: Program['kind']
  /** Belongs on the price pane. */
  overlay: boolean
  /**
   * The script's `input.*()` calls, and after them the settings of a strategy or
   * the timeframe of an indicator. `calcParams` holds their values in the same order.
   */
  inputs: InputInfo[]
  /** The inputs as they are with other values: one can turn off another. */
  describe: (values: readonly unknown[]) => InputInfo[]
}

/** Everything a run of a script puts on the chart. */
export interface PineOutput {
  plots: PlotOutput[]
  drawings: () => Drawing[]
  overlay: boolean
  error: PineError | null
  info: ScriptInfo
  /** The run of a strategy, for the marks of its orders and its report. */
  strategy: Runtime | null
  tiles: () => PineObject[]
  /** Plots and drawings go behind the candles, as they do on TradingView unless the script says otherwise. */
  behind: boolean
  /**
   * Bars at the start of the chart that were not calculated. The script counts from the one after them.
   * Below 0, it is the number of bars it calculated from before those of the chart.
   */
  skipped: number
  /** Where texts show when pointed at, as of the last time it was drawn. */
  hints: Partial<Record<Place | Part, Hint[]>>
}

type Row = Record<string, number | string>

/** What belongs to a list of rows the engine holds as `indicator.result`. */
const outputs = new WeakMap<object, PineOutput>()

/** Is this Pine Script, rather than a script in the JavaScript dialect? */
export function isPineScript (source: string): boolean {
  return versionOf(source) !== null || /^(indicator|strategy|library)[ \t]*\(/m.test(source)
}

export function compilePine (source: string, name?: string, libraries?: FindLibrary): PineIndicator {
  const program = compile(source, libraries)
  const sample = tryOut(program)
  const { info } = sample
  const title = name ?? info.title ?? 'Pine Script'
  const overlay = info.overlay === true
  const big = info.format === 'format.volume'
  const precision = info.precision ?? (overlay ? undefined : big ? 0 : info.format === 'format.percent' ? 2 : undefined)
  const inputs = [...sample.inputInfo, ...moreInputs(program, info)]

  return {
    name: title,
    shortName: info.shorttitle ?? info.title ?? title,
    // Without a precision, it is that of the price.
    series: overlay || precision === undefined ? 'price' : 'normal',
    ...(precision !== undefined && { precision }),
    shouldFormatBigNumber: big,
    figures: figuresOf(sample.plots, overlay),
    calcParams: inputs.map(i => i.defval),
    calc (dataList: CandleData[], indicator: Indicator, chart?: PineChart) {
      let session = sessions.get(indicator)
      if (session?.program !== program) {
        session = new Session(program, overlay, Number(info.args.calc_bars_count) || 0)
        sessions.set(indicator, session)
      }
      return session.calc(dataList, indicator, chart ?? {})
    },
    draw: params => {
      const output = outputs.get(params.indicator.result)
      if (output !== undefined) drawPine(params, output, 'own', output.behind && params.yAxis.isInCandle() ? 'front' : 'all')
      return true
    },
    drawBehindCandles: !overlay ? null : params => {
      const output = outputs.get(params.indicator.result)
      if (output?.behind === true) drawPine(params, output, 'own', 'behind')
      return true
    },
    drawOnCandles: overlay ? null : params => {
      const output = outputs.get(params.indicator.result)
      if (output !== undefined) drawPine(params, output, 'candles')
      return true
    },
    _source: source,
    language: 'pine',
    kind: program.kind,
    overlay,
    inputs,
    describe: values => {
      const described = tryOut(program, values).inputInfo
      return inputs.map((input, i) => ({ ...(described[i] ?? input), defval: input.defval }))
    }
  }
}

/** Settings that are not inputs of the script itself. */
function moreInputs (program: Program, info: ScriptInfo): InputInfo[] {
  if (program.kind === 'strategy') return propertyInputs(info.args, program.version)
  if (!('timeframe' in info.args)) return []
  return [
    { type: 'timeframe', title: 'Timeframe', defval: info.args.timeframe, group: 'Calculation' },
    { type: 'bool', title: 'Wait for timeframe closes', defval: info.args.timeframe_gaps !== false, group: 'Calculation' }
  ]
}

/** What the script of an indicator on a chart has put there, or null when it is not Pine Script or has not run yet. */
function outputOf (indicator: { result: unknown }): PineOutput | null {
  return outputs.get(indicator.result as object) ?? null
}

/** Results of a strategy on a chart. */
export function strategyReport (indicator: { result: unknown }): StrategyReport | null {
  const rt = outputOf(indicator)?.strategy
  return rt?.broker == null ? null : reportOf(rt, rt.broker)
}

/** Tables and charts a script wants shown outside of the chart. */
export const tilesOf = (indicator: { result: unknown }): ScriptTile[] => outputOf(indicator)?.tiles().map(describeTile) ?? []

/** The tooltip of a label or table cell at this point of a pane, if there is one. */
export function tooltipAt (indicator: { result: unknown }, place: Place, x: number, y: number): string | null {
  const hints = outputOf(indicator)?.hints
  const list = [...(place === 'own' ? hints?.behind ?? [] : []), ...hints?.[place] ?? []]
  return list.findLast(h => x >= h.x && x <= h.x + h.width && y >= h.y && y <= h.y + h.height)?.text ?? null
}

/** Run a few made-up bars to learn the script's inputs and plots. Errors wait until it runs on real bars. */
function tryOut (program: Program, values: readonly unknown[] = []): Runtime {
  const bars = new Bars()
  const day = 86_400_000
  for (let i = 0; i < 3; i++) bars.set(i, (19_000 + i) * day, 100 + i, 102 + i, 99 + i, 101 + i, 1000)
  const market: Market = { symbol: { ticker: 'SAMPLE' }, timeframe: { unit: 'D', n: 1 }, timezone: 'Etc/UTC', hours: hoursOf(undefined, 'Etc/UTC') }
  const security = new Security(program, market, () => new Promise(() => { /* never answers */ }), () => 0)
  security.reset(bars, [])
  const rt = new Runtime(program, bars, market, values, security, () => false)
  rt.quiet = true
  try {
    rt.advance()
  } catch {
    // Reported on the chart if it happens there as well.
  }
  // An input that was not reached keeps its place.
  for (let i = 0; i < program.inputs; i++) rt.inputInfo[i] ??= { type: 'string', title: '', defval: '' }
  return rt
}

// ---------------------------------------------------------------------------
// One script on one chart
// ---------------------------------------------------------------------------

const sessions = new WeakMap<Indicator, Session>()

/** Rounds of loading bars before giving up; each round can ask for more symbols. */
const MAX_ROUNDS = 10

/** How long a run may keep the page from drawing before it pauses. */
const SLICE_MS = 10

class Session {
  private rt: Runtime | null = null
  private security: Security | null = null
  private bars = new Bars()
  /** The real prices, when the chart shows Heikin-Ashi bars. */
  private standard: Bars | null = null
  /** Bars from before those of the chart. */
  private older: CandleData[] = []
  /** Bars at the start of the chart that the script leaves out. Below 0, it begins with that many of the older ones. */
  private skipped = 0
  private rows: Row[] = []
  /** What the last run was for. */
  private list: CandleData[] | null = null
  private key = ''
  private marketKey = ''
  /** Bars in view during the last run, for scripts that ask. */
  private range = ''
  private version = 0
  /** Number of bars the rows are up to date for. */
  private filled = 0
  private requestBars: RequestBars | undefined
  private requestSymbol: RequestSymbol | undefined
  /** Number of bars on the chart when the last run failed, or -1 when it did not fail. */
  private failedAt = -1
  /** The last run was on the bars of the chart alone, because the older ones were still on their way. */
  private early = false
  /** The script also asks for bars of other symbols or timeframes. It is not shown before all of them are there. */
  private waits = false
  /** The last call that waits for older bars, or the older bars that a call was not made to wait for. */
  private asked: object | null = null
  /** The run that pauses between slices, if one is going on. */
  private slicing: Promise<Row[]> | null = null
  /** What the last call gave, for a run that was overtaken by it. */
  private latest: Row[] | Promise<Row[]> = []
  /** The bars of another timeframe an indicator runs on, and its plots moved to the bars of the chart. */
  private other: { context: SecurityContext, restarts: number, chart: Runtime, plots: PlotOutput[], gaps: boolean } | null = null

  constructor (readonly program: Program, private readonly overlay: boolean, /** Number of bars to calculate, or 0 for all. */ private readonly count: number) {}

  calc (dataList: CandleData[], indicator: Indicator, chart: PineChart, round = 0): Row[] | Promise<Row[]> {
    return (this.latest = this.calculate(dataList, indicator, chart, round))
  }

  private calculate (dataList: CandleData[], indicator: Indicator, chart: PineChart, round: number): Row[] | Promise<Row[]> {
    if (dataList.length === 0) {
      this.slicing = this.asked = null
      return []
    }
    const all = indicator.calcParams
    const inputs = all.slice(0, this.program.inputs)
    const more: Value[] = all.slice(this.program.inputs)
    const named = chart.symbol?.timezone
    const timezone = typeof named === 'string' && named !== '' ? named : 'Etc/UTC'
    const market: Market = {
      symbol: chart.symbol ?? null,
      timeframe: isNa(chart.period) ? inferTimeframe(dataList.slice(-500).map(d => d.timestamp)) : timeframeOf(chart.period!),
      timezone,
      hours: marketHours(chart.symbol ?? null, timezone),
      chartType: chart.barStyle === 'heikin_ashi' ? 'heikinashi' : ''
    }
    const marketKey = JSON.stringify([market.chartType, market.symbol?.ticker, market.symbol?.exchange, market.symbol?.pricePrecision, market.symbol?.minTick, market.symbol?.session, market.symbol?.sessionCorrections, market.timeframe, market.timezone])
    const key = JSON.stringify([marketKey, all])
    const inView = chart.visibleBars?.() ?? null
    const range = inView === null ? '' : `${inView.from}-${inView.to}`
    const history = this.history(chart, market)
    const loading = history?.missing(dataList, this.count > 0 ? this.count : Infinity) ?? null
    const early = loading !== null
    const same = dataList === this.list && key === this.key && early === this.early && this.version === this.security?.version && (this.rt?.usesVisible !== true || range === this.range)

    // A script that failed fails again until something other than the last price changes.
    if (same && this.failedAt === dataList.length) return this.rows

    // Ticks that come in during a run wait for its end. Anything else starts another one.
    if (same && this.slicing !== null) return this.slicing.then(() => this.calc(dataList, indicator, chart))
    this.slicing = null

    const { recalculate } = chart
    if (loading === null) {
      this.asked = null
    } else if (this.waits || recalculate === undefined) {
      const asked = this.asked = {}
      // Only the last of several calls goes on; the others get what it gives.
      return loading.then(() => this.asked === asked ? this.calc(dataList, indicator, chart) : this.latest)
    } else if (this.asked !== loading) {
      // Show what the bars on the chart give until then.
      this.asked = loading
      void loading.then(() => { if (this.asked === loading) recalculate(indicator) })
    }

    const step = same && this.rt !== null && this.continues(dataList)
    if (!step) {
      if (this.security === null || early !== this.early || marketKey !== this.marketKey || chart.requestBars !== this.requestBars || chart.requestSymbol !== this.requestSymbol) {
        this.security = new Security(this.program, market, chart.requestBars ?? null, Date.now, chart.requestSymbol, early)
      }
      this.older = history?.before(dataList) ?? []
      const total = this.older.length + dataList.length
      this.skipped = (this.count > 0 ? Math.max(0, total - this.count) : 0) - this.older.length
      this.bars = new Bars()
      this.standard = market.chartType === '' ? null : new Bars()
      this.rows = Array.from({ length: Math.max(0, this.skipped) }, () => ({}))
      this.other = null
      this.security.reset(this.bars, inputs, this.standard)
      this.rt = this.start(this.bars, market, inputs, more, chart)
    }
    const security = this.security!
    const { skipped, older } = this
    const from = Math.max(0, Math.min(this.filled, dataList.length - skipped) - 1)
    this.list = dataList
    this.key = key
    this.range = range
    this.early = early
    this.marketKey = marketKey
    this.requestBars = chart.requestBars
    this.requestSymbol = chart.requestSymbol
    this.version = security.version
    this.failedAt = -1
    for (let i = step ? from : 0; i < dataList.length - skipped; i++) {
      const d = i + skipped < 0 ? older[older.length + i + skipped] : dataList[i + skipped]
      this.bars.set(i, d.timestamp, d.open, d.high, d.low, d.close, d.volume ?? 0)
      const real = (d.standard ?? d) as CandleData
      this.standard?.set(i, d.timestamp, real.open, real.high, real.low, real.close, d.volume ?? 0)
    }

    /** The next slice of the run: an error, or whether that was the last one. */
    const advance = (): PineError | boolean => {
      try {
        // With bars on their way, the run starts over when they are there.
        return this.rt!.advance(undefined, SLICE_MS) || (security.waiting.size > 0 && round < MAX_ROUNDS)
      } catch (e) {
        return e instanceof PineError ? e : new PineError(String(e))
      }
    }
    const finish = (error: PineError | null): Row[] | Promise<Row[]> =>
      this.finish(error, step ? from : 0, step, { dataList, indicator, chart, round, market })

    let state: PineError | boolean
    try {
      security.refresh()
      this.elsewhere(market, inputs, more, chart)
      state = advance()
    } catch (e) {
      state = e instanceof PineError ? e : new PineError(String(e))
    }
    if (state !== false) return finish(state === true ? null : state)

    const run = async (): Promise<Row[]> => {
      let state: PineError | boolean = false
      while (state === false) {
        await pause()
        if (this.slicing !== slicing) return await this.latest
        // Newer bars of another symbol have arrived.
        if (security.version !== this.version) return await this.calc(dataList, indicator, chart)
        state = advance()
      }
      this.slicing = null
      return await finish(state === true ? null : state)
    }
    const slicing = run()
    this.slicing = slicing
    return slicing
  }

  private finish (
    error: PineError | null,
    first: number,
    step: boolean,
    { dataList, indicator, chart, round, market }: { dataList: CandleData[], indicator: Indicator, chart: PineChart, round: number, market: Market }
  ): Row[] | Promise<Row[]> {
    const rt = this.rt!
    const security = this.security!
    // The list may have grown since the run began.
    const count = this.bars.n

    if (this.early && security.used) {
      this.waits = true
      this.rt = null
      return this.calc(dataList, indicator, chart)
    }

    if (security.waiting.size > 0 && round < MAX_ROUNDS) {
      const waiting = [...security.waiting]
      this.rt = null
      return Promise.all(waiting).then(() => this.calc(dataList, indicator, chart, round + 1))
    }

    if (error !== null) {
      this.rt = null
      this.failedAt = count + this.skipped
      this.rows = Array.from({ length: this.failedAt }, () => ({}))
      outputs.set(this.rows, { plots: [], drawings: () => [], overlay: this.overlay, error, info: { args: {} }, strategy: null, tiles: () => [], behind: false, skipped: 0, hints: {} })
      console.error(`[Pine] ${indicator.name}, line ${error.line}: ${error.message}`)
      return this.rows
    }

    const plots = this.other === null ? rt.plots : this.spread(rt, this.other, first)
    this.fill(plots, first)
    this.filled = count
    // Alerts are for what happens from now on, in a script that has all its bars.
    if (!this.early) {
      rt.onAlert ??= alert => {
        const event: ScriptAlert = { ...alert, script: indicator.name, ticker: nameSymbol(market.symbol).id, timeframe: formatTimeframe(market.timeframe) }
        listeners.forEach(listener => { listener(event) })
      }
    }
    indicator.followsVisibleRange = rt.usesVisible
    const figures = figuresOf(plots, this.overlay)
    const signature = (list: IndicatorFigure[]): string => JSON.stringify(list.map(f => [f.key, f.title, f.type]))
    if (signature(figures) !== signature(indicator.figures)) indicator.figures = figures
    if (!step) {
      // Keep the levels of an oscillator in view, and the line that columns stand on.
      const levels = this.overlay ? [] : plots.filter(p => p !== undefined && shows(p, 1)).map(levelOf).filter(level => !isNa(level))
      if (levels.length > 0) {
        indicator.minValue = Math.min(...levels)
        indicator.maxValue = Math.max(...levels)
      }
      const { other } = this
      outputs.set(this.rows, {
        plots,
        // Bars have other numbers in another timeframe, so only tables have a place on the chart then.
        drawings: () => other === null ? rt.drawings : this.rt!.drawings.filter(d => d.kind === 'table'),
        overlay: this.overlay,
        error: null,
        info: rt.info,
        strategy: rt.broker === null ? null : rt,
        tiles: () => this.rt?.tiles ?? [],
        behind: this.overlay && rt.info.args.behind_chart !== false,
        skipped: this.skipped,
        hints: {}
      })
    }
    return this.rows
  }

  private start (bars: Bars, market: Market, inputs: readonly Value[], settings: readonly Value[], chart: PineChart): Runtime {
    const rt = new Runtime(this.program, bars, market, inputs, this.security!, () => Date.now() < market.hours.endOf(bars.time[bars.n - 1], market.timeframe))
    rt.settings = settings
    const { visibleBars } = chart
    const { skipped } = this
    rt.visible = visibleBars === undefined ? null : () => {
      const range = visibleBars()
      return range === null ? null : { from: Math.max(0, range.from - skipped), to: range.to - skipped }
    }
    rt.chartColors = chart.colors ?? null
    return rt
  }

  /** Older bars, if the chart wants scripts to begin with them and can load them. */
  private history ({ requestBars, scriptBars = 0, period, barStyle }: PineChart, { symbol }: Market): ReturnType<typeof historyOf> | null {
    if (requestBars === undefined || !(scriptBars > 0) || isNa(period) || symbol === null) return null
    const key = JSON.stringify([symbol.ticker, symbol.exchange, period!.timespan, period!.multiplier, barStyle, scriptBars])
    return historyOf(requestBars, key, { ticker: symbol.ticker, period: period! }, scriptBars)
  }

  /** An indicator with a timeframe of its own runs on the bars of that timeframe. */
  private elsewhere (market: Market, inputs: readonly Value[], [name, gaps]: Value[], chart: PineChart): void {
    if (this.program.kind !== 'indicator' || typeof name !== 'string' || name === '') return
    const timeframe: Timeframe = parseTimeframe(name)
    if (formatTimeframe(timeframe) === formatTimeframe(market.timeframe)) return
    const context = this.security!.elsewhere(timeframe)
    // Its bars are on their way.
    if (context === null) return
    context.sync()
    if (this.other?.context === context && this.other.restarts === context.restarts) return
    const own = this.start(this.bars, market, [], [], chart)
    this.other = { context, restarts: context.restarts, chart: own, plots: this.other?.plots ?? [], gaps: gaps !== false }
    this.rt = this.start(context.bars, { ...market, timeframe }, inputs, [], chart)
  }

  /** Move plots from the bars of another timeframe to those of the chart. */
  private spread (rt: Runtime, { context, chart, plots, gaps }: NonNullable<Session['other']>, from: number): PlotOutput[] {
    rt.plots.forEach((p, k) => {
      const to = plots[k] ??= { kind: p.kind, opts: p.opts, series: Object.fromEntries(Object.keys(p.series).map(name => [name, []])) }
      let before = context.indexFor(chart, from - 1, false)
      for (let i = from; i < this.bars.n; i++) {
        const at = context.indexFor(chart, i, false)
        for (const name in p.series) {
          // With gaps, a value only shows on the bar that it became known on.
          to.series[name][i] = at < 0 || (gaps && at === before && !name.includes('color')) ? NaN : p.series[name][at]
        }
        before = at
      }
    })
    return plots
  }

  /** Are these the bars of the last run, apart from the last one and any new ones? */
  private continues (dataList: CandleData[]): boolean {
    const done = this.rt!.done > 0 ? this.filled : 0
    const { skipped, bars: { time } } = this
    /** Is this bar of the chart where it was? */
    const isIn = (i: number): boolean => i < 0 || i - skipped < 0 || dataList[i].timestamp === time[i - skipped]
    return done > 0 && dataList.length - skipped >= done && isIn(Math.max(0, skipped)) && isIn(done - 2 + skipped)
  }

  /** Copy plotted values into the rows the legend and the axis read. */
  private fill (plots: PlotOutput[], from: number): void {
    const { n } = this.bars
    const columns: Array<{ key: string, color: string, values: Value[], colors: Value[] | undefined, offset: number }> = []
    plots.forEach((p, i) => {
      for (const { key, name } of valuesOf(p, i, plots, this.overlay)) {
        columns.push({ key, color: `c${i}`, values: p.series[name], colors: p.series.color, offset: offsetOf(p) })
      }
    })
    const first = Math.max(0, -this.skipped, from + Math.min(0, ...columns.map(c => c.offset)))
    for (let i = first; i < n; i++) {
      const row: Row = {}
      for (const { key, color, values, colors, offset } of columns) {
        const v: Value = values[i - offset]
        if (typeof v === 'number' && Number.isFinite(v)) row[key] = v
        // A plot moved to the left has no colors of its own for the newest bars.
        const c: Value = colors?.[Math.max(0, Math.min(n - 1, i - offset))]
        // Transparency is for the plot; text in the legend has to be readable.
        if (typeof c === 'string') row[color] = c.slice(0, 7)
      }
      this.rows[i + this.skipped] = row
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

/** The price that a plot always shows: that of a level, or where its columns begin. */
function levelOf ({ kind, opts }: PlotOutput): number {
  if (kind === 'hline') return opts.price as number
  return opts.style === 'plot.style_columns' || opts.style === 'plot.style_histogram' ? (opts.histbase ?? 0) as number : NaN
}

export function offsetOf (p: PlotOutput): number {
  return isNa(p.opts.offset) ? 0 : Math.trunc(p.opts.offset as number)
}

/** Series of a plot that are values on the axis. */
function valuesOf (p: PlotOutput, i: number, plots: PlotOutput[], overlay: boolean): Array<{ key: string, name: string }> {
  // What goes on the candles has no place on the axis of another pane.
  if (!shows(p, 1) || (!overlay && isForced(p, plots))) return []
  switch (p.kind) {
    case 'plot': return [{ key: `p${i}`, name: 'series' }]
    case 'plotcandle': case 'plotbar': return ['open', 'high', 'low', 'close'].map(name => ({ key: `p${i}${name}`, name }))
    case 'plotshape': case 'plotchar': return p.opts.location === 'location.absolute' ? [{ key: `p${i}`, name: 'series' }] : []
  }
  return []
}

function figuresOf (plots: PlotOutput[], overlay: boolean): IndicatorFigure[] {
  const figures: IndicatorFigure[] = []
  plots.forEach((p, i) => {
    for (const { key } of valuesOf(p, i, plots, overlay)) {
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
