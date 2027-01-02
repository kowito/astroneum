import type { Nullable, SymbolInfo } from '@/types'
import type { Broker } from './broker'
import type { InputInfo, ScriptInfo } from './compiler'
import type { SecurityContext, SecurityHost } from './security'
import { isIntraday, type Hours } from './sessions'
import { timeframeSeconds, type Timeframe } from './time'
import { NA, PineError, type Drawing, type DrawingKind, type Mutable, type PineObject, type Value } from './values'

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

export class Bars {
  time: number[] = []
  open: number[] = []
  high: number[] = []
  low: number[] = []
  close: number[] = []
  volume: number[] = []
  /** The finished bar, while a script sees it as it was at some point before. */
  private finished: { i: number, values: readonly number[] } | null = null

  get n (): number { return this.time.length }

  set (i: number, time: number, open: number, high: number, low: number, close: number, volume: number): void {
    this.time[i] = time
    this.open[i] = open
    this.high[i] = high
    this.low[i] = low
    this.close[i] = close
    this.volume[i] = volume
  }

  /** Show a finished bar as it was when the price got to a point of it. */
  rewind (i: number, ...values: [high: number, low: number, close: number, volume: number]): void {
    const columns = [this.high, this.low, this.close, this.volume]
    this.finished ??= { i, values: columns.map(column => column[i]) }
    columns.forEach((column, k) => { column[i] = values[k] })
  }

  /** Show the whole bar again. Gives a function that takes that back. */
  complete (): () => void {
    const { finished } = this
    if (finished === null) return () => { /* nothing was hidden */ }
    const { i, values } = finished
    const columns = [this.high, this.low, this.close, this.volume]
    const before = columns.map(column => column[i]) as [number, number, number, number]
    columns.forEach((column, k) => { column[i] = values[k] })
    this.finished = null
    return () => { this.rewind(i, ...before) }
  }

  truncate (n: number): void {
    for (const column of [this.time, this.open, this.high, this.low, this.close, this.volume]) {
      if (column.length > n) column.length = n
    }
  }
}

/** Index of the last entry of a sorted list that is <= `t`, or -1. */
export function lastAtOrBefore (times: number[], t: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

// ---------------------------------------------------------------------------
// Frames: the variables and call-site state of one running instance of a function
// ---------------------------------------------------------------------------

/** A list that only grows, so undoing a bar means cutting it back. */
export class Hist {
  a: Value[] = []
  push (v: Value): void { this.a.push(v) }
  /** The value `n` entries back; 1 is the newest. */
  back (n: number): Value {
    const i = this.a.length - n
    return i >= 0 && i < this.a.length ? this.a[i] : NA
  }
}

/** Earlier values of a variable, one for each bar since it got the first one. A bar that gave it none repeats the one before. */
export class Past {
  a: Value[] = []
  /** Bar of the first value. */
  private from = 0

  set (bar: number, v: Value): void {
    const { a } = this
    if (a.length === 0) this.from = bar
    const i = bar - this.from
    while (a.length < i) a.push(a[a.length - 1])
    a[i] = v
  }

  /** The value `n` bars before `bar`. */
  back (bar: number, n: number): Value {
    const i = bar - this.from - n
    return i >= 0 && this.a.length > 0 ? this.a[Math.min(i, this.a.length - 1)] : NA
  }
}

/** What the compiler knows about a function's frame. Filled while compiling, read when running. */
export interface Layout {
  slots: number
  sites: number
  /** Variable slot behind each history buffer. */
  hists: number[]
  /** Slots of `varip` variables, which keep their value when a live tick is undone. */
  varips: number[]
}

export class Frame {
  readonly v: Value[]
  readonly s: Value[]
  readonly h: Past[]
  /** Which history variables got a value since the last commit. */
  readonly seen: boolean[]
  /** Frame holding the script's global variables. */
  readonly g: Frame

  constructor (
    readonly rt: Runtime,
    readonly layout: Layout,
    readonly path: string,
    globals: Frame | null,
    /** Is the function called from a loop, so that it can run several times on one bar? */
    readonly looped: boolean
  ) {
    this.v = new Array<Value>(layout.slots).fill(undefined)
    this.s = new Array<Value>(layout.sites).fill(undefined)
    this.h = layout.hists.map(() => new Past())
    this.seen = layout.hists.map(() => false)
    this.g = globals ?? this
  }

  /** The function returned, or the bar ended: today's values become history. */
  commit (): void {
    const { hists } = this.layout
    for (let i = 0; i < hists.length; i++) {
      if (!this.seen[i]) continue
      this.h[i].set(this.rt.bar, this.v[hists[i]])
      this.seen[i] = false
    }
  }
}

// Call-site state is made of plain values, arrays, Hist buffers and nested plain
// objects. Anything else (frames, objects of the script) is saved on its own.
const isPlain = (s: Value): boolean => typeof s === 'object' && s !== null && Object.getPrototypeOf(s) === Object.prototype

export function saveState (s: Value): unknown {
  if (s instanceof Hist) return s.a.length
  if (Array.isArray(s)) return s.slice()
  if (!isPlain(s)) return s
  const out: Record<string, unknown> = {}
  for (const key in s) out[key] = saveState(s[key])
  return out
}

export function restoreState (s: Value, saved: Value): Value {
  if (saved === undefined) return undefined
  if (s instanceof Hist) { s.a.length = saved as number; return s }
  if (Array.isArray(s)) return (saved as Value[]).slice()
  if (!isPlain(s)) return saved
  for (const key in s) {
    if (key in saved) s[key] = restoreState(s[key], saved[key])
    else Reflect.deleteProperty(s, key)
  }
  return s
}

interface Checkpoint {
  broker: unknown
  frames: Array<{ v: Value[], s: Value[], saved: unknown[], h: number[] }>
  series: Map<string, { length: number, state: unknown }>
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/** What the script runs on. */
export interface Market {
  symbol: Nullable<SymbolInfo>
  timeframe: Timeframe
  timezone: string
  hours: Hours
  /** What the bars were made into, or '' for real ones. */
  chartType?: string
}

/** A symbol as TradingView names it. The tickers of some datafeeds already start with the exchange. */
export function nameSymbol (symbol: Nullable<SymbolInfo>): { prefix: string, ticker: string, id: string } {
  const full = symbol?.ticker ?? ''
  const at = full.indexOf(':')
  const prefix = at >= 0 ? full.slice(0, at) : symbol?.exchange ?? ''
  const ticker = full.slice(at + 1)
  return { prefix, ticker, id: prefix === '' ? ticker : `${prefix}:${ticker}` }
}

/** One plot-like call in the script and what it produced, bar by bar. */
export interface PlotOutput {
  kind: 'plot' | 'hline' | 'plotshape' | 'plotchar' | 'plotarrow' | 'plotcandle' | 'plotbar' | 'bgcolor' | 'barcolor' | 'fill'
  /** Arguments that stay the same on every bar. */
  opts: Record<string, Value>
  /** Arguments that change from bar to bar. */
  series: Record<string, Value[]>
}

/** A series the built-ins compute once per bar for everyone, such as `ta.obv`. */
export interface SharedSeries { values: Value[], state: Value }

/** Something a script wants its user to know about: a live bar met a condition, or an order was filled. */
export interface PineAlert {
  /** `alert()`, `alertcondition()` or an order of a strategy. */
  kind: 'alert' | 'condition' | 'order'
  /** Title of an `alertcondition()`, or id of the order. */
  title: string
  message: string
  /** Opening time of the bar, and the last price. */
  time: number
  price: number
}

export interface Script {
  layout: Layout
  run: (f: Frame) => void
  version: number
  /** What of it has to run for some of its requests. */
  plan: (calls: ReadonlySet<object>) => Pick<Plan, 'statements' | 'answers'>
}

/** The part of a script that runs on the bars of another symbol or timeframe, for some of its requests. */
export class Plan {
  /** What the expressions of these requests are, bar by bar. */
  readonly captured: ReadonlyMap<string, Value[]>

  constructor (
    /** Statements that run, and whether their values matter. */
    readonly statements: ReadonlyMap<object, boolean>,
    /** Requests that others get their values from. */
    readonly answers: ReadonlySet<object>,
    keys: Iterable<string>
  ) {
    this.captured = new Map(Array.from(keys, key => [key, []]))
  }

  /** Evaluate the expression of a request if it is one of these. */
  capture (key: string, bar: number, read: () => Value): { value: Value } | undefined {
    const list = this.captured.get(key)
    if (list === undefined) return undefined
    const value: Value = read()
    list[bar] = value
    return { value }
  }
}

/** Longest a single loop may run on one bar, and the whole script on all bars, in ms. */
const LOOP_LIMIT = 500
const RUN_LIMIT = 20_000

const now = (): number => performance.now()

/** Runs a compiled script over a list of bars. */
export class Runtime {
  /** Index of the bar being calculated. */
  bar = 0
  /** Line being executed, for error messages. */
  line = 0
  /** Set by `break` (1) and `continue` (2) until the loop sees it. */
  flow = 0
  /** Set while a bar runs that may run again, when changes must be undoable. */
  private journal: Map<Mutable, unknown> | null = null
  private checkpoint: Checkpoint | null = null
  private readonly frames: Frame[] = []
  readonly framesByPath = new Map<string, Frame>()
  readonly main: Frame
  readonly series = new Map<string, SharedSeries>()
  drawings: Drawing[] = []
  readonly limits: Record<DrawingKind, number> = { line: 50, label: 50, box: 50, polyline: 50, linefill: 500, table: 100 }
  plots: PlotOutput[] = []
  private deadline = 0
  /** Time that the earlier slices of this run took. */
  private spent = 0
  /** The `request.security` context this is, or null on the chart itself. */
  context: SecurityContext | null = null
  /** What to run there, or null for everything. */
  plan: Plan | null = null
  /** Bars calculated. Stays 0 after an error, so a broken run is never continued. */
  done = 0
  /** True while a script is only run to read its inputs and plots. */
  quiet = false
  /** The first execution on this bar? */
  fresh = true
  /** Bars from here on were calculated while they formed. */
  private liveFrom = Infinity
  /** Values of `varip` variables in frames that are being set up again. */
  private readonly kept = new Map<string, Value[]>()
  /** Receives alerts. Not set while past bars are calculated. */
  onAlert: ((alert: PineAlert) => void) | null = null
  /** Bar on which each place in the script last raised an alert. */
  private readonly alerted = new Map<string, number>()
  /** Simulates the orders of a strategy; null for indicators. */
  broker: Broker | null = null
  /** Tables and charts for the panel below the chart, in the order the script creates them. */
  tiles: PineObject[] = []
  /** Bars in view, when the chart tells. */
  visible: (() => { from: number, to: number } | null) | null = null
  /** The script depends on which bars are in view. */
  usesVisible = false
  /** Finds the colors of the chart, when there is one. */
  chartColors: (() => { background: string, text: string }) | null = null
  /** Settings of a strategy that its user changed, in the order of its properties. */
  settings: readonly Value[] = []
  /** Earlier values of built-in variables, for `strategy.position_size[1]`. */
  private readonly past = new Map<string, Value[]>()
  /** What to do once the script has run on the current bar. */
  readonly after: Array<() => void> = []
  private readonly warned = new Set<string>()
  /** Arguments of `indicator()` and the inputs, as the script declares them. */
  info: ScriptInfo = { args: {} }
  readonly inputInfo: InputInfo[] = []
  /** Values of the inputs, resolved on first use. */
  readonly inputValues: Value[] = []

  constructor (
    readonly script: Script,
    readonly bars: Bars,
    readonly market: Market,
    readonly inputs: readonly Value[],
    readonly host: SecurityHost,
    /** Whether the last bar can still change. */
    readonly live: () => boolean
  ) {
    this.main = this.frame(script.layout, '', null)
  }

  get n (): number { return this.bars.n }

  get isLast (): boolean { return this.bar === this.bars.n - 1 }

  /** Is the current bar still forming? */
  get isForming (): boolean { return this.isLast && this.live() }

  /** Is the current bar forming, or has it been seen forming? */
  get isRealtime (): boolean { return this.bar >= this.liveFrom }

  get version (): number { return this.script.version }

  get timenow (): number { return this.host.now() }

  timeClose (i = this.bar): number {
    return this.market.hours.endOf(this.bars.time[i], this.market.timeframe)
  }

  /** The trading day a bar is in. One that starts shortly before the market opens belongs to the day that begins. */
  tradingDay (i = this.bar): number {
    const { hours, timeframe } = this.market
    return isIntraday(timeframe) ? hours.dayAt(this.timeClose(i) - 1) : hours.dayOfBar(this.bars.time[i])
  }

  /** Start of the bar of another timeframe that a bar is in. */
  startOf (i: number, timeframe: Timeframe): number {
    const { hours } = this.market
    return isIntraday(timeframe) ? hours.startOf(this.bars.time[i], timeframe) : hours.openOf(hours.daysOf(this.tradingDay(i), timeframe).first)
  }

  get seconds (): number { return timeframeSeconds(this.market.timeframe) }

  frame (layout: Layout, path: string, globals: Frame | null, looped = false): Frame {
    const f = new Frame(this, layout, path, globals, looped)
    this.frames.push(f)
    this.framesByPath.set(path, f)
    const kept = this.kept.get(path)
    if (kept !== undefined) {
      layout.varips.forEach((slot, i) => { f.v[slot] = kept[i] })
      this.kept.delete(path)
    }
    return f
  }

  // --- running -------------------------------------------------------------

  /**
   * Calculate every bar not calculated yet, starting over from the last one that was.
   * After `sliceMs` it stops between two bars; call it again until it returns true.
   */
  advance (onBar?: (bar: number) => void, sliceMs = Infinity): boolean {
    const start = now()
    this.deadline = start + RUN_LIMIT - this.spent
    try {
      const finished = this.run(onBar, start + sliceMs)
      this.spent = finished ? 0 : this.spent + now() - start
      return finished
    } catch (e) {
      const error = e instanceof PineError ? e : new PineError(e instanceof Error ? e.message : String(e))
      if (error.line === 0) error.line = this.line
      throw error
    }
  }

  private run (onBar: ((bar: number) => void) | undefined, sliceEnd: number): boolean {
    let from = this.done
    const again = this.checkpoint !== null
    if (again) from--
    this.done = 0
    for (let i = from; i < this.bars.n; i++) {
      this.fresh = !(again && i === from)
      this.bar = i
      if (this.isForming) this.liveFrom = Math.min(this.liveFrom, i)
      // With calc_on_every_tick, orders are really placed and filled while the bar forms.
      const ticking = !this.fresh && this.broker?.onTicks === true && this.isRealtime
      if (!this.fresh) this.rollback(this.checkpoint!, !ticking)
      const last = i === this.bars.n - 1
      // On the first bar, it is not known yet whether the script wants to run more than once.
      if (last || i === 0 || this.broker?.executesOften === true) this.save()
      else this.checkpoint = this.journal = null
      const { broker } = this
      if (broker === null) {
        this.execute()
        // `strategy()` ran for the first time.
        this.brokerNow()?.begin()
      } else {
        broker.bar(ticking)
      }
      if (!last) this.checkpoint = this.journal = null
      onBar?.(i)
      this.main.commit()
      if ((i & 255) === 0 && now() > this.deadline) throw new PineError(`The script takes too long to run (more than ${RUN_LIMIT / 1000} s)`)
      if (!last && (i & 7) === 7 && now() > sliceEnd) {
        this.done = i + 1
        return false
      }
    }
    this.done = this.bars.n
    return true
  }

  private brokerNow (): Broker | null { return this.broker }

  /** Run the script on the current bar. */
  execute (): void {
    this.flow = 0
    this.after.length = 0
    this.script.run(this.main)
    for (const f of this.after) f()
  }

  /** Run the script on the current bar once more, as if it had not run on it yet. Orders stay. */
  executeAgain (): void {
    this.rollback(this.checkpoint!, false)
    this.fresh = false
    this.execute()
  }

  private save (): void {
    this.checkpoint = {
      broker: this.broker?.save(),
      frames: this.frames.map(f => ({ v: f.v.slice(), s: f.s.slice(), saved: f.s.map(saveState), h: f.h.map(h => h.a.length) })),
      series: new Map(Array.from(this.series, ([name, s]) => [name, { length: s.values.length, state: saveState(s.state) }]))
    }
    this.journal = new Map()
  }

  /** Go back to a checkpoint, which stays usable. */
  private rollback (c: Checkpoint, withOrders: boolean): void {
    this.journal?.forEach((saved, object) => { object.restore(saved) })
    this.journal = new Map()
    // A past bar has no ticks, and a strategy that runs once per bar does not know of them.
    const unseen = withOrders && (this.broker !== null || !this.isRealtime)
    if (withOrders) {
      if (c.broker === undefined) this.broker = null
      else this.broker?.restore(c.broker)
    }
    for (const f of this.frames.splice(c.frames.length)) {
      this.framesByPath.delete(f.path)
      if (f.layout.varips.length > 0 && !unseen) this.kept.set(f.path, f.layout.varips.map(slot => f.v[slot]))
    }
    this.frames.forEach((f, i) => {
      const saved = c.frames[i]
      const varips = f.layout.varips.map(slot => f.v[slot])
      saved.v.forEach((v, k) => { f.v[k] = v })
      if (!unseen) f.layout.varips.forEach((slot, k) => { f.v[slot] = varips[k] })
      saved.s.forEach((s, k) => { f.s[k] = restoreState(s, saved.saved[k]) })
      saved.h.forEach((length, k) => { f.h[k].a.length = length })
      f.seen.fill(false)
    })
    this.series.forEach((s, name) => {
      const saved = c.series.get(name)
      if (saved === undefined) {
        this.series.delete(name)
      } else {
        s.values.length = saved.length
        s.state = restoreState(s.state, saved.state)
      }
    })
  }

  /** Call before changing an object a script holds. */
  touch (object: Mutable): void {
    if (this.journal !== null && object.keep !== true && !this.journal.has(object)) this.journal.set(object, object.save())
  }

  /** An object is now held by a `varip` variable, so what happens to it stays. */
  keep (value: Value): void {
    if (typeof value === 'object' && value !== null && 'keep' in value) (value as Mutable).keep = true
  }

  track (name: string, value: Value): void {
    let list = this.past.get(name)
    if (list === undefined) this.past.set(name, list = [])
    list[this.bar] = value
  }

  /** Value a tracked variable had on bar `i`. */
  tracked (name: string, i: number): Value { return i < 0 ? undefined : this.past.get(name)?.[i] }

  /** Print a warning, but only once. */
  warn (message: string): void {
    if (this.quiet || this.warned.has(message)) return
    this.warned.add(message)
    console.warn(`[Pine] ${message}`)
  }

  // --- alerts --------------------------------------------------------------

  /** Raise the alert made by one place in the script, as often as `frequency` allows. */
  alert (place: string, frequency: string, make: () => Omit<PineAlert, 'time' | 'price'>): void {
    if (this.onAlert === null || this.context !== null || !this.isRealtime) return
    if (frequency === 'alert.freq_once_per_bar_close') {
      if (this.isForming) return
    } else if (frequency !== 'alert.freq_all' && this.alerted.get(place) === this.bar) {
      return
    }
    this.alerted.set(place, this.bar)
    this.onAlert({ ...make(), time: this.bars.time[this.bar], price: this.bars.close[this.bar] })
  }

  // --- loops ---------------------------------------------------------------

  loopGuard (): (iteration: number) => void {
    const start = now()
    return iteration => {
      if ((iteration & 1023) === 1023 && now() - start > LOOP_LIMIT) {
        throw new PineError(`A loop takes too long to run (more than ${LOOP_LIMIT} ms on one bar)`)
      }
    }
  }

  // --- drawings ------------------------------------------------------------

  private readonly drawingList: Mutable = {
    save: () => this.drawings,
    restore: saved => { this.drawings = saved as Drawing[] }
  }

  addDrawing (d: Drawing): Drawing {
    this.touch(this.drawingList)
    const next = this.drawings.filter(x => !x.deleted)
    next.push(d)
    // Over the limit, the oldest drawing of that kind goes, as on TradingView.
    let over = next.reduce((count, x) => count + (x.kind === d.kind ? 1 : 0), 0) - this.limits[d.kind]
    for (const x of next) {
      if (over <= 0) break
      if (x.kind === d.kind) {
        this.removeDrawing(x)
        over--
      }
    }
    this.drawings = next
    return d
  }

  removeDrawing (d: Drawing): void {
    this.touch(d)
    d.deleted = true
  }

  private readonly tileList: Mutable = {
    save: () => this.tiles,
    restore: saved => { this.tiles = saved as PineObject[] }
  }

  addTile (tile: PineObject, max: number): void {
    if (this.context !== null) return
    if (this.tiles.length >= max) throw new PineError(`A script can have ${max} tiles at most`)
    this.touch(this.tileList)
    this.tiles = [...this.tiles, tile]
  }

  /** A shared built-in series at bar `i`, extended up to the current bar when needed. */
  shared (name: string, i: number, init: () => Value, step: (rt: Runtime, state: Value, i: number) => Value): Value {
    let s = this.series.get(name)
    if (s === undefined) {
      s = { values: [], state: init() }
      this.series.set(name, s)
    }
    while (s.values.length <= this.bar) s.values.push(step(this, s.state, s.values.length))
    return i >= 0 && i < s.values.length ? s.values[i] : NA
  }
}
