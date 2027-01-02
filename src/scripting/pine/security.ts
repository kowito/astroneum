import type { CandleData, SymbolInfo } from '@/types'
import { marketHours } from './builtins/core'
import { insideTimeframe } from './builtins/request'
import { loadRange, type RequestBars } from './history'
import { Bars, Plan, Runtime, lastAtOrBefore, nameSymbol, type Frame, type Market, type Script } from './runtime'
import { parseTicker, synthesize, type Ticker } from './synthetic'
import { isIntraday } from './sessions'
import { DAY, formatTimeframe, parseTimeframe, periodOf, timeframeSeconds, type Timeframe } from './time'
import { NA, PineArray, PineError, isNa, type Value } from './values'

/** Tells what is known of a symbol. */
export type RequestSymbol = (ticker: string) => Promise<SymbolInfo>

/** One place in the script that calls `request.security`. */
export interface Site {
  /** Identifies the call, including the chain of functions it was reached through. */
  key: string
  path: string
  /** The call in the script, which several places can share through a function. */
  call: object
  expression: (f: Frame) => Value
  ignoreInvalid: boolean
  /** Currency to convert prices to, or ''. */
  currency: string
  /** Number of bars to calculate, or 0 for all. */
  limit: number
}

type Options = Pick<Site, 'ignoreInvalid'> & Partial<Pick<Site, 'currency' | 'limit'>>

/** What a context shows. Its symbol is '' for that of the chart. */
interface Wanted extends Ticker {
  /** The real prices, on a chart that shows others. */
  standard: boolean
  currency: string
  limit: number
}

/** Daily bars with the price of one currency in another, or the other way round. */
interface Link { context: SecurityContext, inverse: boolean }

export interface SecurityHost {
  /** Timeframe of the chart. */
  readonly timeframe: Timeframe
  /** What the chart runs on. */
  readonly market: Market
  /** The real prices of the chart's bars, when it shows others. */
  readonly standard: Bars | null
  now (): number
  /** The context for a symbol and timeframe: 'self' when it is the caller's own, null when it has no data (yet). */
  context (rt: Runtime, symbol: Value, timeframe: Value, site: Options): SecurityContext | 'self' | null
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
const isSame = (a: string, b: string): boolean => a === b || a === '' || b === '' || (DOLLARS.has(a) && DOLLARS.has(b))
/** Names under which a datafeed may list a currency. */
const namesOf = (currency: string): string[] => DOLLARS.has(currency) ? [...new Set([currency, 'USD', 'USDT'])] : [currency]

/** Serves `request.security`: runs the script again on the bars of each context it asks for. */
export class Security implements SecurityHost {
  private readonly contexts = new Map<string, SecurityContext>()
  private readonly data = new Map<string, Fetched>()
  /** The requests that were made of each context. */
  private readonly asked = new Map<string, Map<string, Site>>()
  private readonly symbols = new Map<string, { info: SymbolInfo | null, loading: boolean }>()
  /** Requests the current run has to wait for. */
  readonly waiting = new Set<Promise<void>>()
  /** Changes whenever bars arrive, so results computed without them are dropped. */
  version = 0
  /** The script has asked for other bars. */
  used = false
  chart = new Bars()
  standard: Bars | null = null
  inputs: readonly Value[] = []

  constructor (
    private readonly program: Script,
    readonly market: Market,
    private readonly requestBars: RequestBars | null,
    readonly now: () => number,
    private readonly requestSymbol?: RequestSymbol,
    /** For a run before the older bars of the chart are there. It ends as soon as the script asks for others. */
    private readonly early = false
  ) {}

  get timeframe (): Timeframe { return this.market.timeframe }

  /** Start over with these bars and inputs. Bars that were loaded stay. */
  reset (chart: Bars, inputs: readonly Value[], standard: Bars | null = null): void {
    this.chart = chart
    this.standard = standard
    // Other inputs can ask for other timeframes.
    if (inputs.length !== this.inputs.length || inputs.some((v, i) => v !== this.inputs[i])) this.asked.clear()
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

  context (rt: Runtime, symbol: Value, timeframe: Value, site: Options | Site): SecurityContext | 'self' | null {
    const ticker = this.wanted(symbol, site)
    const tf = isNa(timeframe) || timeframe === '' ? rt.market.timeframe : parseTimeframe(timeframe)
    const own = rt.context?.key ?? keyOf(this.wanted(''), rt.market.timeframe)
    if (keyOf(ticker, tf) === own) return 'self'

    const key = keyOf(ticker, tf)
    if (rt.context !== null && !this.contexts.has(key) && this.contexts.size >= MAX_CONTEXTS) return null
    if ('key' in site) {
      const sites = this.asked.get(key) ?? new Map<string, Site>()
      if (!sites.has(site.key)) this.asked.set(key, sites.set(site.key, site))
    }
    return this.open(ticker, tf, site.ignoreInvalid, rt.isLast && rt.context === null)
  }

  private wanted (symbol: Value, { currency = '', limit = 0 }: Partial<Options> = {}): Wanted {
    const ticker = parseTicker(isNa(symbol) ? '' : String(symbol))
    const more = { standard: false, currency, limit }
    if (!this.isChartSymbol(ticker.id)) return { ...ticker, ...more }
    const { chartType = '' } = this.market
    if (chartType === '') return { ...ticker, id: '', ...more }
    // The chart passes its type on in `syminfo.tickerid`. A plain name stands for the real prices.
    if (ticker.kind === chartType || (ticker.id === '' && ticker.kind === '')) return { id: '', kind: '', params: [], ...more }
    return { ...ticker, id: '', ...more, standard: true }
  }

  /** The bars of the chart's symbol in another timeframe, for an indicator that runs there. */
  elsewhere (timeframe: Timeframe): SecurityContext | null {
    return this.open(this.wanted(''), timeframe, false, true)
  }

  /** What the datafeed knows of another symbol: undefined while it is asked, null when it knows nothing. */
  private about (id: string): SymbolInfo | null | undefined {
    const { requestSymbol } = this
    if (requestSymbol === undefined) return null
    let entry = this.symbols.get(id)
    if (entry === undefined) {
      const asked: { info: SymbolInfo | null, loading: boolean } = { info: null, loading: true }
      entry = asked
      this.symbols.set(id, asked)
      this.waiting.add(requestSymbol(id).then(info => { asked.info = info }, () => { /* its bars tell whether it exists */ }).then(() => {
        asked.loading = false
        this.version++
      }))
    }
    return entry.loading ? undefined : entry.info
  }

  /** Daily bars that convert one currency to another: none for the same, undefined while they are on their way, null without any. */
  private links (from: string, to: string, refresh: boolean): Link[] | null | undefined {
    if (isSame(from, to)) return []
    const direct = this.link(from, to, refresh)
    if (direct !== null || DOLLARS.has(from) || DOLLARS.has(to)) return direct && [direct]
    // Most currencies are only traded against the dollar.
    const one = this.link(from, 'USD', refresh)
    if (one === null || one === undefined) return one
    const two = this.link('USD', to, refresh)
    return two && [one, two]
  }

  private link (from: string, to: string, refresh: boolean): Link | null | undefined {
    for (const a of namesOf(from)) {
      for (const b of namesOf(to)) {
        for (const [pair, inverse] of [[a + b, false], [b + a, true]] as const) {
          const context = this.open(this.wanted(pair), { unit: 'D', n: 1 }, true, refresh)
          if (context !== null) return { context, inverse }
          // Still on its way, so the others may not be needed.
          if (!this.failed(pair, '1D')) return undefined
        }
      }
    }
    return null
  }

  /** All requests made of a context so far, also during runs that were not finished. */
  askedOf (key: string): Iterable<Site> { return this.asked.get(key)?.values() ?? [] }

  /** The context for a ticker and timeframe, or null without one. With `refresh`, bars that may be outdated are loaded again. */
  private open (wanted: Wanted, tf: Timeframe, ignoreInvalid: boolean, refresh: boolean): SecurityContext | null {
    this.used = true
    if (this.early) throw new PineError('The bars of the chart are not complete yet')
    const { id, standard } = wanted
    const key = keyOf(wanted, tf)
    const isChart = id === '' && formatTimeframe(tf) === formatTimeframe(this.timeframe)
    let context = this.contexts.get(key)
    if (context === undefined) {
      let bars: CandleData[] | null = null
      const about = id === '' ? this.market.symbol : this.about(id)
      if (!isChart) {
        const lower = timeframeSeconds(tf) < timeframeSeconds(this.timeframe)
        if (this.requestBars === null) {
          if (ignoreInvalid && (id !== '' || lower)) return null
          if (id !== '') throw new PineError(`request.security cannot load '${id}': the chart has no source for other symbols`)
          if (lower) throw new PineError(`request.security cannot load timeframe '${formatTimeframe(tf)}', which is lower than the chart's`)
        } else {
          const fetched = this.fetch(id, tf, standard)
          if (fetched === null) return null
          if (fetched.bars === null && (id !== '' || lower)) {
            if (ignoreInvalid) return null
            throw new PineError(`request.security could not load '${id === '' ? this.market.symbol?.ticker ?? '' : id}' on '${formatTimeframe(tf)}': ${fetched.error ?? 'no bars'}`)
          }
          bars = fetched.bars
        }
      }
      if (about === undefined) return null
      const links = wanted.currency === '' ? [] : this.links(String(about?.priceCurrency ?? '').toUpperCase(), wanted.currency, refresh)
      if (links === undefined) return null
      if (links === null || (wanted.currency !== '' && isNa(about?.priceCurrency))) {
        console.warn(`[Pine] Prices of '${id === '' ? this.market.symbol?.ticker ?? '' : id}' are not converted to ${wanted.currency}: ${links === null ? 'the datafeed has no exchange rate' : 'its own currency is not known'}`)
      }
      context = new SecurityContext(this, this.program, key, wanted, tf, bars, about, links ?? [])
      this.contexts.set(key, context)
    } else if (this.requestBars !== null && refresh && !isChart) {
      this.fetch(id, tf, standard)
    }
    return context
  }

  failed (symbol: string, timeframe: string): boolean {
    const { id, standard } = this.wanted(symbol)
    const have = this.data.get(dataKey(id, parseTimeframe(timeframe), standard))
    return this.requestBars === null || (have !== undefined && have.bars === null && have.loading === null)
  }

  rate (rt: Runtime, from: string, to: string, fallback = 1): number {
    const links = this.links(from, to, rt.isLast && rt.context === null)
    if (links === undefined) return fallback
    if (links === null) {
      if (fallback === 1) rt.warn(`There is no rate from ${from} to ${to} in the datafeed; amounts are not converted`)
      return fallback
    }
    const rate = rateOf(links, rt.bars.time[rt.bar])
    return isNa(rate) ? fallback : rate
  }

  inside (rt: Runtime): number[][] | null {
    if (rt.context !== null) return null
    const wanted = { ...this.wanted(''), standard: this.standard !== null }
    return this.open(wanted, parseTimeframe(insideTimeframe(rt)), true, rt.isLast)?.barsInside(rt) ?? null
  }

  /** Bars loaded for a symbol and timeframe, or null while they are on their way. */
  private fetch (id: string, tf: Timeframe, standard: boolean): Fetched | null {
    const key = dataKey(id, tf, standard)
    const { time } = this.chart
    const from = time[0]
    const to = time[time.length - 1]
    const have = this.data.get(key)
    if (have !== undefined && (have.bars !== null || have.loading === null) && have.from <= from) {
      // Higher timeframes of the chart's symbol stay current through the chart's
      // bars. The rest is loaded again when a new bar opens, in the background.
      const followsChart = id === '' && timeframeSeconds(tf) >= timeframeSeconds(this.timeframe)
      if (!followsChart && have.bars !== null && have.loading === null && have.to < to) void this.load(key, id, tf, standard, have)
      return have
    }
    const entry = have?.loading != null && have.from <= from ? have : { bars: null, error: null, loading: null, from, to }
    this.waiting.add(entry.loading ?? this.load(key, id, tf, standard, entry))
    return null
  }

  private load (key: string, id: string, tf: Timeframe, standard: boolean, entry: Fetched): Promise<void> {
    const { time } = this.chart
    const size = timeframeSeconds(tf) * 1000
    const last = this.chart.n - 1
    const end = this.market.hours.endOf(time[last], this.timeframe)
    const lower = size < timeframeSeconds(this.timeframe) * 1000
    const from = lower ? Math.max(time[0], end - MAX_LOWER_BARS * size) : Math.min(time[0], end - WARM_UP * size) - WARM_UP * size
    Object.assign(entry, { from: time[0], to: time[last] })
    this.data.set(key, entry)
    const ticker = id === '' ? this.market.symbol?.ticker ?? '' : id
    const loading = Promise.resolve()
      .then(() => loadRange(this.requestBars!, { ticker, period: periodOf(tf), from, to: Math.max(end, this.now()), ...(standard ? { standard } : {}) }))
      .then(bars => {
        if (bars.length > 0) entry.bars = bars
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

/** A run of the parts of a script that some of its requests need. */
interface Pass {
  readonly sites: Map<string, Site>
  /** Requests that the script does not reach here. They are evaluated after every bar. */
  readonly unreached: Map<string, Site>
  rt: Runtime
  running: boolean
  /** It has not run on the newest bars yet. */
  behind: boolean
}

/** The script running on the bars of another symbol or timeframe. */
export class SecurityContext {
  stale = true
  readonly bars = new Bars()
  /** Bars that those of another chart type are made from; the same object for ordinary bars. */
  private readonly raw: Bars
  readonly market: Market
  private readonly passes: Pass[] = []
  /** Where to go on aggregating: the chart bar and the length of `raw` at which its last bar starts. */
  private resume: { chartBar: number, length: number, seed: CandleData | null } | null = null
  /** Time of the first bar, when only some of them are calculated. */
  private since = NA
  /** How far the bars of the datafeed start from where they are expected to, or that it dates days by midnight in UTC. */
  private shift: number | 'utc' = 0
  /** Bars that were calculated already turned out differently. */
  private outdated = false
  /** How often that happened. */
  restarts = 0

  constructor (
    private readonly host: Security,
    private readonly program: Script,
    readonly key: string,
    private readonly wanted: Wanted,
    readonly timeframe: Timeframe,
    loaded: CandleData[] | null,
    /** What is known of the symbol. */
    about: SymbolInfo | null,
    /** Rates that turn the prices into the currency that is wanted. */
    private readonly links: Link[]
  ) {
    const { id, kind, params, standard, currency, limit } = wanted
    this.raw = kind === '' && links.length === 0 && limit === 0 ? this.bars : new Bars()
    const { market } = host
    const timezone = id === '' || about === null ? market.timezone : about.timezone ?? 'Etc/UTC'
    const symbol = about ?? { ticker: id, pricePrecision: market.symbol?.pricePrecision }
    this.market = {
      symbol: links.length === 0 ? symbol : { ...symbol, priceCurrency: currency },
      timeframe,
      timezone,
      hours: id === '' ? market.hours : marketHours(about, timezone),
      chartType: kind !== '' ? `${kind}${params.length === 0 ? '' : `(${params.join(',')})`}` : id === '' && !standard ? market.chartType : ''
    }
    this.load(loaded)
  }

  private get seconds (): number { return timeframeSeconds(this.timeframe) }
  /** The bars of the chart that this context follows. */
  private get source (): Bars { return (this.wanted.standard ? this.host.standard : null) ?? this.host.chart }

  private start (sites: Iterable<Site>): Runtime {
    const all = [...sites]
    const { statements, answers } = this.program.plan(new Set(all.map(site => site.call)))
    const rt = new Runtime(this.program, this.bars, this.market, this.host.inputs, this.host,
      () => this.host.now() < this.market.hours.endOf(this.bars.time[this.bars.n - 1], this.timeframe))
    rt.context = this
    rt.plan = new Plan(statements, answers, all.map(site => site.key))
    return rt
  }

  private load (loaded: CandleData[] | null): void {
    const { host: { market }, source: chart } = this
    const last = chart.time[chart.n - 1]
    const end = market.hours.endOf(last, this.host.timeframe)
    const bars = (loaded ?? []).filter(b => b.timestamp < end)
    bars.forEach((b, i) => { this.raw.set(i, b.timestamp, b.open, b.high, b.low, b.close, b.volume ?? 0) })
    const fromChart = this.wanted.id === '' && this.seconds >= timeframeSeconds(this.host.timeframe)
    if (fromChart) {
      const seed = bars.length > 0 ? bars[bars.length - 1] : null
      const first = seed === null ? 0 : chart.time.findIndex(t => t >= seed.timestamp)
      if (seed !== null) {
        const { hours } = this.market
        const expected = isIntraday(this.timeframe) ? hours.startOf(seed.timestamp, this.timeframe) : hours.openOf(hours.dayOfBar(seed.timestamp))
        this.shift = seed.timestamp - expected
        if (!isIntraday(this.timeframe) && this.shift !== 0 && seed.timestamp % DAY === 0) this.shift = 'utc'
      }
      if (first >= 0) this.resume = { chartBar: first, length: Math.max(0, bars.length - 1), seed }
    }
    this.transform()
  }

  /** The bar that a bar of the chart is part of: its start, and what tells it from others. */
  private place (i: number): { key: number, start: number } {
    const { host: { market: { hours } }, source: chart, timeframe, shift } = this
    if (isIntraday(timeframe) && shift !== 'utc') {
      const start = hours.startOf(chart.time[i] - shift, timeframe) + shift
      return { key: start, start }
    }
    const day = isIntraday(this.host.timeframe) ? hours.dayAt(this.host.market.hours.endOf(chart.time[i], this.host.timeframe) - 1) : hours.dayOfBar(chart.time[i])
    const { first } = hours.daysOf(day, timeframe)
    return { key: first, start: shift === 'utc' ? first * DAY : hours.openOf(first) + shift }
  }

  /** Bring the last bars of this context up to date with the chart. */
  private aggregate (): void {
    if (this.resume === null) return
    const { host: { market: { hours } }, source: chart, raw, timeframe } = this
    const same = formatTimeframe(timeframe) === formatTimeframe(this.host.timeframe)
    const { chartBar, length, seed } = this.resume
    const hide = chart.complete()
    raw.truncate(length)
    // Chart bars that cover the whole bar are better than the copy loaded earlier.
    if (seed !== null && chart.time[0] > seed.timestamp) raw.set(length, seed.timestamp, seed.open, seed.high, seed.low, seed.close, seed.volume ?? 0)
    let key = seed === null || isIntraday(timeframe) ? raw.time[length] : hours.daysOf(hours.dayOfBar(seed.timestamp), timeframe).first
    for (let i = chartBar; i < chart.n; i++) {
      const place = same ? { key: chart.time[i], start: chart.time[i] } : this.place(i)
      const b = raw.n - 1
      if (b < length || place.key !== key) {
        const isSeed = seed !== null && b < length
        const start = isSeed ? seed.timestamp : place.start
        key = place.key
        if (!isSeed) this.resume = { chartBar: i, length: b + 1, seed: null }
        raw.set(b + 1, start, chart.open[i], chart.high[i], chart.low[i], chart.close[i], chart.volume[i])
      } else {
        raw.high[b] = Math.max(raw.high[b], chart.high[i])
        raw.low[b] = Math.min(raw.low[b], chart.low[i])
        raw.close[b] = chart.close[i]
        raw.volume[b] += chart.volume[i]
      }
    }
    hide()
    this.transform()
  }

  /** Make the bars of another chart type or currency, or leave some out. Those of a chart type can all change with the last price. */
  private transform (): void {
    const { bars, raw, links, wanted: { limit } } = this
    if (raw === bars) return
    let next = synthesize(this.wanted, raw)
    if (links.length > 0) {
      const own = next
      next = new Bars()
      for (let i = 0; i < own.n; i++) {
        const rate = rateOf(links, own.time[i])
        next.set(i, own.time[i], own.open[i] * rate, own.high[i] * rate, own.low[i] * rate, own.close[i] * rate, own.volume[i])
      }
    }
    if (limit > 0 && next.n > 0) {
      const all = next
      if (isNa(this.since)) this.since = all.time[Math.max(0, all.n - limit)]
      const first = Math.max(0, lastAtOrBefore(all.time, this.since))
      next = new Bars()
      for (let i = first; i < all.n; i++) next.set(i - first, all.time[i], all.open[i], all.high[i], all.low[i], all.close[i], all.volume[i])
    }
    const settled = Math.min(bars.n, Math.max(0, ...this.passes.map(pass => pass.rt.done))) - 1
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
      for (const pass of this.passes) pass.rt = this.start(pass.sites.values())
    }
    for (const pass of this.passes) pass.behind = true
    return true
  }

  /** What the call evaluates to on each bar of this context. */
  values (site: Site): Value[] {
    this.sync()
    let pass = this.passes.find(p => p.sites.has(site.key))
    if (pass?.running === true) {
      // A request that depends on itself gets nothing. One that only shares the run with others gets a run of its own.
      if (pass.sites.size === 1) return []
      pass.sites.delete(site.key)
      pass = this.add([site])
    }
    pass ??= this.add([...this.host.askedOf(this.key), site].filter(s => !this.passes.some(p => p.sites.has(s.key))))
    if (pass.behind) this.run(pass)
    return pass.rt.plan!.captured.get(site.key)!
  }

  private add (sites: Site[]): Pass {
    const pass: Pass = { sites: new Map(sites.map(s => [s.key, s])), unreached: new Map(), rt: this.start(sites), running: false, behind: true }
    this.passes.push(pass)
    return pass
  }

  private run (pass: Pass): void {
    const { unreached } = pass
    for (;;) {
      const { rt } = pass
      const { captured } = rt.plan!
      pass.behind = false
      pass.running = true
      try {
        captured.forEach(list => { if (list.length >= rt.done) list.length = Math.max(0, rt.done - 1) })
        rt.advance(unreached.size === 0 ? undefined : bar => {
          unreached.forEach(({ key, path, expression }) => {
            const list = captured.get(key)!
            if (list.length > bar) return
            const frame = rt.framesByPath.get(path)
            list[bar] = frame === undefined ? NA : expression(frame)
          })
        })
      } finally {
        pass.running = false
      }
      // The script does not reach such a call here, as with `tf == period ? x : request.security(...)`.
      const missing = [...pass.sites.values()].filter(({ key }) => !unreached.has(key) && !complete(captured.get(key), this.bars.n))
      if (missing.length === 0) return
      for (const site of missing) unreached.set(site.key, site)
      pass.rt = this.start(pass.sites.values())
    }
  }

  /** The bar of this context whose value shows on bar `i` of `rt`, or -1. */
  indexFor (rt: Runtime, i: number, lookahead: boolean): number {
    if (i < 0) return -1
    const { time } = this.bars
    const t = rt.bars.time[i]
    const end = rt.timeClose(i)
    if (this.seconds < rt.seconds) {
      const last = lastAtOrBefore(time, end - 1)
      return lookahead ? Math.min(last, lastAtOrBefore(time, t - 1) + 1) : last
    }
    const b = lastAtOrBefore(time, t)
    // The last bar follows the developing value. Before that, a value shows once its bar has closed.
    if (b < 0 || lookahead || i === rt.n - 1) return b
    const { hours } = this.market
    if (hours.endOf(time[b], this.timeframe) <= end) return b
    // A day can end early, which shows in the next bar of the chart. Within a day, that is only a time without trades.
    return !(hours.given && isIntraday(this.timeframe)) && lastAtOrBefore(time, rt.bars.time[i + 1]) > b ? b : b - 1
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

  /** The last price of a bar that was over at a time, or the first one there is. */
  closeBefore (time: number): number {
    this.sync()
    const { bars } = this
    let i = lastAtOrBefore(bars.time, time)
    if (i > 0 && this.market.hours.endOf(bars.time[i], this.timeframe) > time) i--
    return bars.close[Math.max(0, i)]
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

const keyOf = ({ id, kind, params, standard, currency, limit }: Wanted, timeframe: Timeframe): string =>
  `${kind === '' ? '' : `${kind}(${params.join(',')})#`}${dataKey(id, timeframe, standard)}|${currency}|${limit}`

const dataKey = (id: string, timeframe: Timeframe, standard: boolean): string => `${standard ? 'standard#' : ''}${id}|${formatTimeframe(timeframe)}`

/** What the day before a bar says that one unit of a currency is worth. */
const rateOf = (links: readonly Link[], time: number): number => links.reduce((rate, { context, inverse }) => {
  const close = context.closeBefore(time)
  return inverse ? rate / close : rate * close
}, 1)
