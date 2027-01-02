# API Reference

## Constructor

```typescript
<AstroneumChart ref={ref} {...options} />
```

### `AstroneumOptions`

| Property | Type | Required | Default | Description |
|---|---|---|---|---|
| `symbol` | `SymbolInfo` | ✓ | — | Symbol to display on load |
| `period` | `Period` | ✓ | — | Initial timeframe |
| `datafeed` | `Datafeed` | ✓ | — | Data source implementation |
| `theme` | `'light' \| 'dark' \| 'high-contrast'` | | `getSystemTheme()` | UI theme. Omit to auto-detect OS color scheme. |
| `locale` | `string` | | `'en-US'` | Language of the UI. The chart loads the built-in ones itself, see [Languages](#languages) |
| `timezone` | `string` | | `'Asia/Shanghai'` | IANA timezone identifier for the X-axis |
| `watermark` | `string \| Node` | | Astroneum logo SVG | Watermark rendered in the chart center; `""` for none |
| `styles` | `DeepPartial<Styles>` | | `{}` | Deep-partial engine style override |
| `drawingBarVisible` | `boolean` | | `true` | Whether the left-side drawing toolbar is shown |
| `periods` | `Period[]` | | `[1m,5m,15m,1H,2H,4H,D,W,M,Y]` | Timeframes available in the period bar |
| `mainIndicators` | `IndicatorDef[]` | | `[{ name: 'EMA', calcParams: [7,25,99] }]` | Indicators overlaid on the main candle pane |
| `subIndicators` | `string[]` | | `['VOL']` | Indicator names rendered in sub-panes below the chart. Changes after mount add/remove panes. Add `'LINE'` for a live close-price line chart pane |
| `plugins` | `ChartPlugin[]` | | `[]` | Plugins mounted with chart lifecycle hooks (`onInit` / disposer) |
| `historyCache` | `boolean \| { namespace?: string; maxBars?: number }` | | off | Cache loaded history per symbol and period in the browser's Origin Private File System, so reloads fetch only the newest bars and cached bars show when the datafeed is down. Read once at mount; silently off where OPFS isn't writable. `namespace` separates datafeeds that share tickers; `maxBars` (default 20 000) caps each series |
| `scriptBars` | `number` | | `5000` | How many bars Pine scripts calculate at least. Those that the chart has not loaded are requested with `getHistoryData()`, once for all scripts of the chart, and only if there is one. With `0`, scripts calculate the bars on the chart. Read once at mount. See [Pine Script](./pine-script.md#how-many-bars-a-script-calculates) |

---

## Instance methods

### `setTheme(theme)`
```typescript
setTheme(theme: 'light' | 'dark' | 'high-contrast'): void
```
Sets the UI theme. Updates both the `data-theme` attribute and the internal chart styles.

### `getTheme()`
```typescript
getTheme(): string
```
Returns the current theme name.

### `setStyles(styles)`
```typescript
setStyles(styles: DeepPartial<Styles>): void
```
Merges the given partial styles into the engine's current style tree.

### `getStyles()`
```typescript
getStyles(): Styles
```
Returns the full resolved engine style object.

### `setLocale(locale)`
```typescript
setLocale(locale: string): void
```
Switches the language. The chart loads the texts of a built-in language itself and keeps the previous language until they are there. Your own languages have to be registered with `loadLocales()`. See [Languages](#languages).

### `getLocale()`
```typescript
getLocale(): string
```
Returns the current locale key.

### `setTimezone(timezone)`
```typescript
setTimezone(timezone: string): void
```
Changes the IANA timezone used for the X-axis date labels.

### `getTimezone()`
```typescript
getTimezone(): string
```
Returns the current timezone.

### `setSymbol(symbol)`
```typescript
setSymbol(symbol: SymbolInfo): void
```
Loads a new symbol. Triggers a full data reload via the datafeed.

### `getSymbol()`
```typescript
getSymbol(): SymbolInfo
```
Returns the currently active `SymbolInfo`.

### `setPeriod(period)`
```typescript
setPeriod(period: Period): void
```
Switches the active timeframe. Triggers a full data reload.

### `getPeriod()`
```typescript
getPeriod(): Period
```
Returns the currently active `Period`.

### `getIndicators(filter?)`
```typescript
getIndicators(filter?: { name?: string; paneId?: string }): Indicator[]
```
Returns the indicators on the chart with their calculated values (`indicator.result`). `ScriptEngine.getReport()` and `getTiles()` take one of them.

### `serializeState()` / `loadState()`

```typescript
serializeState(): SerializedChartState
loadState(state: SerializedChartState): void
```

Capture and restore the chart's user-visible state — theme, locale,
timezone, symbol, period, styles, indicators, and drawing overlays —
as a JSON-safe object.

```ts
// save
localStorage.setItem('chart-state', JSON.stringify(chartRef.current!.serializeState()))

// restore on mount
const saved = localStorage.getItem('chart-state')
if (saved) chartRef.current!.loadState(JSON.parse(saved))
```

`loadState()` is a best-effort restore: missing or unknown indicator /
overlay names are silently skipped (matching the engine's behaviour for
unregistered names). The `version` field lets the format evolve without
breaking older payloads; payloads from a newer format than the current
library understands are ignored.

---

## Accessibility

`<AstroneumChart>` accepts an `accessible` prop (default `false`) that
opts the canvas into screen-reader and keyboard-focus support without
changing visuals:

- The container gets `tabindex=0`, `role="img"`, and an `aria-label`
  (defaults to `"<ticker> <period text> chart"`; override via the
  `ariaLabel` prop).
- A visually-hidden `aria-live="polite"` region announces OHLCV on
  crosshair changes, throttled to ~10 updates / second to avoid
  flooding screen-reader queues.

```tsx
<AstroneumChart
  symbol={{ ticker: 'BTC-USD' }}
  period={{ multiplier: 1, timespan: 'minute', text: '1m' }}
  datafeed={datafeed}
  accessible
  ariaLabel='Bitcoin / USD 1-minute candles'
/>
```

For users who require a high-contrast UI, set `theme="high-contrast"`
(or call `setTheme('high-contrast')`). The bundled theme uses a
black background, white text and axis lines, and yellow accents with
strong focus rings. The candles keep their colors, which you can change
with `styles`.

---

## Languages

Set the `locale` prop or call `setLocale()`. The chart loads the texts
itself: only `en-US` is part of the main entry, each of the other 17
built-in languages is a file of its own. Until that file is there, the
chart shows the language it had before, or English when it has just been
created. It also shows English, with a warning in the console, when the
file fails to load.

To have a language ready before the first chart appears, load it in
advance:

```ts
import { loadLocale, BUILTIN_LOCALES } from 'astroneum'

await loadLocale('ja-JP')

console.log(BUILTIN_LOCALES) // ['en-US', 'zh-CN', 'ja-JP', ...]
```

`loadLocale(key)` resolves with the dictionary on success, or `null`
when `key` is not a built-in locale. Concurrent calls for the same
locale are de-duplicated.

Register your own language, or your own texts for a built-in one, with
`loadLocales(key, dictionary)`. The dictionary replaces the built-in one;
texts that it lacks are shown in English.

---

## Subpath entry points

Optional features are reachable through dedicated subpath imports so a
consumer can pull in just what they need.

| Subpath | Exports |
| --- | --- |
| `astroneum/replay` | `BarReplay`, types `BarReplayOptions`, `BarReplayState` |
| `astroneum/multichart` | `MultiChartLayout`, types `MultiChartCount`, `MultiChartSlot`, `MultiChartLayoutOptions` |
| `astroneum/watchlist` | `WatchlistManager`, types `Watchlist`, `WatchSymbol` |
| `astroneum/portfolio` | `PortfolioTracker`, types `Position`, `PositionSide`, `PnLResult` |
| `astroneum/alerts` | `AlertManager`, full alert type surface |
| `astroneum/script` | `ScriptEngine`, types `CompiledIndicator`, `StudyOptions`, `PlotOptions`, `InputOptions` |
| `astroneum/datafeeds/polygon` | `DefaultDatafeed`, `WebSocketDatafeed`, `WebSocketDatafeedOptions` |
| `astroneum/datafeeds/crypto` | `createStandardCryptoDatafeed`, `StandardCryptoDatafeed`, `STANDARD_CRYPTO_SYMBOLS`, `DATAFEED_ERROR_EVENT`, `BinanceAdapter`, `BitgetAdapter`, `OkxAdapter`, plus types |
| `astroneum/datafeeds/webtransport` | `WebTransportDatafeed`, `BarsCodec`, type `WebTransportDatafeedOptions` — experimental, subpath only (see the [protocol](datafeed-guide.md#pattern-4-webtransport-experimental)) |

All listed symbols except the WebTransport ones also re-export from the root `astroneum` entry today,
but the root re-exports for these modules will be removed in **v1.0**
(planned for v1.0). Migrate to the subpath
import to be forward-compatible.

```ts
// recommended — forward-compatible with v1.0
import { BarReplay } from 'astroneum/replay'
import { createStandardCryptoDatafeed } from 'astroneum/datafeeds/crypto'

// legacy — works today, will be removed in v1.0
import { BarReplay, createStandardCryptoDatafeed } from 'astroneum'
```

---

## Performance options

### `configureIndicatorWorkers(options)`

```ts
configureIndicatorWorkers({ enabled: true, minBars?: number, maxWorkers?: number }): void
```

Runs full recomputes of the built-in `MA`, `EMA`, `RSI`, `BOLL`, `VOL` and
`MACD` indicators in Web Workers (default `min(hardwareConcurrency, 4)`) on
series of at least `minBars` bars (default 20 000). Ticks and new bars always
recompute only the changed bars of a built-in indicator, on the main thread,
whether or not this is enabled. Results are identical to the main-thread calculation. Off
by default; applies to every chart on the page. Workers are started from a
`blob:` URL — if your CSP has a `worker-src` that excludes `blob:`, full
recomputes stay on the main thread.

### `createTransformedDatafeed(datafeed, factory)`

```ts
createTransformedDatafeed(
  datafeed: Datafeed,
  factory: (history: CandleData[]) => (bars: CandleData[]) => CandleData[]
): Datafeed
```

Wraps a time-based datafeed so the chart shows a **derived series**: Heikin-Ashi
(`heikinAshi`), Renko (`generateRenko`), Range bars (`generateRangeBars`), or any
function from bars to bars. History and live ticks are both derived, so the series
keeps updating.

`factory` runs once per loaded series with the initial bars; use it to fix
parameters such as a brick size so the series does not repaint as ticks arrive.
Each tick re-derives the series and the chart receives only the newest bar
replaced or new bars appended. Older history can't be derived from a window, so
scrolling back past the loaded bars loads nothing. Renko and Range bars use
synthetic timestamps, so their time axis is not real time.

```tsx
const renko = createTransformedDatafeed(datafeed, history => {
  const brick = 2 * averageRange(history)
  return bars => generateRenko(bars, brick)
})
<AstroneumChart datafeed={renko} key="renko" … />
```

Mount the chart again (a different `key`) when you switch to another datafeed:
the chart reads its datafeed at mount.

### `clearHistoryCache(namespace?)`

```ts
clearHistoryCache(namespace?: string): Promise<void>
```

Deletes history stored by the `historyCache` prop — every namespace, or only
the given one.

---

## Exported utilities

### Brand cast helpers

```typescript
import { asPrice, asVolume, asTimestamp } from 'astroneum'

const p: Price = asPrice(100.50)
const v: Volume = asVolume(1_250_000)
const t: Timestamp = asTimestamp(Date.now())
```

These are type-safe cast functions. They assert that a plain `number` belongs to a specific financial domain without any runtime overhead.

### `rafCoalesce`

```typescript
import { rafCoalesce } from 'astroneum'

const dispatch = rafCoalesce((tick: CandleData) => chart.updateBar(tick))
webSocket.onmessage = e => dispatch(parse(e.data)) // safe to call 100×/s
```

Returns a dispatcher that schedules `fn` on the next `requestAnimationFrame`, coalescing rapid calls so only the **last** value is delivered per frame. Use this when you only care about the latest state (e.g. price display). For financial accuracy across bursts, use `rafMergeTick` instead.

### `rafMergeTick`

```typescript
import { rafMergeTick } from 'astroneum'

const dispatch = rafMergeTick(merged => callback(merged)) // the `subscribe` callback of your datafeed
webSocket.onmessage = e => dispatch(parseTick(e.data)) // safe to call 500×/s
```

OHLCV-aware frame coalescer for WebSocket burst handling. Merges all ticks arriving within the same `requestAnimationFrame` frame into one financially accurate bar:
- `open` = first tick
- `high` = max across ticks
- `low` = min across ticks
- `close` = last tick
- `volume` = sum across ticks

A tick with another `timestamp` starts a new bar; the bar before it is delivered first.

### `EventBus`

```typescript
import { EventBus } from 'astroneum'
import type { ChartEventMap } from 'astroneum'

const bus = new EventBus<ChartEventMap>()

bus.on('tick', (candle) => console.log(candle.close))
bus.emit('tick', bar)
bus.off('tick', handler)
```

Zero-dependency, type-safe synchronous event bus.

### `TickAnimator`

```typescript
import { TickAnimator } from 'astroneum'
import type { TickAnimatorOptions } from 'astroneum'

const options: TickAnimatorOptions = { duration: 120 } // ms
const animator = new TickAnimator(frame => callback(frame), options) // the `subscribe` callback of your datafeed

animator.feed(newTick)
animator.cancel()
```

Smooth ease-out cubic interpolation of the last bar's `close`/`high`/`low` over `duration` ms (default 120 ms). Zero allocations in the rAF loop.

### `RingBuffer`

```typescript
import { RingBuffer } from 'astroneum'

const buf = new RingBuffer<CandleData>(1000) // fixed capacity
buf.push(candle)
const arr = buf.toArray() // oldest → newest
```

Fixed-capacity O(1) circular buffer designed for streaming time-series data.

---

## Exported types

```typescript
import type {
  // Core
  AstroneumOptions,
  AstroneumHandle,
  SerializedChartState,
  Datafeed,
  SymbolInfo,
  Period,
  CandleData,
  DatafeedSubscribeCallback,

  // Branded primitives
  Price,
  Volume,
  Timestamp,

  // Indicator
  IndicatorDef,
  IndicatorPlugin,
  ChartPlugin,
  ChartPluginContext,

  // Events
  ChartEventMap,

  // Coordinate space
  Viewport,

  // Engine types
  Styles,
  DeepPartial,
  Coordinate,
  Bounding,

  // Utility types
  TickAnimatorOptions,
  TimeframeText,
  Timespan,

  // MultiChartLayout
  MultiChartCount,
  MultiChartSlot,
  MultiChartLayoutOptions,

  // BarReplay
  BarReplayOptions,
  BarReplayState,

  // Drawing templates
  OverlayStylePreset,
  DrawingStyleTemplate,

  // AlertManager
  Alert,
  AlertCondition,
  AlertStatus,
  AlertFrequency,
  AlertCreate,
  AlertCheckInput,
  AlertTriggeredCallback,

  // Format helpers
  FormatPriceOptions,
  DateFormatStyle,
  TimeFormatStyle,

  // ScriptEngine
  CompiledIndicator,
  StudyOptions,
  PlotOptions,
  InputOptions,

  // WatchlistManager
  Watchlist,
  WatchSymbol,

  // PortfolioTracker
  Position,
  PositionSide,
  PnLResult,

  // PerformanceMode
  PerformanceBar,
} from 'astroneum'
```

### `IndicatorDef`

```typescript
interface IndicatorDef {
  /** Registered indicator name, e.g. 'EMA', 'MA', 'RSI' */
  name: string
  /** Calculation parameters passed to the indicator engine */
  calcParams?: number[]
}
```

### `IndicatorPlugin<TOutput>`

```typescript
interface IndicatorPlugin<TOutput> {
  name: string
  shortName?: string
  calcParams?: number[]
  calc(data: CandleData[], params: number[]): TOutput[] | Promise<TOutput[]>
  perBar?: boolean // false: calc does not return one entry per bar
  render2D?(ctx: CanvasRenderingContext2D, output: TOutput[], viewport: Viewport): void
  renderGL?(gl: WebGL2RenderingContext, output: TOutput[], viewport: Viewport, vbo: WebGLBuffer): void
}
```

Implement this interface to register a custom typed indicator.  
Use `render2D` for lightweight overlays (< 10k points) and `renderGL` for high-density or GPU-accelerated rendering.
When `renderGL` is present, Astroneum executes it on a dedicated WebGL2 layer and reuses a per-indicator `vbo`.
If WebGL2 is unavailable, `render2D` is used as fallback when available.

### `registerIndicatorPlugin(plugin)`

```typescript
registerIndicatorPlugin<TOutput>(plugin: IndicatorPlugin<TOutput>): void
```

Adapts `IndicatorPlugin` to the engine `IndicatorTemplate` format and registers it.

### `registerIndicatorPlugins(plugins)`

```typescript
registerIndicatorPlugins(plugins: IndicatorPlugin<unknown>[]): void
```

Batch helper for registering multiple indicator plugins.

### `createIndicatorTemplateFromPlugin(plugin)`

```typescript
createIndicatorTemplateFromPlugin<TOutput>(plugin: IndicatorPlugin<TOutput>): IndicatorTemplate
```

Returns the converted engine template without registering it. Useful when you want manual control over registration.

### `ChartPlugin`

```typescript
interface ChartPlugin {
  name?: string
  indicators?: IndicatorPlugin<unknown>[]
  onInit?: (context: ChartPluginContext) => void | (() => void)
}
```

`indicators` are registered before chart indicator creation begins. `onInit` runs once after chart initialization and may return a disposer called during chart teardown.

### `ChartPluginContext`

```typescript
interface ChartPluginContext {
  chart: Chart
  registerIndicatorPlugin: (plugin: IndicatorPlugin<unknown>) => void
  registerIndicatorPlugins: (plugins: IndicatorPlugin<unknown>[]) => void
}
```

### `ChartEventMap`

```typescript
interface ChartEventMap {
  'symbol-change': SymbolInfo
  'period-change': Period
  'crosshair-move': Coordinate | null
  'zoom': { scale: number; anchor: ZoomAnchor }
  'data-load': { type: 'init' | 'forward' | 'backward'; count: number }
  'tick': CandleData
  'drawing-start': string
  'drawing-end': string
  'theme-change': string
}
```

### `Viewport`

```typescript
interface Viewport {
  priceMin: Price
  priceMax: Price
  timeMin: Timestamp
  timeMax: Timestamp
  barFrom: number // data index at the left edge, fractional
  barTo: number   // data index at the right edge, fractional
  resolution: readonly [width: number, height: number]
}
```

Represents the currently visible region of the chart canvas. Used for coordinate-space transforms in custom `IndicatorPlugin` renderers. The centre of bar `i` is at `(i - barFrom) / (barTo - barFrom) * width`.

---

## Additional exports

| Export | Description |
|---|---|
| `DefaultDatafeed` | Polygon.io REST + WebSocket datafeed |
| `MultiChartLayout` | Multi-chart layout manager |
| `BarReplay` | Historical bar replay engine |
| `DrawingTemplates` | Save/load drawing style templates |
| `AlertManager` | Price alerts. Open charts check those of their symbol; call `check()` for symbols without a chart |
| `ScriptEngine` | Runs [Pine Script](./pine-script.md) and JavaScript indicators (`compile()` auto-registers them) |
| `registerIndicator` | Register a raw engine `IndicatorTemplate` |
| `getSupportedIndicators` | List all registered indicator names |
| `registerOverlay` | Register a raw engine `OverlayTemplate` |
| `getSupportedOverlays` | List all registered overlay names |
| `registerXAxis` / `registerYAxis` | Register custom axis templates |
| `registerIndicatorPlugin` | Register a typed `IndicatorPlugin` via adapter |
| `registerIndicatorPlugins` | Batch register typed indicator plugins |
| `createIndicatorTemplateFromPlugin` | Convert `IndicatorPlugin` to engine template |
| `WatchlistManager` | Symbol watchlist with live prices |
| `PortfolioTracker` | Position tracking and P&L calculation |
| `PerformanceMode` | Reduced-render performance optimization |
| `createTransformedDatafeed` | Wrap a datafeed to serve a derived series (Heikin-Ashi, Renko, Range bars, …), live |
| `loadLocales` | Register UI locale strings |
| `formatPrice` | Format a price number using symbol precision |
| `formatVolume` | Format a volume number |
| `formatPercent` | Format a percentage value |
| `formatDate` / `formatTime` / `formatDateTime` | Date/time formatting helpers |
| `formatDuration` | Format a duration in milliseconds as human-readable text |
| `formatPeriod` | Format a `Period` as a human-readable string (e.g. `'1H'`) |
| `detectPricePrecision` | Auto-detect decimal precision from price data |

