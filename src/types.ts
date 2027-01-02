import type React from 'react'
import type { CandleData, Styles, DeepPartial, Nullable } from '@/engine'
import type { Chart, DomPosition } from '@/engine'
import type { PaneOptions } from '@/engine'
import type { ActionType } from '@/engine'
import type { IndicatorSeries, Indicator } from '@/engine'
import type { OverlayMode, OverlayTemplate, OverlayCreate } from '@/engine'
import type { Coordinate, Bounding } from '@/engine'
import type { LineAttrs, PolygonAttrs, TextAttrs, CircleAttrs } from '@/engine'
import type { TooltipFeatureStyle, LineType, PolygonType, TooltipShowRule, TooltipShowType, FeatureType, TooltipFeaturePosition, CandleType, CandleTooltipRectPosition } from '@/engine'
import type { DataLoader, DataLoadType, DataLoaderGetBarsParams, DataLoaderSubscribeBarParams } from '@/engine'
import type { HistoryCacheOptions } from '@/datafeed/HistoryCache'
import type { FormatDateType, ZoomAnchor } from '@/engine'

export type { CandleData, Styles, DeepPartial, Nullable }
export type { Chart, DomPosition }
export type { PaneOptions }
export type { ActionType }
export type { IndicatorSeries, Indicator }
export type { OverlayMode, OverlayTemplate, OverlayCreate }
export type { Coordinate, Bounding }
export type { LineAttrs, PolygonAttrs, TextAttrs, CircleAttrs }
export type { TooltipFeatureStyle, LineType, PolygonType, TooltipShowRule, TooltipShowType, FeatureType, TooltipFeaturePosition, CandleType, CandleTooltipRectPosition }
export type { DataLoader, DataLoadType, DataLoaderGetBarsParams, DataLoaderSubscribeBarParams }
export type { FormatDateType, ZoomAnchor }

// ---------------------------------------------------------------------------
// Financial primitive brands — never mix raw numbers across domains
// ---------------------------------------------------------------------------
export type Price = number & { readonly _brand: 'Price' }
export type Volume = number & { readonly _brand: 'Volume' }
export type Timestamp = number & { readonly _brand: 'Timestamp' }

// ---------------------------------------------------------------------------
// Indicator definition — supports named defaults with calc params
// ---------------------------------------------------------------------------
export interface IndicatorDef {
  name: string
  /** Numbers for the built-in indicators; the inputs of a Pine script can be of any type. */
  calcParams?: Array<number | string | boolean>
}

// ---------------------------------------------------------------------------
// Template literal types for domain encoding
// ---------------------------------------------------------------------------
/** Human-readable timeframe label, e.g. "1m", "4H", "1D" */
export type TimeframeText = `${number}${'m' | 'h' | 'H' | 'd' | 'D' | 'w' | 'W' | 'M' | 'Y'}`

/** Canonical timespan identifiers — aligned with engine PeriodType */
export type Timespan = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year'

// ---------------------------------------------------------------------------
// Core domain types
// ---------------------------------------------------------------------------
export interface SymbolInfo {
  ticker: string
  name?: string
  shortName?: string
  exchange?: string
  market?: string
  pricePrecision?: number
  volumePrecision?: number
  priceCurrency?: string
  type?: string
  logo?: string
  /**
   * IANA time zone of the exchange, such as 'America/New_York'. A trading day
   * starts at its midnight, e.g. for VWAP. Default: UTC.
   */
  timezone?: string
  /**
   * When the market trades, in its time zone: '0930-1600', '0900-1130,1230-1500:23456' (days
   * 1 to 7 from Sunday on, Monday to Friday without them) or '24x7'. A session past midnight,
   * such as '1700-1700', belongs to the day it ends on. Pine scripts take the start and end of
   * days and bars from it. Default: every day from midnight to midnight.
   */
  session?: string
  /**
   * Days with other hours than `session` gives them, such as half days: { '2026-11-27': '0930-1300' }.
   * Days without any trading need not be listed.
   */
  sessionCorrections?: Record<string, string>
  /** The regular hours, when `session` and the bars also cover the time before and after them. */
  regularSession?: string
  /** Smallest step of the price, when it is not one unit of the last decimal: 0.25 for many futures. */
  minTick?: number
  /** Smallest quantity that can be traded, such as 0.001. Strategies round their orders down to it. */
  minContract?: number
  /** What a contract makes when the price rises by 1, in `priceCurrency`. Default: 1. */
  pointValue?: number
  [key: string]: unknown
}

export interface Period {
  multiplier: number
  /** Canonical timespan — maps directly to engine PeriodType */
  timespan: Timespan
  text: string
}

export type DatafeedSubscribeCallback = (data: CandleData) => void

export interface Datafeed {
  searchSymbols(search?: string): Promise<SymbolInfo[]>
  getHistoryData(symbol: SymbolInfo, period: Period, from: number, to: number): Promise<CandleData[]>
  /**
   * Start live bars. Call `onReconnect` when the connection is back after it was
   * lost: the chart then loads the bars that it missed from `getHistoryData`.
   */
  subscribe(symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, onReconnect?: () => void): void
  unsubscribe(symbol: SymbolInfo, period: Period): void
}

export interface AstroneumOptions {
  styles?: DeepPartial<Styles>
  watermark?: string | Node
  theme?: string
  /** Language, `'en-US'` by default. The texts of the built-in languages are loaded when they are needed. */
  locale?: string
  drawingBarVisible?: boolean
  symbol: SymbolInfo
  period: Period
  periods?: Period[]
  timezone?: string
  mainIndicators?: IndicatorDef[]
  subIndicators?: string[]
  plugins?: ChartPlugin[]
  datafeed: Datafeed
  /** Inline styles applied to the root `.astroneum` container element. */
  style?: React.CSSProperties
  /** Additional class names applied to the root `.astroneum` container element. */
  className?: string
  /**
   * Make the chart canvas focusable + emit an `aria-live` summary of the
   * crosshair OHLCV. Off by default to avoid surprising existing apps.
   * When `true`, the chart container gets `tabindex=0`, `role="img"`,
   * and an `aria-label` describing the current symbol. Cursor moves
   * announce OHLCV through a visually-hidden polite live region.
   */
  accessible?: boolean
  /**
   * Optional ARIA label override for the chart canvas. Only used when
   * `accessible` is true. Defaults to a string built from the symbol
   * ticker and current period.
   */
  ariaLabel?: string
  /**
   * Bar rendering style. Defaults to 'candle' (standard candlesticks).
   * 'heikin_ashi' transforms OHLC data with the Heikin-Ashi formula
   * before rendering — no datafeed changes required.
   */
  barStyle?: 'candle' | 'heikin_ashi'
  /**
   * Price axis scale mode. Defaults to 'linear' (absolute price).
   * 'log' uses logarithmic scale (useful for long-term charts).
   * 'percent' shows percentage change from the first visible bar.
   */
  priceScale?: 'linear' | 'log' | 'percent'
  /**
   * Cache loaded history in the browser's Origin Private File System, per
   * symbol and period. Reloads then fetch only the newest bars, and when the
   * datafeed is unreachable the chart still shows the cached bars. Off by
   * default; read once at mount. Silently disabled where OPFS is unavailable
   * or not writable (e.g. private browsing, Safari before 26).
   */
  historyCache?: boolean | HistoryCacheOptions
  /**
   * How many bars Pine scripts calculate at least. Default: 5000. Bars that the
   * chart has not loaded are requested from the datafeed once for all scripts, and only if there is one.
   * With 0, scripts calculate the bars on the chart. Read once at mount.
   */
  scriptBars?: number
}

/**
 * Serialised chart state — drawings, indicators, and the user-facing
 * surface settings (theme, locale, timezone, symbol, period, styles).
 *
 * The shape is intentionally simple JSON so it can be persisted to
 * `localStorage`, a URL, or a backend. The `version` field lets the
 * library evolve the format without breaking older payloads.
 */
export interface SerializedChartState {
  version: 1
  theme: string
  locale: string
  timezone: string
  symbol: SymbolInfo
  period: Period
  styles: DeepPartial<Styles>
  mainIndicators: IndicatorDef[]
  subIndicators: string[]
  /** Parameters of the sub-indicators by name. Missing in states saved by older versions. */
  subIndicatorParams?: Record<string, NonNullable<IndicatorDef['calcParams']>>
  overlays: Array<{
    name: string
    points?: ReadonlyArray<{ timestamp?: number; value?: number; dataIndex?: number }>
    styles?: unknown
    lock?: boolean
    visible?: boolean
    groupId?: string
    extendData?: unknown
    mode?: OverlayMode
  }>
}

export interface AstroneumHandle {
  setTheme(theme: string): void
  getTheme(): string
  setStyles(styles: DeepPartial<Styles>): void
  getStyles(): Styles
  setLocale(locale: string): void
  getLocale(): string
  setTimezone(timezone: string): void
  getTimezone(): string
  setSymbol(symbol: SymbolInfo): void
  getSymbol(): SymbolInfo
  setPeriod(period: Period): void
  getPeriod(): Period
  getDataListLength(): number
  getLastDataTimestamp(): number | null
  /** The indicators on the chart with their calculated values, e.g. for `ScriptEngine.getReport()`. */
  getIndicators(filter?: { name?: string; paneId?: string }): Indicator[]
  /**
   * Capture the chart's current user-visible state as a JSON-safe object.
   * Includes theme, locale, timezone, symbol, period, styles, indicators,
   * and drawing overlays. Pair with `loadState()` to restore.
   */
  serializeState(): SerializedChartState
  /**
   * Restore a previously-captured state. Best-effort: missing or unknown
   * indicator / overlay names are silently skipped, matching the engine's
   * behaviour for unregistered names.
   */
  loadState(state: SerializedChartState): void
  /**
   * Subscribe to crosshair moves. Returns an unsubscribe function.
   * Callback receives the crosshair data (or null when it leaves the chart).
   * Returns a Coordinate-like object with the timestamp + price at cursor.
   */
  onCrosshairMove(callback: (data: unknown) => void): () => void
  /**
   * Programmatically set the crosshair position on this chart.
   * Used internally by MultiChartLayout for crosshair sync.
   */
  setCrosshair(data: unknown): void
  /** Lock or unlock ALL drawing overlays at once. */
  lockAllDrawings(locked: boolean): void
}

// ---------------------------------------------------------------------------
// Viewport — represents the currently visible region of the chart canvas.
// Used for coordinate-space transforms and indicator custom renderers.
// ---------------------------------------------------------------------------
export interface Viewport {
  /** Minimum (bottom) visible price in canvas coordinates. */
  priceMin: Price
  /** Maximum (top) visible price in canvas coordinates. */
  priceMax: Price
  /** Earliest visible candle timestamp (ms). */
  timeMin: Timestamp
  /** Latest visible candle timestamp (ms). */
  timeMax: Timestamp
  /**
   * Data index at the left edge of the canvas. Fractional, and outside of the
   * data when there is empty space. The centre of bar `i` is at
   * `(i - barFrom) / (barTo - barFrom) * width`.
   */
  barFrom: number
  /** Data index at the right edge of the canvas, see `barFrom`. */
  barTo: number
  /** Size of the drawing area [width, height], the unit of all positions. */
  resolution: readonly [width: number, height: number]
}

// ---------------------------------------------------------------------------
// IndicatorPlugin — implement to register a custom typed indicator.
// Choose render method based on point count:
//   render2D   → suitable for < 10k points (Canvas 2D API)
//   renderGL   → required for 100k+ points or sub-pixel smooth lines (WebGL2)
// ---------------------------------------------------------------------------
export interface IndicatorPlugin<TOutput> {
  /** Unique registry name — used as the indicator identifier in the engine. */
  name: string
  /** Short display name shown in the chart legend. */
  shortName?: string
  /** Default calculation parameters (can be overridden by the user). */
  calcParams?: number[]
  /**
   * Pure calculation function. Must NOT mutate `data`.
   * Called on every data update; keep it fast (O(n) or better).
   * Return a promise when the values have to be downloaded first.
   */
  calc(data: CandleData[], params: number[]): TOutput[] | Promise<TOutput[]>
  /**
   * Set to `false` when `calc` does not return one entry per bar, such as the
   * rows of a volume profile. Its values then stay out of the legend and do not
   * stretch the price scale; only the render hook shows them. Default: `true`.
   */
  perBar?: boolean
  /** Canvas 2D renderer — for lightweight overlays and small datasets. */
  render2D?(ctx: CanvasRenderingContext2D, output: TOutput[], viewport: Viewport): void
  /**
   * WebGL2 renderer — for high-density or GPU-accelerated rendering.
   * Astroneum reuses a stable per-indicator vbo and falls back to render2D when WebGL2 is unavailable.
   */
  renderGL?(gl: WebGL2RenderingContext, output: TOutput[], viewport: Viewport, vbo: WebGLBuffer): void
}

// ---------------------------------------------------------------------------
// Chart plugin lifecycle hooks
// ---------------------------------------------------------------------------
export interface ChartPluginContext {
  /** The chart instance mounted by Astroneum. */
  chart: Chart
  /** Register a typed indicator plugin at runtime. */
  registerIndicatorPlugin: (plugin: IndicatorPlugin<unknown>) => void
  /** Batch register typed indicator plugins at runtime. */
  registerIndicatorPlugins: (plugins: ReadonlyArray<IndicatorPlugin<unknown>>) => void
}

export interface ChartPlugin {
  /** Optional plugin label for diagnostics and debugging. */
  name?: string
  /** Indicator plugins to register before this chart starts creating indicators. */
  indicators?: ReadonlyArray<IndicatorPlugin<unknown>>
  /** Optional lifecycle hook called once after the chart is initialized. */
  onInit?: (context: ChartPluginContext) => void | (() => void)
}

// ---------------------------------------------------------------------------
// ChartEventMap — full set of events emitted by the chart.
// Use with EventBus<ChartEventMap> for type-safe subscriptions.
// ---------------------------------------------------------------------------
export interface ChartEventMap {
  /** Fired when the active symbol changes. */
  'symbol-change': SymbolInfo
  /** Fired when the active period / timeframe changes. */
  'period-change': Period
  /** Fired on every crosshair move; null when the crosshair leaves the chart. */
  'crosshair-move': Coordinate | null
  /** Fired when the user zooms the chart. */
  'zoom': { scale: number; anchor: ZoomAnchor }
  /** Fired when a historical data batch is loaded. */
  'data-load': { type: 'init' | 'forward' | 'backward'; count: number }
  /** Fired when a real-time tick arrives from the datafeed subscription. */
  'tick': CandleData
  /** Fired when the user starts drawing an overlay (value = overlay type name). */
  'drawing-start': string
  /** Fired when the user finishes drawing (value = overlay id). */
  'drawing-end': string
  /** Fired when the active theme changes (value = theme name). */
  'theme-change': string
}
