// Exports only. package.json promises that the entries do nothing when they are
// imported, so bundlers leave out whatever an app doesn't use, such as the script
// engine, and would leave out work done here as well.

export {
  registerIndicator,
  getSupportedIndicators,
  registerOverlay,
  getSupportedOverlays,
  registerXAxis,
  registerYAxis
} from './engine'

export { default as DefaultDatafeed } from './datafeed'
export { WebSocketDatafeed } from './datafeed/WebSocketDatafeed'
export { default as AstroneumChart } from './chart'
export { default as MultiChartLayout } from './chart/MultiChartLayout'
export { default as BarReplay } from './chart/BarReplay'
export { default as AlertManager } from './chart/AlertManager'
export { default as ScriptEngine } from './scripting/ScriptEngine'
export { default as WatchlistManager } from './chart/WatchlistManager'
export { default as PortfolioTracker } from './chart/PortfolioTracker'
export { default as PerformanceMode } from './chart/PerformanceMode'

export { load as loadLocales, loadLocale, BUILTIN_LOCALES } from './i18n'

export {
  createIndicatorTemplateFromPlugin,
  registerIndicatorPlugin,
  registerIndicatorPlugins
} from './plugin'
export {
  DATAFEED_ERROR_EVENT,
  STANDARD_CRYPTO_SYMBOLS,
  BinanceAdapter,
  BitgetAdapter,
  OkxAdapter,
  StandardCryptoDatafeed,
  createStandardCryptoDatafeed
} from './datafeed/StandardCryptoDatafeed'

export { asPrice, asVolume, asTimestamp, rafCoalesce, rafMergeTick, deepSet, deepClone } from './utils'
export { TickAnimator } from './engine/common/TickAnimator'
export { clearHistoryCache } from './datafeed/BarStore'
export { configureIndicatorWorkers } from './engine/workers/indicatorOffload'
export type { IndicatorWorkerOptions } from './engine/workers/indicatorOffload'
export type { HistoryCacheOptions } from './datafeed/HistoryCache'

export type {
  Datafeed, SymbolInfo, Period, DatafeedSubscribeCallback, AstroneumOptions, AstroneumHandle, CandleData,
  ChartPlugin, ChartPluginContext, SerializedChartState
} from './types'
export type { Viewport, IndicatorPlugin, ChartEventMap, Price, Volume, Timestamp } from './types'
// Note: CSS is shipped as a separate artifact (`astroneum/style.css`) built from
// src/styles/index.scss. It is intentionally NOT side-imported from the JS entry
// so the bundle stays style-free for consumers that import the CSS themselves.
export type { TickAnimatorOptions } from './engine/common/TickAnimator'
export type { WebSocketDatafeedOptions } from './datafeed/WebSocketDatafeed'
export type {
  CryptoSymbolInfo,
  DatafeedErrorDetail,
  DatafeedErrorType,
  ExchangeAdapter,
  StandardCryptoDatafeedOptions,
} from './datafeed/StandardCryptoDatafeed'

export type { MultiChartCount, MultiChartSlot, MultiChartLayoutOptions } from './chart/MultiChartLayout'
export type { BarReplayOptions, BarReplayState } from './chart/BarReplay'
export type { Alert, AlertCondition, AlertStatus, AlertFrequency, AlertCreate, AlertCheckInput, AlertTriggeredCallback } from './chart/AlertManager'
export type { CompiledIndicator, StudyOptions, PlotOptions, InputOptions } from './scripting/ScriptEngine'
export type {
  PineInput, PineInputType, ScriptAlert, ScriptTable, ScriptTableCell, ScriptTile, ScriptTileChart,
  StrategyReport, StrategyTrade, TileFormat, TradeStats
} from './scripting/pine'
export type { Watchlist, WatchSymbol } from './chart/WatchlistManager'
export type { Position, PositionSide, PnLResult } from './chart/PortfolioTracker'
export type { Bar as PerformanceBar } from './chart/PerformanceMode'
export { heikinAshi } from './chart/PerformanceMode'

export * from './entries/tools'
