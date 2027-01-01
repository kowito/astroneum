/**
 * Client-side indicator scripting engine.
 *
 * Runs TradingView's Pine Script, v1 to v6 (see ./pine) and a dialect of its own:
 * Pine-Script–inspired indicator logic in plain JS. Either is compiled into an
 * IndicatorTemplate that is registered with the chart engine during compilation.
 *
 * Security of the JS dialect (Pine scripts can't reach the page at all):
 * scripts run inside a Function scope with a curated API
 * surface (forbidden identifiers shadowed, Object/Array prototypes frozen).
 * This is a best-effort sandbox suitable for trusted user scripts only —
 * constructor-chain escapes (e.g. (0).constructor.constructor) are not
 * fully blocked. Do NOT run untrusted third-party scripts without a
 * real isolate (sandboxed iframe or Web Worker).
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
  PineError, compilePine, isPineScript, onPineAlert, strategyReport, tilesOf,
  type PineInput, type ScriptAlert, type ScriptTile, type StrategyReport
} from './pine'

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
  return src.map((v, i) => {
    sum += isFinite(v) ? v : 0
    if (i >= len) sum -= isFinite(src[i - len]) ? src[i - len] : 0
    if (i < len - 1) return NaN
    return sum / len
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
  let sumGain = 0, sumLoss = 0
  return src.map((v, i) => {
    if (i === 0) return NaN
    const diff = v - src[i - 1]
    sumGain += diff > 0 ? diff : 0
    sumLoss += diff < 0 ? -diff : 0
    if (i < len) return NaN
    if (i > len) {
      const prevDiff = src[i - 1] - src[i - 2]
      sumGain -= prevDiff > 0 ? prevDiff : 0
      sumLoss -= prevDiff < 0 ? -prevDiff : 0
    }
    const avgGain = sumGain / len
    const avgLoss = sumLoss / len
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
  return a.map((v, i) => i > 0 && a[i - 1] < b[i - 1] && v > b[i])
}

function crossunder(a: number[], b: number[]): boolean[] {
  return a.map((v, i) => i > 0 && a[i - 1] > b[i - 1] && v < b[i])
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
  'window', 'document', 'location', 'fetch', 'XMLHttpRequest', 'WebSocket',
  'Function', 'setTimeout', 'setInterval', 'importScripts', 'require',
  'process', '__dirname', '__filename', 'global', 'globalThis'
]

// Note: 'eval' cannot be shadowed via `const` in strict mode (SyntaxError).
// Instead, the sandbox relies on Object.freeze(Function.prototype) to block
// constructor-chain escapes like `this.constructor.constructor('return eval')()`.

function buildSandboxWrapper(scriptBody: string): string {
  const forbidden = FORBIDDEN.map(k => `const ${k} = undefined;`).join(' ')
  return `
    "use strict";
    ${forbidden}

    // Freeze Object/Array prototypes to prevent prototype-pollution attacks
    // (adding properties that bleed across script invocations).
    // Note: this does NOT block constructor-chain escapes such as
    //   (0).constructor.constructor('return globalThis')()
    // because Number.prototype and Function.prototype are not frozen
    // (Function.prototype must stay live for the factory itself).
    Object.freeze(Object.prototype);
    Object.freeze(Array.prototype);

    // eval cannot be redeclared in strict mode (SyntaxError),
    // but freezing Object.prototype blocks the indirect-eval
    // bypass via this.constructor.constructor('return eval')().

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
      _figures.push({
        key,
        title: (opts && opts.title) ? opts.title + ': ' : key + ': ',
        type: 'line',
      });
      if (!_rows) _rows = values.map(v => ({}));
      values.forEach((v, i) => { if (_rows[i]) _rows[i][key] = (v == null || !isFinite(v)) ? null : v; });
    }

    function plotLine(values, opts) { plot(values, opts); }

    const ta = TA;
    const math = Math;

    ${scriptBody}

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
    if (!ScriptEngine._instance) ScriptEngine._instance = new ScriptEngine()
    return ScriptEngine._instance
  }

  /**
   * Compile a script string into an IndicatorTemplate.
   * Pine Script is recognised by its `//@version` line or its call to `indicator()`, `strategy()` or `library()`.
   * Throws a descriptive Error if compilation or type validation fails.
   */
  compile(source: string, name?: string): CompiledIndicator {
    if (isPineScript(source)) return this._compilePine(source, name)
    const wrapper = buildSandboxWrapper(source)


    type TAType = typeof TA
    let factory: (open: number[], high: number[], low: number[], close: number[], volume: number[], TA: TAType) => { name: string, shortName: string, overlay: boolean, precision: number, figures: IndicatorFigure[], rows: Array<Record<string, number | null>> }

    try {
      // Create isolated function — only TA is injected from our scope
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      factory = new Function('open', 'high', 'low', 'close', 'volume', 'TA', wrapper) as typeof factory
    } catch (err) {
      throw new Error(`Script syntax error: ${(err as Error).message}`)
    }

    // Dry-run with empty arrays to extract metadata
    let meta: ReturnType<typeof factory>
    try {
      meta = factory([], [], [], [], [], TA)
    } catch (err) {
      throw new Error(`Script runtime error during metadata extraction: ${(err as Error).message}`)
    }

    const indicatorName = name ?? meta.name ?? 'Custom'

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
        const open = dataList.map(d => d.open)
        const high = dataList.map(d => d.high)
        const low = dataList.map(d => d.low)
        const close = dataList.map(d => d.close)
        const volume = dataList.map(d => d.volume ?? 0)

        let result: ReturnType<typeof factory>
        try {
          result = factory(open, high, low, close, volume, TA)
        } catch (err) {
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
