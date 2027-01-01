import type { CandleData, Period } from '@/types'
import { insideTimeframe } from './builtins/request'
import { Bars, Runtime, lastAtOrBefore, nameSymbol, type Frame, type Market, type Script } from './runtime'
import { parseTicker, synthesize, type Ticker } from './synthetic'
import { barEnd, barStart, formatTimeframe, parseTimeframe, periodOf, timeframeSeconds, type Timeframe } from './time'
import { NA, PineArray, PineError, isNa, type Value } from './values'

/** Loads bars the chart does not have: another symbol, or another timeframe. */
export type RequestBars = (request: { ticker: string, period: Period, from: number, to: number }) => Promise<CandleData[]>

/** One place in the script that calls `request.security`. */
export interface Site {
  /** Identifies the call, including the chain of functions it was reached through. */
  key: string
  path: string
  expression: (f: Frame) => Value
  ignoreInvalid: boolean
}

export interface SecurityHost {
  /** Timeframe of the chart. */
  readonly timeframe: Timeframe
  now (): number
  /** The context for a symbol and timeframe: 'self' when it is the caller's own, null when it has no data (yet). */
  context (rt: Runtime, symbol: Value, timeframe: Value, site: Pick<Site, 'ignoreInvalid'>): SecurityContext | 'self' | null
  /** Could the datafeed not give any bars for this? */
  failed (symbol: string, timeframe: string): boolean
  /** What one unit of a currency is worth in another, or the fallback when nobody knows. */
  rate (rt: Runtime, from: string, to: string, fallback?: number): number
  /** Open, high, low, close and volume of the bars of a lower timeframe inside the current bar. */
  inside (rt: Runtime): number[][] | null
}

interface Fetched {
  bars: CandleData[] | null
  error: string | null
  loading: Promise<void> | null
  /** First and last chart bar when it was requested. */
  from: number
  to: number
}

/** Bars requested before the first bar of the chart, so averages have warmed up by then. */
const WARM_UP = 300
const MAX_LOWER_BARS = 5000
/** With this many contexts, requests made in one of them open no more; `timeframe.period` in the timeframe would never end. */
const MAX_CONTEXTS = 64

/** Currencies that follow the dollar closely enough to count as one. */
const DOLLARS = new Set(['USD', 'USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'DAI'])

/** Serves `request.security`: runs the script again on the bars of each context it asks for. */
export class Security implements SecurityHost {
  private readonly contexts = new Map<string, SecurityContext>()
  private readonly data = new Map<string, Fetched>()
  /** Requests the current run has to wait for. */
  readonly waiting = new Set<Promise<void>>()
  /** Changes whenever bars arrive, so results computed without them are dropped. */
  version = 0
  chart = new Bars()
  inputs: readonly Value[] = []

  constructor (
    private readonly program: Script,
    readonly market: Market,
    private readonly requestBars: RequestBars | null,
    readonly now: () => number
  ) {}

  get timeframe (): Timeframe { return this.market.timeframe }

  /** Start over with these bars and inputs. Bars that were loaded stay. */
  reset (chart: Bars, inputs: readonly Value[]): void {
    this.chart = chart
    this.inputs = inputs
    this.contexts.clear()
    this.waiting.clear()
  }

  /** The chart's bars changed: contexts bring themselves up to date when they are next used. */
  refresh (): void {
    this.contexts.forEach(c => { c.stale = true })
  }

  private isChartSymbol (id: string): boolean {
    const own = nameSymbol(this.market.symbol)
    const name = id.toUpperCase()
    return id === '' || name === own.ticker.toUpperCase() || name === own.id.toUpperCase()
  }

  context (rt: Runtime, symbol: Value, timeframe: Value, site: Pick<Site, 'ignoreInvalid'>): SecurityContext | 'self' | null {
    const ticker = this.ticker(symbol)
    const tf = isNa(timeframe) || timeframe === '' ? rt.market.timeframe : parseTimeframe(timeframe)
    const own = rt.context?.key ?? keyOf({ id: '', kind: '', params: [] }, rt.market.timeframe)
    if (keyOf(ticker, tf) === own) return 'self'

    // Only requests for the same or a higher timeframe are followed from another
    // context, which keeps contexts from waiting for each other.
    if (rt.context !== null && timeframeSeconds(tf) < rt.seconds) return null
    if (rt.context !== null && !this.contexts.has(keyOf(ticker, tf)) && this.contexts.size >= MAX_CONTEXTS) return null

    const context = this.open(ticker, tf, site.ignoreInvalid, rt.isLast && rt.context === null)
    return context === null || context.running ? null : context
  }

  private ticker (symbol: Value): Ticker {
    const ticker = parseTicker(isNa(symbol) ? '' : String(symbol))
    return this.isChartSymbol(ticker.id) ? { ...ticker, id: '' } : ticker
  }

  /** The bars of the chart's symbol in another timeframe, for an indicator that runs there. */
  higher (timeframe: Timeframe): SecurityContext | null {
    return this.open({ id: '', kind: '', params: [] }, timeframe, true, true)
  }

  /** The context for a ticker and timeframe, or null without one. With `refresh`, bars that may be outdated are loaded again. */
  private open (ticker: Ticker, tf: Timeframe, ignoreInvalid: boolean, refresh: boolean): SecurityContext | null {
    const { id } = ticker
    const key = keyOf(ticker, tf)
    const isChart = id === '' && formatTimeframe(tf) === formatTimeframe(this.timeframe)
    let context = this.contexts.get(key)
    if (context === undefined) {
      let bars: CandleData[] | null = null
      if (!isChart) {
        const lower = timeframeSeconds(tf) < timeframeSeconds(this.timeframe)
        if (this.requestBars === null) {
          if (ignoreInvalid && (id !== '' || lower)) return null
          if (id !== '') throw new PineError(`request.security cannot load '${id}': the chart has no source for other symbols`)
          if (lower) throw new PineError(`request.security cannot load timeframe '${formatTimeframe(tf)}', which is lower than the chart's`)
        } else {
          const fetched = this.fetch(id, tf)
          if (fetched === null) return null
          if (fetched.bars === null && (id !== '' || lower)) {
            if (ignoreInvalid) return null
            throw new PineError(`request.security could not load '${id === '' ? this.market.symbol?.ticker ?? '' : id}' on '${formatTimeframe(tf)}': ${fetched.error ?? 'no bars'}`)
          }
          bars = fetched.bars
        }
      }
      context = new SecurityContext(this, this.program, key, ticker, tf, bars)
      this.contexts.set(key, context)
    } else if (this.requestBars !== null && refresh && !isChart) {
      this.fetch(id, tf)
    }
    return context
  }

  failed (symbol: string, timeframe: string): boolean {
    const { id } = this.ticker(symbol)
    const have = this.data.get(`${id}|${formatTimeframe(parseTimeframe(timeframe))}`)
    return this.requestBars === null || (have !== undefined && have.bars === null && have.loading === null)
  }

  rate (rt: Runtime, from: string, to: string, fallback = 1): number {
    if (from === to || (DOLLARS.has(from) && DOLLARS.has(to))) return 1
    for (const [pair, inverse] of [[from + to, false], [to + from, true]] as const) {
      const context = this.context(rt, pair, '1D', { ignoreInvalid: true })
      const close: number = context === 'self' ? rt.bars.close[Math.max(0, rt.bar - 1)] : context === null ? NA : context.closeAt(rt, false)
      if (close > 0) return inverse ? 1 / close : close
      // Still on its way, so the other one may not be needed.
      if (context === null && !this.failed(pair, '1D')) return fallback
    }
    if (fallback === 1) rt.warn(`There is no rate from ${from} to ${to} in the datafeed; amounts are not converted`)
    return fallback
  }

  inside (rt: Runtime): number[][] | null {
    const context = this.context(rt, '', insideTimeframe(rt), { ignoreInvalid: true })
    return context === null || context === 'self' ? null : context.barsInside(rt)
  }

  /** Bars loaded for a symbol and timeframe, or null while they are on their way. */
  private fetch (id: string, tf: Timeframe): Fetched | null {
    const key = `${id}|${formatTimeframe(tf)}`
    const { time } = this.chart
    const from = time[0]
    const to = time[time.length - 1]
    const have = this.data.get(key)
    if (have !== undefined && (have.bars !== null || have.loading === null) && have.from <= from) {
      // Higher timeframes of the chart's symbol stay current through the chart's
      // bars. The rest is loaded again when a new bar opens, in the background.
      const followsChart = id === '' && timeframeSeconds(tf) >= timeframeSeconds(this.timeframe)
      if (!followsChart && have.bars !== null && have.loading === null && have.to < to) void this.load(key, id, tf, have)
      return have
    }
    const entry = have?.loading != null && have.from <= from ? have : { bars: null, error: null, loading: null, from, to }
    this.waiting.add(entry.loading ?? this.load(key, id, tf, entry))
    return null
  }

  private load (key: string, id: string, tf: Timeframe, entry: Fetched): Promise<void> {
    const { time } = this.chart
    const size = timeframeSeconds(tf) * 1000
    const last = this.chart.n - 1
    const end = barEnd(time[last], this.timeframe, this.market.timezone)
    const lower = size < timeframeSeconds(this.timeframe) * 1000
    const from = lower ? Math.max(time[0], end - MAX_LOWER_BARS * size) : Math.min(time[0], end - WARM_UP * size) - WARM_UP * size
    Object.assign(entry, { from: time[0], to: time[last] })
    this.data.set(key, entry)
    const ticker = id === '' ? this.market.symbol?.ticker ?? '' : id
    const loading = Promise.resolve()
      .then(() => this.requestBars!({ ticker, period: periodOf(tf), from, to: Math.max(end, this.now()) }))
      .then(bars => {
        const sorted = bars.slice().sort((a, b) => a.timestamp - b.timestamp).filter((b, i, all) => i === 0 || b.timestamp !== all[i - 1].timestamp)
        if (sorted.length > 0) entry.bars = sorted
        else if (entry.bars === null) entry.error = 'the datafeed returned no bars'
      }, (error: unknown) => {
        // A failed refresh leaves the bars loaded before in place.
        if (entry.bars === null) entry.error = error instanceof Error ? error.message : String(error)
      })
      .then(() => {
        entry.loading = null
        this.version++
        if (id === '' && entry.error !== null) console.warn(`[Pine] Could not load ${ticker} on '${formatTimeframe(tf)}' (${entry.error}); building it from the bars on the chart`)
      })
    entry.loading = loading
    return loading
  }
}

/** The script running on the bars of another symbol or timeframe. */
export class SecurityContext {
  stale = true
  running = false
  readonly bars = new Bars()
  /** Bars that those of another chart type are made from; the same object for ordinary bars. */
  private readonly raw: Bars
  private rt: Runtime
  private readonly sites = new Map<string, Site>()
  /** Where to go on aggregating: the chart bar and the length of `raw` at which its last bar starts. */
  private resume: { chartBar: number, length: number, seed: CandleData | null } | null = null
  private shift = 0
  /** Bars that were calculated already turned out differently. */
  private outdated = false
  /** How often that happened. */
  restarts = 0
  /** The script has not run on the newest bars yet. */
  private behind = true

  constructor (
    private readonly host: Security,
    private readonly program: Script,
    readonly key: string,
    private readonly ticker: Ticker,
    readonly timeframe: Timeframe,
    loaded: CandleData[] | null
  ) {
    this.raw = ticker.kind === '' ? this.bars : new Bars()
    this.load(loaded)
    this.rt = this.start()
  }

  private get seconds (): number { return timeframeSeconds(this.timeframe) }

  private start (): Runtime {
    const { market } = this.host
    const symbol = this.ticker.id === '' ? market.symbol : { ticker: this.ticker.id, pricePrecision: market.symbol?.pricePrecision }
    const rt = new Runtime(this.program, this.bars, { symbol, timeframe: this.timeframe, timezone: market.timezone }, this.host.inputs, this.host,
      () => this.host.now() < barEnd(this.bars.time[this.bars.n - 1], this.timeframe, market.timezone))
    rt.context = this
    rt.captured = new Map()
    return rt
  }

  private load (loaded: CandleData[] | null): void {
    const { chart, market } = this.host
    const last = chart.time[chart.n - 1]
    const end = barEnd(last, this.host.timeframe, market.timezone)
    const bars = (loaded ?? []).filter(b => b.timestamp < end)
    bars.forEach((b, i) => { this.raw.set(i, b.timestamp, b.open, b.high, b.low, b.close, b.volume ?? 0) })
    const fromChart = this.ticker.id === '' && this.seconds >= timeframeSeconds(this.host.timeframe)
    if (fromChart) {
      const seed = bars.length > 0 ? bars[bars.length - 1] : null
      const first = seed === null ? 0 : chart.time.findIndex(t => t >= seed.timestamp)
      if (seed !== null) this.shift = seed.timestamp - barStart(seed.timestamp, this.timeframe, market.timezone)
      if (first >= 0) this.resume = { chartBar: first, length: Math.max(0, bars.length - 1), seed }
    }
    this.transform()
  }

  /** Bring the last bars of this context up to date with the chart. */
  private aggregate (): void {
    if (this.resume === null) return
    const { chart, market } = this.host
    const { raw, timeframe } = this
    const same = formatTimeframe(timeframe) === formatTimeframe(this.host.timeframe)
    const { chartBar, length, seed } = this.resume
    raw.truncate(length)
    // Chart bars that cover the whole bar are better than the copy loaded earlier.
    if (seed !== null && chart.time[0] > seed.timestamp) raw.set(length, seed.timestamp, seed.open, seed.high, seed.low, seed.close, seed.volume ?? 0)
    for (let i = chartBar; i < chart.n; i++) {
      const t = chart.time[i]
      const b = raw.n - 1
      if (b < length || t >= barEnd(raw.time[b], timeframe, market.timezone)) {
        const isSeed = seed !== null && b < length
        const start = isSeed ? seed.timestamp : same ? t : barStart(t - this.shift, timeframe, market.timezone) + this.shift
        if (!isSeed) this.resume = { chartBar: i, length: b + 1, seed: null }
        raw.set(b + 1, start, chart.open[i], chart.high[i], chart.low[i], chart.close[i], chart.volume[i])
      } else {
        raw.high[b] = Math.max(raw.high[b], chart.high[i])
        raw.low[b] = Math.min(raw.low[b], chart.low[i])
        raw.close[b] = chart.close[i]
        raw.volume[b] += chart.volume[i]
      }
    }
    this.transform()
  }

  /** Make the bars of another chart type. Unlike ordinary ones, all of them can change with the last price. */
  private transform (): void {
    if (this.ticker.kind === '') return
    const { bars } = this
    const next = synthesize(this.ticker, this.raw)
    const settled = Math.min(bars.n, (this.rt as Runtime | undefined)?.done ?? 0) - 1
    for (let i = 0; i < settled; i++) {
      if (bars.time[i] !== next.time[i] || bars.open[i] !== next.open[i] || bars.close[i] !== next.close[i] || bars.high[i] !== next.high[i] || bars.low[i] !== next.low[i]) {
        this.outdated = true
        break
      }
    }
    if (next.n < settled + 1) this.outdated = true
    bars.truncate(next.n)
    for (let i = 0; i < next.n; i++) bars.set(i, next.time[i], next.open[i], next.high[i], next.low[i], next.close[i], next.volume[i])
  }

  /** Bring the bars up to date with the chart. Gives true when the script has to run again. */
  sync (): boolean {
    if (!this.stale) return false
    this.stale = false
    this.aggregate()
    if (this.outdated) {
      this.outdated = false
      this.restarts++
      this.rt = this.start()
    }
    this.behind = true
    return true
  }

  /** What the call evaluates to on each bar of this context. */
  values (site: Site): Value[] {
    this.sync()
    if (this.behind) this.run()
    const captured = this.rt.captured!
    if (this.bars.n > 0 && !complete(captured.get(site.key), this.bars.n)) {
      // The script does not reach this call here, as with `tf == period ? x :
      // request.security(...)`, so evaluate it after every bar.
      this.sites.set(site.key, site)
      this.rt = this.start()
      this.run()
    }
    return this.rt.captured!.get(site.key) ?? []
  }

  private run (): void {
    const { rt } = this
    const captured = rt.captured!
    this.behind = false
    captured.forEach(list => { if (list.length >= rt.done) list.length = Math.max(0, rt.done - 1) })
    this.running = true
    try {
      rt.advance(bar => {
        this.sites.forEach(({ key, path, expression }) => {
          let list = captured.get(key)
          if (list === undefined) captured.set(key, list = [])
          if (list.length > bar) return
          const frame = rt.framesByPath.get(path)
          list[bar] = frame === undefined ? NA : expression(frame)
        })
      })
    } finally {
      this.running = false
    }
  }

  /** The bar of this context whose value shows on bar `i` of `rt`, or -1. */
  indexFor (rt: Runtime, i: number, lookahead: boolean): number {
    if (i < 0) return -1
    const { time } = this.bars
    const t = rt.bars.time[i]
    const end = rt.timeClose(i)
    if (this.seconds < rt.seconds) {
      return lookahead ? Math.min(time.length - 1, lastAtOrBefore(time, t - 1) + 1) : lastAtOrBefore(time, end - 1)
    }
    const b = lastAtOrBefore(time, t)
    // The last bar follows the developing value. Before that, a value shows once its bar has closed.
    if (b < 0 || lookahead || i === rt.n - 1) return b
    const closed = barEnd(time[b], this.timeframe, rt.market.timezone) <= end || lastAtOrBefore(time, rt.bars.time[i + 1]) > b
    return closed ? b : b - 1
  }

  valueAt (rt: Runtime, site: Site, gaps: boolean, lookahead: boolean): Value {
    const values = this.values(site)
    const i = this.indexFor(rt, rt.bar, lookahead)
    if (i < 0 || (gaps && i === this.indexFor(rt, rt.bar - 1, lookahead))) return NA
    return values[i] ?? NA
  }

  /** The last price that was known on the current bar of `rt`. Unlike `valueAt`, this does not run the script here. */
  closeAt (rt: Runtime, gaps: boolean): number {
    this.sync()
    const i = this.indexFor(rt, rt.bar, false)
    return i < 0 || (gaps && i === this.indexFor(rt, rt.bar - 1, false)) ? NA : this.bars.close[i]
  }

  /** The bars of this context inside the current bar of `rt`, as a range of indexes. */
  private span (rt: Runtime): [number, number] {
    const from = lastAtOrBefore(this.bars.time, rt.bars.time[rt.bar] - 1) + 1
    return [from, Math.max(from, lastAtOrBefore(this.bars.time, rt.timeClose() - 1) + 1)]
  }

  barsInside (rt: Runtime): number[][] {
    this.sync()
    const { open, high, low, close, volume } = this.bars
    const [from, to] = this.span(rt)
    return Array.from({ length: to - from }, (_, k) => [open, high, low, close, volume].map(column => column[from + k]))
  }

  /** Values of all bars of this context inside the current bar of `rt`. */
  valuesInside (rt: Runtime, site: Site, arity: number): Value {
    const values = this.values(site)
    const inside = values.slice(...this.span(rt))
    return arity === 0 ? new PineArray(inside) : Array.from({ length: arity }, (_, k) => new PineArray(inside.map(v => isNa(v) ? NA : v[k])))
  }
}

function complete (list: Value[] | undefined, n: number): boolean {
  if (list === undefined || list.length < n) return false
  for (let i = 0; i < n; i++) if (!(i in list)) return false
  return true
}

const keyOf = ({ id, kind, params }: Ticker, timeframe: Timeframe): string => `${kind === '' ? '' : `${kind}(${params.join(',')})#`}${id}|${formatTimeframe(timeframe)}`
