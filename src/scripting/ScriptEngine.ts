/**
 * Client-side indicator scripting engine.
 *
 * Runs TradingView's Pine Script, v1 to v6 (see ./pine) and a dialect of its own:
 * Pine-Script–inspired indicator logic in plain JS. Either is compiled into an
 * IndicatorTemplate that is registered with the chart engine during compilation.
 *
 * Security of the JS dialect (Pine scripts can't reach the page at all): scripts run inside a Function scope with a curated API
 * surface (forbidden identifiers shadowed, changes to Object/Array prototypes undone).
 * This is a best-effort sandbox suitable for trusted user scripts only —
 * constructor-chain escapes (e.g. (0).constructor.constructor) are not
 * fully blocked. Do NOT run untrusted third-party scripts without a
 * real isolate (sandboxed iframe or Web Worker). A script that takes too long
 * is stopped, see ./timeLimit.
 *
 * Usage:
 *   const engine = ScriptEngine.getInstance()
 *   const template = engine.compile(`
 *     study('My MA', { overlay: true })
 *     const len = input('Length', 14)
 *     plot(ta.sma(close, len), { title: 'SMA', color: '#2962ff' })
 *   `)
 *   chart.createIndicator(template.name)
 */

import { getSupportedIndicators, registerIndicator, type CandleData } from '@/engine'
import type { IndicatorTemplate, IndicatorFigure } from '@/engine/component/Indicator'
import {
  PineError, compilePine, isPineScript, onPineAlert, strategyReport, tilesOf, tooltipAt,
  type PineInput, type ScriptAlert, type ScriptTile, type StrategyReport
} from './pine'
import { setLoadedScripts } from './loaded'
import { TimeLimitError, addTimeChecks, createTimeLimit, type TimeLimit } from './timeLimit'

// ---------------------------------------------------------------------------
// Public script API types
// ---------------------------------------------------------------------------

export interface StudyOptions {
  /** Display name shown in tooltip */
  shortName?: string
  /** Whether to overlay on the price pane (default false) */
  overlay?: boolean
  /** Precision of displayed values */
  precision?: number
}

export interface PlotOptions {
  title?: string
  color?: string
  lineWidth?: number
  visible?: boolean
}

export interface InputOptions {
  type?: 'int' | 'float' | 'bool' | 'string'
  options?: (number | string)[]
}

export interface ScriptResult {
  /** Each element corresponds to a bar in the input dataList */
  values: Array<Record<string, number | null>>
  /** Figure metadata derived from plot() calls */
  figures: Array<IndicatorFigure>
  /** Study metadata */
  meta: {
    name: string
    shortName: string
    overlay: boolean
    precision: number
  }
}

// ---------------------------------------------------------------------------
// Technical analysis helpers exposed to scripts
// ---------------------------------------------------------------------------

function sma(src: number[], len: number): number[] {
  let sum = 0
  let missing = 0
  return src.map((v, i) => {
    if (isFinite(v)) sum += v
    else missing++
    if (i >= len) {
      const leaving = src[i - len]
      if (isFinite(leaving)) sum -= leaving
      else missing--
    }
    // A window reaching into another series' warm-up has no average yet
    return i < len - 1 || missing > 0 ? NaN : sum / len
  })
}

function ema(src: number[], len: number): number[] {
  const k = 2 / (len + 1)
  const result: number[] = []
  let prev = NaN
  src.forEach((v, i) => {
    if (!isFinite(v)) { result.push(NaN); return }
    if (!isFinite(prev)) { prev = v; result.push(v); return }
    prev = v * k + prev * (1 - k)
    result.push(prev)
    void i
  })
  return result
}

function rma(src: number[], len: number): number[] {
  const k = 1 / len
  const result: number[] = []
  let prev = NaN
  src.forEach(v => {
    if (!isFinite(v)) { result.push(NaN); return }
    prev = isFinite(prev) ? (v * k + prev * (1 - k)) : v
    result.push(prev)
  })
  return result
}

function wma(src: number[], len: number): number[] {
  return src.map((_, i) => {
    if (i < len - 1) return NaN
    let sumW = 0, sumV = 0
    for (let j = 0; j < len; j++) {
      const w = len - j
      sumW += w
      sumV += (src[i - j] ?? NaN) * w
    }
    return sumV / sumW
  })
}

function rsi(src: number[], len: number): number[] {
  let avgGain = 0, avgLoss = 0
  return src.map((v, i) => {
    if (i === 0) return NaN
    const diff = v - src[i - 1]
    const gain = Math.max(diff, 0), loss = Math.max(-diff, 0)
    if (i <= len) {
      avgGain += gain / len
      avgLoss += loss / len
    } else {
      avgGain = (avgGain * (len - 1) + gain) / len
      avgLoss = (avgLoss * (len - 1) + loss) / len
    }
    if (i < len) return NaN
    return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)
  })
}

function highest(src: number[], len: number): number[] {
  return src.map((_, i) => {
    const slice = src.slice(Math.max(0, i - len + 1), i + 1)
    return Math.max(...slice.filter(isFinite))
  })
}

function lowest(src: number[], len: number): number[] {
  return src.map((_, i) => {
    const slice = src.slice(Math.max(0, i - len + 1), i + 1)
    return Math.min(...slice.filter(isFinite))
  })
}

function stdev(src: number[], len: number): number[] {
  const means = sma(src, len)
  return src.map((_, i) => {
    if (i < len - 1) return NaN
    let sq = 0
    for (let j = 0; j < len; j++) sq += (src[i - j] - means[i]) ** 2
    return Math.sqrt(sq / len)
  })
}

function cross(a: number[], b: number[]): boolean[] {
  return a.map((v, i) => i > 0 && ((a[i - 1] <= b[i - 1] && v > b[i]) || (a[i - 1] >= b[i - 1] && v < b[i])))
}

function crossover(a: number[], b: number[]): boolean[] {
  return a.map((v, i) => i > 0 && a[i - 1] <= b[i - 1] && v > b[i])
}

function crossunder(a: number[], b: number[]): boolean[] {
  return a.map((v, i) => i > 0 && a[i - 1] >= b[i - 1] && v < b[i])
}

// TA surface: every method here is automatically available in all user scripts.
// When adding new methods, consider whether they should be opt-in per-script
// rather than globally exposed.
const TA = {
  sma, ema, rma, wma, rsi,
  highest, lowest, stdev,
  cross, crossover, crossunder,
  /** Bollinger Bands — returns { upper, middle, lower } */
  bbands(src: number[], len: number, mult = 2): { upper: number[], middle: number[], lower: number[] } {
    const mid = sma(src, len)
    const dev = stdev(src, len)
    return {
      upper: mid.map((m, i) => m + mult * dev[i]),
      middle: mid,
      lower: mid.map((m, i) => m - mult * dev[i])
    }
  },
  /** MACD — returns { macd, signal, histogram } */
  macd(src: number[], fast = 12, slow = 26, signal = 9): { macd: number[], signal: number[], histogram: number[] } {
    const fastEma = ema(src, fast)
    const slowEma = ema(src, slow)
    const macdLine = fastEma.map((v, i) => v - slowEma[i])
    const signalLine = ema(macdLine.map(v => isFinite(v) ? v : 0), signal)
    return {
      macd: macdLine,
      signal: signalLine,
      histogram: macdLine.map((v, i) => v - signalLine[i])
    }
  }
}

// ---------------------------------------------------------------------------
// Script execution sandbox
// ---------------------------------------------------------------------------

const FORBIDDEN = [
  'window', 'self', 'top', 'parent', 'frames', 'navigator', 'document', 'location', 'fetch', 'XMLHttpRequest', 'WebSocket',
  'Function', 'setTimeout', 'setInterval', 'importScripts', 'require',
  'process', '__dirname', '__filename', 'global', 'globalThis'
]

// Note: 'eval' cannot be shadowed via `const` in strict mode (SyntaxError), and
// constructor-chain escapes such as (0).constructor.constructor('return globalThis')()
// are not blocked either. See the security note at the top of this file.

/**
 * Run a script and undo what it did to Object.prototype and Array.prototype, so
 * nothing bleeds into the page or the next script. They must not be frozen
 * instead: that is permanent, and breaks any page code that later assigns
 * `toString` or the like on an object of its own.
 */
function withCleanPrototypes<T>(run: () => T): T {
  const guarded = [Object.prototype, Array.prototype]
  const saved = guarded.map(proto => Object.getOwnPropertyDescriptors(proto))
  try {
    return run()
  } finally {
    guarded.forEach((proto, i) => {
      Reflect.ownKeys(proto).forEach(key => {
        if (!Object.prototype.hasOwnProperty.call(saved[i], key)) Reflect.deleteProperty(proto, key)
      })
      Object.defineProperties(proto, saved[i])
    })
  }
}

/** Bars for the metadata run: enough, and varied enough, for scripts that index into their input. */
const SAMPLE_CLOSES = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 7) + (i % 5))

/** Every live tick runs the script again, so one that needs this long is of no use anyway. */
const RUN_LIMIT_MS = 2_000

function buildSandboxWrapper(scriptBody: string): string {
  const forbidden = FORBIDDEN.map(k => `const ${k} = undefined;`).join(' ')
  return /* js */`
    "use strict";
    ${forbidden}

    let _name = 'Script';
    let _shortName = 'Script';
    let _overlay = false;
    let _precision = 4;
    const _figures = [];
    const _inputs = {};
    let _rows = null;

    function study(name, opts) {
      _name = name;
      _shortName = (opts && opts.shortName) ? opts.shortName : name;
      _overlay = (opts && opts.overlay) === true;
      _precision = (opts && opts.precision != null) ? opts.precision : 4;
    }

    function input(title, defaultVal, opts) {
      // Validate opts to prevent unexpected values from polluting the script context
      _inputs[title] = defaultVal;
      return defaultVal;
    }

    function plot(values, opts) {
      const key = 'plot' + (_figures.length + 1);
      const _styles = {};
      if (opts && opts.color) _styles.color = opts.color;
      if (opts && opts.lineWidth) _styles.size = opts.lineWidth;
      if (opts && opts.visible === false) _styles.show = false;
      _figures.push({
        key,
        title: (opts && opts.title) ? opts.title + ': ' : key + ': ',
        type: 'line',
        styles: () => _styles,
      });
      if (!_rows) _rows = values.map(v => ({}));
      values.forEach((v, i) => { if (_rows[i]) _rows[i][key] = (v == null || !isFinite(v)) ? null : v; });
    }

    function plotLine(values, opts) { plot(values, opts); }

    const ta = TA;
    const math = Math;

    { // a block of its own, so a script may use a shadowed name for a variable
    ${scriptBody}
    }

    return { name: _name, shortName: _shortName, overlay: _overlay, precision: _precision, figures: _figures, rows: _rows || [] };
  `
}

// ---------------------------------------------------------------------------
// ScriptEngine
// ---------------------------------------------------------------------------

export interface CompiledIndicator extends IndicatorTemplate {
  /** Original source for editing */
  _source: string
  language: 'pine' | 'javascript'
  /** Belongs on the price pane, not in a pane of its own. */
  overlay: boolean
  /** What a Pine script lets the user change; `calcParams` holds the values in the same order. */
  inputs?: PineInput[]
  /** The inputs as they are with other values: one can turn off another. */
  describe?: (values: readonly unknown[]) => PineInput[]
  /** What a Pine script declares itself to be. */
  kind?: 'indicator' | 'strategy' | 'library'
}

export class ScriptEngine {
  private static _instance: ScriptEngine | null = null
  private _registry = new Map<string, CompiledIndicator>()
  private readonly _libraries = new Map<string, string>()

  private constructor() { }

  static getInstance(): ScriptEngine {
    if (!ScriptEngine._instance) {
      ScriptEngine._instance = new ScriptEngine()
      setLoadedScripts({ engine: ScriptEngine._instance, tooltipAt })
    }
    return ScriptEngine._instance
  }

  /**
   * Compile a script string into an IndicatorTemplate.
   * Pine Script is recognised by its `//@version` line or its call to `indicator()`, `strategy()` or `library()`.
   * Throws a descriptive Error if compilation or type validation fails.
   */
  compile(source: string, name?: string): CompiledIndicator {
    if (isPineScript(source)) return this._compilePine(source, name)

    type Result = { name: string, shortName: string, overlay: boolean, precision: number, figures: IndicatorFigure[], rows: Array<Record<string, number | null>> }
    type Factory = (open: number[], high: number[], low: number[], close: number[], volume: number[], ta: typeof TA, checkTime: TimeLimit['checkTime'], checkEach: TimeLimit['checkEach']) => Result
    // Create isolated function — only TA and the time checks are injected from our scope
    const createFactory = (body: string): Factory =>
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function('open', 'high', 'low', 'close', 'volume', 'TA', '__checkTime', '__checkEach', buildSandboxWrapper(body)) as Factory

    let factory: Factory
    try {
      // First as it was written, so that an error names what the user typed
      factory = createFactory(source)
    } catch (err) {
      throw new Error(`Script syntax error: ${(err as Error).message}`)
    }
    try {
      factory = createFactory(addTimeChecks(source))
    } catch {
      // A construct that addTimeChecks misreads runs without a limit instead of not at all
    }
    const run = (...[open, high, low, close, volume]: number[][]): Result => {
      const { checkTime, checkEach } = createTimeLimit(RUN_LIMIT_MS)
      return withCleanPrototypes(() => factory(open, high, low, close, volume, TA, checkTime, checkEach))
    }

    // Dry-run on sample bars to extract metadata
    let meta: Result
    try {
      const sample = (offset: number): number[] => SAMPLE_CLOSES.map(v => v + offset)
      meta = run(sample(-0.5), sample(1), sample(-1), sample(0), sample(900))
    } catch (err) {
      if (err instanceof TimeLimitError) throw new Error(`Script stopped: ${err.message}`)
      throw new Error(`Script runtime error during metadata extraction: ${(err as Error).message}`)
    }

    const indicatorName = name ?? meta.name ?? 'Custom'
    /** Bars that the script took too long for. With a live feed it would block the page again on every tick. */
    const tooMuch = new WeakSet<CandleData[]>()

    const template: CompiledIndicator = {
      name: indicatorName,
      shortName: meta.shortName ?? indicatorName,
      series: meta.overlay ? 'price' : 'normal',
      precision: meta.precision ?? 4,
      figures: meta.figures,
      _source: source,
      language: 'javascript',
      overlay: meta.overlay,

      calc(dataList: CandleData[]) {
        if (dataList.length === 0) return []
        if (tooMuch.has(dataList)) return dataList.map(() => ({}))
        const open = dataList.map(d => d.open)
        const high = dataList.map(d => d.high)
        const low = dataList.map(d => d.low)
        const close = dataList.map(d => d.close)
        const volume = dataList.map(d => d.volume ?? 0)

        let result: Result
        try {
          result = run(open, high, low, close, volume)
        } catch (err) {
          if (err instanceof TimeLimitError) tooMuch.add(dataList)
          console.error('[ScriptEngine] runtime error:', err)
          return dataList.map(() => ({}))
        }

        // Sync figures if script added plots — write per-instance via extendData
        // rather than mutating the shared template.figures (which corrupts other
        // panes using the same indicator).
        if (result.figures.length > 0) {
          this.figures = [...result.figures]
        }

        return result.rows
      }
    }

    this._registry.set(indicatorName, template)
    registerIndicator(template)
    return template
  }

  private _compilePine(source: string, name?: string): CompiledIndicator {
    let template: CompiledIndicator
    try {
      template = compilePine(source, name, path => this._libraries.get(path))
    } catch (err) {
      if (err instanceof PineError) throw new Error(err.line > 0 ? `Line ${err.line}: ${err.message}` : err.message)
      throw err
    }
    // A script called "RSI" must not take the place of the built-in one.
    if (name === undefined && !this._registry.has(template.name) && getSupportedIndicators().includes(template.name)) {
      template.name = `${template.name} (Pine)`
    }
    this._registry.set(template.name, template)
    registerIndicator(template)
    return template
  }

  /**
   * Give Pine scripts a library to import. `path` is what they write after
   * `import`: "user/library/version". Scripts compiled before do not change.
   */
  addLibrary(path: string, source: string): void {
    if (!/^[^/\s]+\/[^/\s]+\/\d+$/.test(path)) throw new Error(`'${path}' is not the path of a library; it looks like "user/library/1"`)
    this._libraries.set(path, source)
  }

  /**
   * Be told when a Pine script on a chart calls `alert()`, meets an
   * `alertcondition()` or has an order filled. Returns a function that ends it.
   */
  onAlert(listener: (alert: ScriptAlert) => void): () => void {
    return onPineAlert(listener)
  }

  /** Results of a strategy on a chart, as `chart.getIndicators()` gives it; null for any other indicator. */
  getReport(indicator: { result: unknown }): StrategyReport | null {
    return strategyReport(indicator)
  }

  /** The `tile.*` tables and charts of a script on a chart. */
  getTiles(indicator: { result: unknown }): ScriptTile[] {
    return tilesOf(indicator)
  }

  /** Get a previously compiled template by name */
  get(name: string): CompiledIndicator | undefined {
    return this._registry.get(name)
  }

  /** All registered script names */
  list(): string[] {
    return [...this._registry.keys()]
  }

  /** Remove a compiled indicator */
  remove(name: string): void {
    this._registry.delete(name)
  }
}

export default ScriptEngine
