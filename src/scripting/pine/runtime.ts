import type { Nullable, SymbolInfo } from '@/types'
import type { InputInfo, ScriptInfo } from './compiler'
import type { SecurityContext, SecurityHost } from './security'
import { barEnd, timeframeSeconds, type Timeframe } from './time'
import { NA, PineError, type Drawing, type DrawingKind, type Mutable, type Value } from './values'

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

  get n (): number { return this.time.length }

  set (i: number, time: number, open: number, high: number, low: number, close: number, volume: number): void {
    this.time[i] = time
    this.open[i] = open
    this.high[i] = high
    this.low[i] = low
    this.close[i] = close
    this.volume[i] = volume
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

/** What the compiler knows about a function's frame. Filled while compiling, read when running. */
export interface Layout {
  slots: number
  sites: number
  /** Variable slot behind each history buffer. */
  hists: number[]
}

export class Frame {
  readonly v: Value[]
  readonly s: Value[]
  readonly h: Hist[]
  /** Which history variables got a value since the last commit. */
  readonly seen: boolean[]
  /** Frame holding the script's global variables. */
  readonly g: Frame

  constructor (readonly rt: Runtime, readonly layout: Layout, readonly path: string, globals: Frame | null) {
    this.v = new Array<Value>(layout.slots).fill(undefined)
    this.s = new Array<Value>(layout.sites).fill(undefined)
    this.h = layout.hists.map(() => new Hist())
    this.seen = layout.hists.map(() => false)
    this.g = globals ?? this
  }

  /** The function returned, or the bar ended: today's values become history. */
  commit (): void {
    const { hists } = this.layout
    for (let i = 0; i < hists.length; i++) {
      if (!this.seen[i]) continue
      this.h[i].push(this.v[hists[i]])
      this.seen[i] = false
    }
  }
}

// Call-site state is made of plain values, arrays, Hist buffers and nested plain
// objects. Anything else (frames, objects of the script) is saved on its own.
const isPlain = (s: Value): boolean => typeof s === 'object' && s !== null && Object.getPrototypeOf(s) === Object.prototype

function saveState (s: Value): unknown {
  if (s instanceof Hist) return s.a.length
  if (Array.isArray(s)) return s.slice()
  if (!isPlain(s)) return s
  const out: Record<string, unknown> = {}
  for (const key in s) out[key] = saveState(s[key])
  return out
}

function restoreState (s: Value, saved: Value): Value {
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
  /** True while the checkpointed last bar runs, when changes must be undoable. */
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
  /** The `request.security` context this is, or null on the chart itself. */
  context: SecurityContext | null = null
  /** What each `request.security` call evaluates to here, bar by bar. */
  captured: Map<string, Value[]> | null = null
  /** Bars calculated. Stays 0 after an error, so a broken run is never continued. */
  done = 0
  /** True while a script is only run to read its inputs and plots. */
  quiet = false
  /** Arguments of `indicator()` and the inputs, as the script declares them. */
  info: ScriptInfo = {}
  readonly inputInfo: InputInfo[] = []
  /** Values of the inputs, resolved on first use. */
  readonly inputValues: Value[] = []

  constructor (
    readonly script: { layout: Layout, run: (f: Frame) => void },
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
  get isRealtime (): boolean { return this.isLast && this.live() }

  get timenow (): number { return this.host.now() }

  timeClose (i = this.bar): number {
    return barEnd(this.bars.time[i], this.market.timeframe, this.market.timezone)
  }

  get seconds (): number { return timeframeSeconds(this.market.timeframe) }

  frame (layout: Layout, path: string, globals: Frame | null): Frame {
    const f = new Frame(this, layout, path, globals)
    this.frames.push(f)
    this.framesByPath.set(path, f)
    return f
  }

  // --- running -------------------------------------------------------------

  /** Calculate every bar not calculated yet, starting over from the last one that was. */
  advance (onBar?: (bar: number) => void): void {
    try {
      this.run(onBar)
    } catch (e) {
      const error = e instanceof PineError ? e : new PineError(e instanceof Error ? e.message : String(e))
      if (error.line === 0) error.line = this.line
      throw error
    }
  }

  private run (onBar?: (bar: number) => void): void {
    let from = this.done
    if (this.checkpoint !== null) {
      this.rollback(this.checkpoint)
      from--
    }
    this.deadline = now() + RUN_LIMIT
    this.done = 0
    for (let i = from; i < this.bars.n; i++) {
      if (i === this.bars.n - 1) this.save()
      this.bar = i
      this.flow = 0
      this.script.run(this.main)
      onBar?.(i)
      this.main.commit()
      if ((i & 255) === 0 && now() > this.deadline) throw new PineError(`The script takes too long to run (more than ${RUN_LIMIT / 1000} s)`)
    }
    this.done = this.bars.n
  }

  private save (): void {
    this.checkpoint = {
      frames: this.frames.map(f => ({ v: f.v.slice(), s: f.s.slice(), saved: f.s.map(saveState), h: f.h.map(h => h.a.length) })),
      series: new Map(Array.from(this.series, ([name, s]) => [name, { length: s.values.length, state: saveState(s.state) }]))
    }
    this.journal = new Map()
  }

  private rollback (c: Checkpoint): void {
    this.journal?.forEach((saved, object) => { object.restore(saved) })
    this.journal = null
    this.checkpoint = null
    for (const f of this.frames.splice(c.frames.length)) this.framesByPath.delete(f.path)
    this.frames.forEach((f, i) => {
      const saved = c.frames[i]
      saved.v.forEach((v, k) => { f.v[k] = v })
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
    if (this.journal !== null && !this.journal.has(object)) this.journal.set(object, object.save())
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
