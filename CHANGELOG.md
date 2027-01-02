# Changelog

All notable changes to **astroneum** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
once it reaches v1.0. Until then, minor releases may include breaking changes
— always check this file before upgrading.

## [Unreleased]

Pine scripts now give the results they give on TradingView. Indicators, text functions and the order simulator were
compared with values and lists of trades exported from there. `docs/pine-script.md` lists what still differs.

### Upgrade notes (from 0.6.0)

- **Plots and drawings of a Pine script on the price pane are behind the candles**, as on TradingView. A script that
  says `behind_chart=false` draws in front of them.
- **Strategies can report other trades than before**, because the order simulator was written anew.
- **Charts with a Pine script request more history.** Scripts calculate at least 5,000 bars, and those that the chart
  has not loaded come from `getHistoryData()`, once for all scripts of a chart. The prop `scriptBars` changes the
  number; `0` is as before.
- Scripts in a pane of their own show as many decimals as the price of the symbol, instead of four, unless they set
  `precision`.
- `astroneum/script` is 95 KB instead of 74 KB.

### Added

- Pine: `currency` in `request.security()`, at the daily rates of your datafeed.
- Pine: `syminfo.*` in `request.security()` tells about the symbol that is asked for, such as its tick size and time
  zone. It is looked up with `searchSymbols()`.
- Pine: Heikin-Ashi charts. `chart.is_heikinashi` is true there, `ticker.standard()` and the plain ticker give the real
  prices, and `fill_orders_on_standard_ohlc` fills the orders of a strategy at them.
- `scriptBars`, a prop of `AstroneumChart` and a member of `DataLoader`: how many bars Pine scripts calculate at least.
  Running totals and the trades of a strategy no longer change when you scroll back, up to that number.
- Pine: requests for a lower timeframe inside the expression of another `request.security()`.
- Pine: `calc_bars_count`, `behind_chart`, and `indicator(timeframe=…)` with a timeframe below that of the chart.
- `SymbolInfo.session`, `regularSession` and `minTick`: when the market trades, and the step of the price. Pine scripts
  take the start and end of days and bars, `session.*` and `syminfo.mintick` from them.
- `SymbolInfo.sessionCorrections` for half days and other days with hours of their own, `minContract` for the smallest
  quantity of an order, and `pointValue` for futures.
- Pine: `earnings.future_*` and `dividends.future_*`, from properties of the symbol such as `earningsFutureTime`.
- The Polygon datafeed tells the trading hours of stocks, the decimals of currency pairs, and the codes of currencies.
- `DataLoader.requestSymbol` and `DataLoader.barStyle`, and `standard` in `requestBars`, for those who use the engine
  without `AstroneumChart`.
- `drawBehindCandles`, for indicators of your own that draw between the grid and the candles.
- A measure tool in the drawing bar: the difference of two prices, in percent too, and the number of bars between them.
- All 51 built-in indicators are in the indicator dialog, which had 27. Each has settings, with a color and a switch for
  every line.
- The high-contrast theme colors the chart as well, and not only the bars and dialogs around it.
- Dialogs, lists and switches work with the keyboard and with screen readers.

### Changed

- Pine: orders, trailing stops, margin calls, fees and rounding follow TradingView's broker emulator. On live bars,
  waiting orders are filled as soon as the price gets there.
- Pine: scripts with many `request.security()` calls are much faster, because only what a request depends on runs on its
  bars. With 40 symbols, 5,000 bars take half a second instead of more than eight.
- Pine: `syminfo.type` has the names that Pine uses, such as `stock` and `forex`, also if the datafeed says `CS` or `fx`.
- Pine: columns and histograms in a pane of their own always show the line they stand on.
- An app with one chart is 95 KB instead of 101 KB. Icons are stored in fewer bytes, and the build shortens the names of
  internal properties and removes the comments from shaders.
- A language other than English is a download of 2 to 2.6 KB instead of up to 3.9 KB.
- Styles: a list of plain values, such as the dashes of a line, replaces the earlier list instead of being mixed with it.
  The same goes for a list in `extendData` of a drawing.
- The font of the icons is called `astroneum-icons`. The style sheet no longer has rules for `icon-*` classes, which also
  changed icons of the page around the chart.
- The time zone list shows the offsets of today, with daylight saving time.

### Fixed

- Pine: moving averages and other running values, `na` in calculations, rounding, number and date patterns, arrays and
  matrices differed from TradingView in details, such as the last digits or the first bars.
- Pine: `varip` variables count the ticks of live bars only, and not those a strategy does not run on.
- Pine: `request.security()` showed a value too early when the chart had no bars for a while, and gave `na` when one
  request got its values from another one on the same timeframe.
- Pine: strategies with `calc_on_every_history_tick=true` saw the whole bar at each of its four prices. Now they see it
  grow, as on TradingView.
- Pine: requests for long ranges lost their older bars if the datafeed limits how many it returns.
- An indicator whose values are smaller than its precision was drawn as a flat line.
- A double click on the first point of a drawing left one that nobody could see, and dragging it threw an error. Now the
  double click counts as one click, and the drawing goes on.
- Thick axis lines were cut in half, and the highest and lowest price had a black shadow.
- A page that renders the chart on the server without `theme` no longer gets an error about different markup.
- The drawing bar forgot its lock, magnet and visibility when it was hidden, and did not fit on low charts.
- Buttons of the chart no longer send a form that the chart is in.
- `chart.bg_color` in Pine was wrong on pages that use newer color notations.
- iPads that present themselves as a Macintosh are recognized as touch devices.
- The package contains the license texts of KLineChart and TradingView Lightweight Charts, on which parts of it are based,
  and a `NOTICE` that says which.

### Removed

- The styles and texts of a watchlist panel that no chart showed (`.astroneum-watchlist` and the texts `watchlist*`).
  `WatchlistManager` is not affected.

### Security

- Styles that come from JSON could change the prototype of all objects through a `__proto__` key. It is ignored now.

## [0.6.0] — 2027-01-02

### Highlights

- **Pine Script.** TradingView indicators and strategies, versions 1 to 6, run on the chart as they are.
- **Cheap live ticks.** With five indicators on 20,000 bars, a tick takes 3 ms instead of 12 ms on one chart, and
  10 ms instead of 164 ms on 16 charts.
- **Much less memory.** A page with two charts of 2,000 bars uses 7 MB instead of 73 MB, and a chart with live data
  no longer grows.
- **All 35 drawing tools** work in apps built with Vite or webpack, which got 15 of them.
- **Indicators on the GPU**, with WebGPU or WebGL2.
- **Fixes to the data.** No holes in the history, no gaps after a lost connection, and OKX prices are live again.

### Upgrade notes (from 0.5.0)

- A `^0.5.0` range does not pick up 0.6 by itself. Run `npm install astroneum@latest`.
- No export was removed.
- **Indicator values change:** RSI uses Wilder's averages, VWAP starts again every trading day on intraday charts, and
  the formulas listed under "Indicators and scripts" were corrected.
- OKX derivatives report volume in the base currency instead of contracts.
- Renko, Kagi, range and point-and-figure charts are built differently.
- Price alerts fire without a call to `AlertManager.check()`. Only symbols that no open chart shows still need
  it.
- `UndoManager` restores overlays only, keyboard shortcuts act on the chart that was clicked last, and JavaScript
  scripts are stopped after 2 seconds.
- Wrappers around a datafeed have to pass on the new fourth argument of `subscribe`, `onReconnect`.
- `astroneum/script` is 74 KB instead of 21 KB, because it contains the Pine Script interpreter.

### Added

- **Pine Script.** `ScriptEngine.compile()` and the script editor run TradingView indicators and strategies as they
  are, versions 1 to 6, with inputs, user-defined types, drawings, tables and `request.security`. Live ticks
  recalculate the last bar only. See `docs/pine-script.md` for the differences from TradingView.
  - Strategies mark their orders on the candles. An icon in the legend opens a report with the equity curve and the
    list of trades; `ScriptEngine.getReport()` returns the same figures.
  - `ScriptEngine.onAlert()` passes on `alert()`, `alertcondition()` and filled orders, `addLibrary()` supplies the
    libraries that scripts import, and `getTiles()` returns `tile.*` tables and charts.
  - `getIndicators()` on the chart's `ref` returns the indicators with their values.
  - Indicators can draw on the candles from a pane of their own (`drawOnCandles`), and run again when other bars come
    into view (`followsVisibleRange`).
- A **Script Editor** button in the toolbar. The editor existed, but nothing opened it.
- `DataLoader.requestBars`, an optional way for indicators to load other symbols and timeframes. `calc` now gets the
  symbol, the period and `requestBars` as its third argument.
- **Documentation site** at `/docs/` on the website: eight pages (overview, getting started, chart types,
  datafeeds, indicators, speed and offline, how it works, reference) with live charts next to the code, rendered
  diagrams, a chart type playground, an indicator playground with generated props, a datafeed call inspector, a
  history cache inspector and a tick-rule simulator.
- **Indicator lines and bars on the GPU.** Solid indicator lines (moving averages, Bollinger
  Bands, MACD and RSI lines, volume MAs) and histogram bars (volume, MACD) are drawn with
  WebGPU, in one instanced draw call per pane for each, instead of one Canvas2D call per bar.
  Browsers without WebGPU use WebGL2. Dashed, smooth and gradient figures stay on Canvas2D, and
  so does everything else when there is no GPU.
- A render benchmark: `scripts/render-bench.mjs` drives the demo's `/bench/` page in headless
  Chrome and reports main-thread draw time and late frames under pan, zoom, hover and live ticks,
  for one chart or a grid of them, and on a slowed-down CPU. See `demo/README.md`.
- **Plugins:** `calc` may return a promise; `perBar: false` marks output that is not one entry per
  bar (a volume profile, say) and keeps it out of the legend and the price scale; and the viewport
  has `barFrom` and `barTo`, which place a bar at any zoom and with empty space at either side.
- **Datafeeds can report a reconnect.** `subscribe` gets a fourth argument, `onReconnect`. When it is
  called, the chart loads the bars it missed from `getHistoryData` and then goes on live. The
  built-in datafeeds and every subclass of `WebSocketDatafeed` do this. Wrappers around a datafeed
  have to pass the argument on.
- `SymbolInfo.timezone` names the time zone of the exchange, in which its trading days start.
- **Extended-hours shading.** `SessionVisualizer` shades the intraday bars that start outside the
  regular session. The option `showExtendedHours` existed but drew nothing; set it to `false` to
  show the session levels only.
- **Charts load their language themselves.** `locale="ja-JP"` or `setLocale('ja-JP')` is enough; calling
  `loadLocale()` first is no longer needed. The previous language stays until the texts are there.
- `pfColumnsToBars` takes `{ boxSize, startTime }`, and point-and-figure columns can follow the
  closes (`method: 'close'`).

### Changed

- `IndicatorDef.calcParams` and `SerializedChartState.subIndicatorParams` can hold strings and booleans, because the
  inputs of a Pine script can be of any type.
- Scripts that ask for `overlay: true` in the script editor are placed on the price pane, and scripts show up in
  `serializeState()`.
- **Live ticks no longer recompute indicators from scratch.** Every built-in indicator steps
  the changed bar from the state kept since the last full run, whether or not
  `configureIndicatorWorkers` is enabled. On 20 000 bars, a tick with all of them took tens of
  milliseconds; now it is too little to measure. Indicators of your own still recompute in full.
- **Prices reach the screen in the next frame.** The redraw after a tick waited for an idle moment, and then for
  one frame to work out the layout and another one to draw. Panning and zooming are a frame faster too.
- **Many charts no longer slow down the page.** They share one animation frame. When there is more to do than fits,
  charts take turns, and the one in use always goes first. With 16 charts and live ticks on a CPU four times
  slower, every frame came late; now hardly any does, and each chart is redrawn about 16 times a second.
- **Many charts on one page.** All charts share one WebGPU device, and WebGL2 is limited to 12
  contexts per page. Every indicator pane used to have its own, and browsers take contexts away
  from charts when a page has more than about 16. A tick also leaves the canvases alone that look the
  same afterwards: the grid, the time axis, and layers that are empty.
- **The script engine loads when it is first used**, with its editor, settings and report. An app with one chart, built
  with Vite or webpack, starts with 101 KB (brotli, without React). It would be 164 KB with the engine, and was 97 KB in
  0.5.0, which had no Pine Script. esbuild on its own still loads the engine up front.
- Dates on the time axis and in the legend are formatted once instead of in every frame. With 16 charts, a frame
  with live ticks takes about 12% less time. `formatPrice`, `formatVolume` and `formatPercent` are about 35 times
  faster.
- **Long Pine scripts no longer freeze the page.** They run in slices of about 10 ms.
- When the panes under the candles don't fit, they shrink together and the candles keep at least
  40% of the height. They grow back with the chart.
- `figure.attrs` of an indicator may return `null`, which leaves the shape to the chart. The type now
  allows it, and `figure.styles` may return a `dashed` line style.
- The package is built with tsdown instead of tsup, and the type declarations no longer contain errors
  that show up with `skipLibCheck: false`.
- TypeScript 7 checks the code and writes the published types, which work as before in projects on older
  versions. ESLint uses TypeScript 6, because typescript-eslint needs it.
- The demo site runs on Next.js 16 and is built with Turbopack and TypeScript 7.

- Every diagram in `docs/*.md` carries a `%% diagram: <id>` tag so the website can draw the same diagrams.

- A chart at rest no longer redraws. The Y-axis spring settles once the remaining movement
  is under a quarter of a pixel (it used to chase a tolerance far below a pixel for seconds),
  and it no longer restarts on layouts that leave the range unchanged, so a crosshair move no
  longer redraws every pane.
- `ASTRONEUM_MINIFY=0 pnpm build` produces an unminified bundle for profiling.
- `pnpm size` measures every entry in full. It used to drop the exports and check next to nothing.
  The budgets of `astroneum/multichart` (115 KB, it contains the chart) and `astroneum/script`
  (90 KB, it contains the Pine Script interpreter) follow their real sizes; both were 15 KB.
  An app that shows one chart has a budget too (110 KB).
- Development uses Node.js 26, pnpm 12, ESLint 10 and Sass 2. The package itself still works with Node.js 22.
- **RSI uses Wilder's averages**, as other charting tools do, so its values differ from earlier
  versions. The same goes for `ta.rsi` in scripts.
- **OKX derivatives report volume in the base currency** instead of contracts, like spot and like the
  other exchanges.
- **Axis and label text is drawn by Canvas2D again.** The WebGL text was painted over the price
  labels.
- **VWAP starts again every trading day** on intraday charts, in `SymbolInfo.timezone` or else in UTC.
  It used to add up every loaded bar. Daily and longer bars still do.
- **Price alerts work by themselves.** Open charts check the alerts of their symbol against their live
  bars; before, alerts made in the chart's dialog never fired unless the app called
  `AlertManager.check()`. `triggeredAt` is the time at which an alert fired, not the start of its bar.
- **JavaScript scripts are stopped after 2 seconds** instead of freezing the page for ever. Scripts
  that hit the limit are not run again on the same bars.
- **Keyboard shortcuts act on one chart**, the one last clicked, and not while typing or while a
  dialog is open. Delete removes the selected drawing instead of all of them, Escape cancels only the
  drawing in progress, and copy and paste leave the chart's own overlays alone.
- `UndoManager` restores overlays only. It no longer resets the symbol, period or other settings.
- `priceScale` sets the engine's own axis, so drawings, the crosshair and the indicators on the price
  pane agree with it.
- `createCompareIndicator` draws the other symbol on the main symbol's price scale, starting at the
  first bar the two have in common.
- `resampleBars` starts weeks on Monday, and months and years on the calendar's (UTC).
- Renko, Kagi, range and point-and-figure charts are built differently, see "Fixed".
- Fields of a symbol, such as its precision, no longer carry over to the next ticker.

### Fixed

- **20 of the 35 drawing tools were missing in apps built with Vite or webpack**, among them arrows, rectangles,
  Gann tools, pitchforks and waves. The main entry registered them, and bundlers skip what an entry does when the
  app only imports from it.
- **A chart with live data no longer uses more and more memory**, over 100 MB per hour at 60 ticks a second. It
  recorded two performance marks in every frame, and browsers keep those until they are cleared.
- The types of `astroneum/datafeeds/webtransport` work with TypeScript before 5.7 and `skipLibCheck: false`.
- The GPU line and rect renderers packed instances 4 bytes short of the stride the shaders
  read, so every instance after the first was drawn from garbage. This is why GPU indicator
  lines were switched off in 0.4.0 ("sporadic diagonal artifacts"); they are back on.
- GPU lines are drawn at full strength: a 1px line was faded to about 84% by the edge
  anti-aliasing.
- Each pane no longer pre-allocates 131 072 bar objects (about 10 MB) it will mostly never use.
- Charts in `MultiChartLayout` and `MultiPeriodLayout` fill their cells. They started with almost no
  height and grew a few pixels at a time.
- A chart that is created in a hidden container, such as a closed tab, keeps its indicator panes.
  They used to collapse for good.
- Restoring a maximized pane no longer squeezes the candles out of the chart.
- A chart draws itself again after the browser has thrown its pictures away, for example when the GPU
  process restarts, and carries on with WebGL2 when it loses the WebGPU device.
- **OKX symbols update live again.** `OkxAdapter` subscribed to candles on `/ws/v5/public`, where
  OKX rejects them, so charts kept their history and never ticked. It now uses `/ws/v5/business`
  on the default port; OKX closes port 8443 on 11 January 2027. Thanks to @harbourlark for the
  report (#14).
- A subscription that OKX rejects is now reported through `DATAFEED_ERROR_EVENT` as
  `subscription-failed` instead of being dropped silently.

#### Data

- **No more holes in the history.** Exchanges cap the bars per response, and a capped response lost
  the bars next to the ones on screen. The crypto datafeed now walks back from the newest bar, and
  the history cache refetches when the new bars don't reach the cached ones.
- The Polygon datafeed draws live bars for stocks, options, indices, crypto and forex. It subscribed
  to raw trades and showed each of them as a bar, missed symbols of a second chart, and reconnected
  after it was told to stop.
- Bitget live data no longer stops after two minutes, and a subscription it rejects is reported.
- Scrolling back quickly, switching symbols during a load, or a load that fails no longer leaves the
  bars of another symbol, a second request for the same bars, or a chart that stops loading.
- **No more gaps after a lost connection.** Bars that came and went while the connection was down, and
  the end of the one before it dropped, are loaded once it is back.
- In Node, `WebSocketDatafeed` no longer crashes the process when a connection fails.
- `WebTransportDatafeed` retries when its first connection fails, and closes one that is still being
  set up.
- `rafMergeTick`, `rafCoalesce` and `TickAnimator` deliver the final values of a bar when the next one
  starts. A bar could stay on a half-finished frame, or get no update at all in a background tab.
- Transformed bars (Heikin-Ashi and others) no longer change the bars of the source datafeed.

#### Indicators and scripts

- Corrected formulas: PVT, CR, EMV, AMA, BBI, DEMA, TEMA, ROC, TRIX, SAR, HV and AVP (without
  turnover). Ichimoku shifts both Senkou spans, ZigZag is a continuous line, and VOL names its
  averages by their real periods.
- CMF, MFI, VR, CR, VWMA, CCI and correlation no longer show huge values when volume or movement
  drops to zero, and every built-in accepts a period of 1.
- HMA no longer slows down with the square of the number of bars.
- An indicator that takes long to calculate no longer holds up the others, and a result that arrives
  late no longer replaces a newer one.
- Running a script no longer freezes `Object.prototype` and `Array.prototype` for the whole page.

#### Drawing and axes

- Candles drawn by WebGL, WebGPU and the worker now match Canvas2D: OHLC bars, hollow candles, wicks
  and borders, per-bar colours, sharp edges at any pixel ratio, and bars that are only partly in view.
  All three recover when the GPU context is lost.
- The logarithmic axis works for prices below 1 and for ranges that reach zero, and dragging or
  zooming it no longer distorts the prices. Fibonacci levels follow it.
- The percentage axis works when all visible prices are equal.
- The price axis no longer glides for seconds to the range of a new symbol.
- Time labels appear for sessions that don't start on the hour, such as US stocks.
- Labels inside a drawing that don't react to the mouse no longer make the chart redraw when it moves
  over them.
- The crosshair label, tooltips, grid dashes and `path` and `arc` figures are drawn as configured.
- Hiding, maximizing, resizing and removing panes no longer leaves gaps or hidden panes behind, and
  screenshots work with a pane of no height.
- Touch: a gesture the browser takes over, and lifting one of two fingers, no longer leave the chart
  scrolling.

#### React component and widgets

- **Dialogs look as intended.** Their styles built on Bulma, which the package never contained: they sat
  in the top left corner without a backdrop, a close icon or styled buttons and inputs. They are now
  centred, fit into narrow charts, and close with a click next to them. The list of time zones is no longer
  cut off.
- A parent that renders again with the same props no longer resets the symbol, period, styles or
  indicators that the user picked on the chart.
- `loadState` restores the indicators with their parameters, and the drawings with their styles and
  locks.
- Number inputs accept values such as 0.05, dialogs keep the focus and close with Escape, drawings
  from the list can be hidden and removed with the others, and removing a moving average no longer
  changes the colours of the rest.
- In a layout of several charts, changing their number keeps the remaining ones as they are.
- A language that failed to load can be chosen again, and an unknown one falls back to English.
- The toolbar no longer breaks its labels into several lines. Without room for all of them it shows the icons
  only, with the labels as tooltips, and on very narrow charts it scrolls instead of running out of the chart.
- All 18 languages have every text. The alerts, watchlist, snapping and script editor were in English
  in 16 of them, and most of Simplified Chinese was English too.

#### Chart tools

- **Renko** needs two bricks to turn around, **Kagi** bars run between turning points, and **range
  bars** have exactly the given range. All of them keep the volume, and Kagi and range charts end
  with the bar in progress.
- **Point and figure** counts boxes correctly, also for prices far below 1, and keeps the time of each
  column.
- **Alerts** with `every_bar` fire once per bar instead of on every check, the dialog shows an alert
  that fires while it is open, and a browser that refuses
  notifications no longer breaks `check()`.
- **Replay** can go back after it has finished, and calls `onFinish` once.
- **Volume profile**, **DOM** and **compare** draw at the right prices and bars. The value area
  grows from the busiest price.
- **Session levels** use the configured time zone, and session levels and snap guides follow the
  chart when it is scrolled.
- Previewing a drawing template can be reverted, `forwardFill` gives `NaN` before the first bar of the
  higher timeframe, and damaged data in local storage no longer breaks watchlists, portfolios or
  layouts.

## [0.5.0] — 2026-10-05

The first stable release since 0.4.1. The notes for the 0.4.x betas were never cut into
releases of their own, so the sections below also cover them.

### Highlights

- **More chart types, all live.** Line and area charts, plus Heikin-Ashi, Renko and range
  bars through the new `createTransformedDatafeed`.
- **Live line pane.** `subIndicators={['LINE']}` adds a close-price line chart under the
  candles.
- **Faster and offline, opt-in.** A browser history cache (`historyCache`), Web Worker
  indicators (`configureIndicatorWorkers`), and an experimental WebTransport datafeed.
- **Fixes that matter.** Older history now loads when you scroll back; a slow response for
  the previous symbol can no longer replace the new one; `mainIndicators` and
  `subIndicators` now follow prop changes; unchecking a sub-indicator in the modal works.
- **Smaller package:** about 13% less to download.
- **A real website.** https://kowito.github.io/astroneum/ is now a home page with a gallery
  of every chart type; the live demo moved to `/demo/`.
- **Docs.** New step-by-step [Getting started](docs/getting-started.md) and
  [How it works](docs/architecture.md) guides, with diagrams.

### Upgrade notes (from 0.4.1)

- **Node.js 22 or newer is required** (`engines.node`).
- `mainIndicators` and `subIndicators` used to be read only when the chart mounted. They now
  apply when they change. If your app passed arrays that changed and relied on them being
  ignored, the chart will now follow them.
- `docs/` and `CHANGELOG.md` are no longer in the npm package; read them on GitHub.
- The icon font in `astroneum.css` is WOFF only (no visible change in supported browsers).
- `SabRingBuffer`, `OPFSCache` and `WasmIndicators` were removed. None was ever exported.
- The README's counts are corrected: about 50 indicators and 18 languages.

### Details

### Changed — Website

- https://kowito.github.io/astroneum/ is now a home page (hero with a live chart,
  features, a gallery of every chart type, quick start, links to npm, GitHub and
  the docs) instead of the bare demo. The demo moved to `/demo/`; old
  `/?type=…` links redirect there. Pages have titles, descriptions and share
  preview tags.

### Added — Chart type demos

- The demo has a **chart type picker**, each type on its own link
  (`?type=line`, `area`, `ohlc`, `hollow`, `candles`, `heikin-ashi`, `renko`,
  `range`). The earlier "Candles / Candles + Line" toggle is replaced; the live
  close-price line pane is now a separate "+ Line pane" button.
- **`createTransformedDatafeed(datafeed, factory)`** — serves a derived series
  (Heikin-Ashi, Renko, Range bars, or your own transform) from any time-based
  datafeed, for history and live ticks. Previously those generators only worked
  on a static array.

### Changed — Smaller npm package

- `docs/` and `CHANGELOG.md` are no longer published to npm (they stay in the
  repository; the README links to them on GitHub).
- `astroneum.css` ships the icon font as WOFF only. The embedded-OpenType,
  TrueType and SVG copies were base64-inlined too and only served browsers
  that are not supported.
- Icon and toolbar SVG paths are rounded to two decimals (they carried up to
  17 digits). Rendering is visually identical.

### Added — Performance modules

These modules were written in April but never connected to the chart, so
they never shipped in the npm package even though the README listed them.

- **History cache** — `historyCache` prop on `AstroneumChart` (off by
  default) keeps loaded history per symbol and period in the Origin Private
  File System. A reload fetches only from the newest cached bars; a closed bar
  that changed upstream drops the series; when the datafeed fails or answers
  empty, the cached bars are shown. Older history is served from the cache
  when available. `clearHistoryCache(namespace?)` deletes it.
- **Indicator acceleration** — `configureIndicatorWorkers({ enabled: true })`
  (off by default). For series of at least `minBars` (20 000) bars, MA, EMA,
  RSI and BOLL step only the changed bars on each tick (~0.1 ms instead of a
  full recompute) and run full recomputes in Web Workers. Results are
  bit-identical to the main-thread templates. Workers that can't start (e.g.
  CSP) or fail fall back to the main thread.
- **`astroneum/datafeeds/webtransport`** (experimental) —
  `WebTransportDatafeed` over a documented protocol: one bidirectional stream
  per request, an ordered stream per live subscription, several
  subscriptions per connection, reconnect with re-subscribe. Also exports
  `BarsCodec`.

### Changed

- `BarsCodec` frames are version 2: 56 bytes per bar with volume, turnover
  and a float64 timestamp (pre-1970 dates work). Version 1 is gone; nothing
  ever shipped it.
- The perf baseline measures the shipped indicator kernels and codec.

### Removed

- `SabRingBuffer`, `OPFSCache` and the `WasmIndicators` alias — never
  exported. `HistoryCache` replaces `OPFSCache`, whose exact-range keys could
  never hit.

### Fixed — Data loading

- Scrolling back never loaded older history: right after the first load the
  chart asked for newer bars, the request was never answered, and the engine
  stayed in its loading state.
- A slow history response for the previous symbol or period could replace the
  new one's bars; it is now dropped.

### Changed — Node.js 22

- The project now targets **Node.js 22**. `engines.node` is `>=22` (was
  `>=18`; Node 18 and 20 are end-of-life), `.nvmrc` pins 22 for local
  development, and all CI workflows read their Node version from it.

### Added — Real-time line chart

- **`line` candle type** — `styles={{ candle: { type: 'line' } }}` draws the
  close series as a plain stroke (no area fill). It follows the live datafeed:
  each tick moves the last point, a new bar extends the line, and the pulsing
  last-price marker tracks the latest value. Styling reuses `candle.area`
  (`lineColor`, `lineSize`, `smooth`, `value`, `point`). Also available in the
  Settings modal (translated in all 18 locales). The Y-axis fits the plotted
  values just like `area`.
- `isCandleLineType()` / `CandleLineType` helpers in the engine styles module.
- **`LINE` indicator** — a live close-price line chart in its own pane under
  the candlesticks (`subIndicators={['VOL', 'LINE']}`). It shares the time
  axis, zoom and crosshair with the main chart, uses the symbol's price
  precision, and updates on every tick. Also listed in the indicator modal.

### Fixed — Indicator props and removal

- `mainIndicators` and `subIndicators` are now applied when they change after
  mount. Previously they were read only once, so toggling indicators through
  props (as the demo's indicator chips do) had no effect on the chart. Only
  names that entered or left the props are touched, so indicators added
  through the indicator modal are kept.
- Removing a sub-indicator from the indicator modal now works: the chart
  passed the indicator id where a pane id was expected, so the removal
  matched nothing.

### Added — Full Indicator Parity (50 total, +23 new)

Astroneum now ships **50 technical indicators** — up from 27 — achieving full
parity with the comparison table against TradingView Pro. Every indicator in the
original roadmap (Phases 1–4) is implemented.

**Phase 1 — Critical (MVP)**
- **ATR** (Average True Range) — `averageTrueRange.ts` — market volatility
  measure used for position sizing and stop-loss placement.
- **ADX** (Average Directional Index) — `averageDirectionalIndex.ts` —
  standalone trend-strength indicator (0–25 weak, 25–50 strong, 50+ very
  strong).
- **A/D** (Accumulation/Distribution) — `accumulationDistribution.ts` —
  cumulative volume + CLV money flow, divergence signals for reversals.

**Phase 2 — Important (Competitive Feature)**
- **CMF** (Chaikin Money Flow) — `chaikinMoneyFlow.ts` — money flow over N
  periods using close-location-within-range (default 20).
- **MFI** (Money Flow Index) — `moneyFlowIndex.ts` — volume-weighted RSI
  using typical price, overbought >80 / oversold <20.
- **VWAP** (Volume Weighted Average Price) — `volumeWeightedAveragePrice.ts`
  — cumulative volume-weighted typical price overlay.
- **Ichimoku Cloud** — `ichimokuCloud.ts` — 5-line comprehensive trend
  system (Tenkan/Kijun/Senkou A/B/Chikou), default periods 9/26/52.

**Phase 3 — Polish (Market Completeness)**
- **DEMA / TEMA / WMA / VWMA** — double/triple/weighted/volume-weighted
  moving averages (`doubleExponentialMovingAverage.ts`,
  `tripleExponentialMovingAverage.ts`, `weightedMovingAverage.ts`,
  `volumeWeightedMovingAverage.ts`).
- **HV** (Historical Volatility) — `historicalVolatility.ts` — annualized
  volatility from log returns × √252.
- **DC** (Donchian Channels) — `donchianChannels.ts` — highest-high /
  lowest-low channels with midline.
- **KC** (Keltner Channels) — `keltnerChannels.ts` — EMA middle line with
  ATR-based upper/lower bands.
- **SuperTrend** — `superTrend.ts` — trend-following volatility stop with
  direction tracking.

**Phase 4 — Advanced (Niche Features)**
- **STDDEV** (Standard Deviation) — `standardDeviation.ts` — population
  standard deviation of close over N periods.
- **VROC** (Volume Rate of Change) — `volumeRateOfChange.ts` — percentage
  change in volume over N periods.
- **PP** (Pivot Points) — `pivotPoints.ts` — classic pivot points with
  R1–R3 resistance and S1–S3 support levels.
- **CORR** (Correlation Coefficient) — `correlationCoefficient.ts` —
  Pearson's R between close and linear sequence 1..N.
- **LinReg** (Linear Regression) — `linearRegression.ts` — least-squares
  regression line on close prices.
- **AMA** (Adaptive Moving Average / KAMA) — `adaptiveMovingAverage.ts` —
  Kaufman's adaptive MA with efficiency-ratio smoothing.
- **HMA** (Hull Moving Average) — `hullMovingAverage.ts` — WMA-based
  lag-reduced moving average.
- **ZZ** (ZigZag) — `zigzag.ts` — pivot-based trend-reversal detection
  with configurable deviation percentage.

### Changed

- **Demo page expanded** — category-organised indicator picker displaying all
  50 indicators with tooltips, overlay vs. sub-pane visual distinction
  (amber/green), and active-indicator status bar with counts.
- **`INDICATOR_COMPARISON.md`** fully rewritten to track all indicators,
  coverage percentages per category, and completed roadmap.

### Fixed

- **SuperTrend state tracking** — replaced fragile float comparison
  `prevSuperTrend === upperBand` with `direction` variable for correct
  trend-state transitions.
- **HMA performance** — reduced from O(n³) to O(n²) by pre-computing
  `2*WMA(n/2) - WMA(n)` values before the final WMA pass.
- **ZigZag pivot detection** — replaced adjacent-bar comparison with
  running extreme tracking to reliably capture peaks/troughs during
  consolidation phases.

---

### Added — TradingView Competitive Parity

- **Heikin-Ashi candle type** — `barStyle="heikin_ashi"` prop. `heikinAshi(data)` exported.
- **Crosshair sync** in `MultiChartLayout` — `onCrosshairMove()` / `setCrosshair()` on handle.
- **Measure tool** — 18th drawing tool in extension. Pixel distance label + risk/reward line.
- **Magnet/Snap helpers** — `snapToOhlc()` and `snapAngle()` in `DrawingSnapper`.
- **Undo/Redo manager** — `UndoManager` class using `serializeState()`/`loadState()`.
- **Extended keyboard shortcuts** — arrow keys pan, Page/Home/End, mouse wheel zoom at cursor.
- **Copy/paste drawings** — Ctrl+C copies overlays as JSON, Ctrl+V pastes.
- **Session Visualizer** — `SessionVisualizer` renders session high/low/open/close lines.
- **Volume Profile** — `volumeProfilePlugin` horizontal histogram with POC + Value Area.
- **Position Visualizer** — `PositionVisualizer` entry/stop/target lines on chart.
- **Compare Overlay** — `createCompareIndicator()` overlays second symbol normalized to %.
- **Lock all drawings** — `lockAllDrawings(locked)` on `AstroneumHandle`.
- **Drawing live preview** — `DrawingTemplates.preview()` + `applyColor()` per-overlay.
- **Price axis scaling** — `priceScale='linear'|'log'|'percent'|'indexed'` prop + `PriceScaleTransform`.
- **Chart templates** — `ChartTemplateManager` singleton saves/loads named configs to localStorage.
- **Multi-timeframe resampling** — `resampleBars()`, `forwardFill()`, `mtfIndicator()`.
- **Non-time-based bars** — `generateRenko()`, `generateKagi()`, `generateTickBars()`, `generateRangeBars()`.
- **Point & Figure** — `generatePointAndFigure()`, `computePFColumns()`, `pfColumnsToBars()`.
- **Multi-period layout** — `MultiPeriodLayout` stacked same-symbol different periods.
- **Auto pattern detection** — `zigzag()`, `detectSupportResistance()`, `zigzagPlugin`.
- **DOM visualization** — `domPlugin` bid/ask volume ladder.

### Fixed — Bug, Perf & Security Hardening

- **Bug: `rafMergeTick` low-merge inverted** — comparison operator fixed (was `<`, now `>`).
- **Bug: `ScriptEngine` figures mutation** — shared `this.figures` now uses `[...result.figures]`.
- **Bug: Plugin `figureKeys` closure leak** — moved to per-instance `extendData`.
- **Bug: `Math.max(...arr)` stack overflow risk** — replaced with iterative loops in `DrawingSnapper`/`GlyphAtlas`.
- **Bug: LTTB decimation NaN** — empty bucket guard added in `PerformanceMode.decimate()`.
- **Bug: `virtualizeWindow` overlap** — startIdx/endIdx clamp added.
- **Bug: `useKeyboardShortcuts` stale ref** — fixed stable wrapper pattern.
- **Perf: Tooltip style objects pre-computed** at module scope (no per-render allocation).
- **Perf: `adjustFromTo()` integer math** for week/month/year (eliminates `new Date()` allocations).
- **Perf: `serializeState()` uses `structuredClone`** instead of recursive `deepClone`.
- **Perf: 6 `useEffect` hooks batched** into one for engine prop sync.
- **Perf: `sortBarsAsc()` O(n) validation** before sort (99% of API responses are pre-sorted).
- **Perf: Shared color helpers** extracted to `candleShaders.ts` (~160 lines duplicated code removed).
- **Perf: `TaskScheduler` priority queue** — data > indicator > overlay priority ordering.
- **Perf: `IndicatorWorkerPool` SAB transfer** when `crossOriginIsolated`.
- **Perf: `packBars()` optional columns** bitmap for skipping unused columns.
- **Perf: `SharedIndicatorGLCanvas` FinalizationRegistry** for auto-cleanup.
- **Perf: aria-live string buffer reuse** instead of template-string allocation per move.
- **Security: ScriptEngine sandbox hardened** — `Object.freeze(Object/Array.prototype)` + `eval` blocked.
- **Security: AlertManager webhook URL validated** — https-only, block private IPs/localhost.
- **Security: localStorage writes debounced** — `AlertManager.check()` saves at most 1/s.
- **Security: localStorage schema validation** on load — corrupted data rejected.
- **Security: WebSocket URL scheme validation** — `wss://`/`ws://` required.
- **Security: Polygon API key** moved from URL query param to `Authorization: Bearer` header.
- **Security: `#apiKey` private class field** — non-enumerable, safe from `JSON.stringify`.
- **Security: Locale strings stripped of HTML tags** — XSS prevention.
- **Security: `BarsCodec.decode()` capped** at 500k bars to prevent OOM.
- **Security: `pnpm audit` in all CI workflows.**
- **Security: TA surface gating + OPFS path safety** documented.

## [0.3.0] — 2026-06-15

### Added — v0.5 Polish (partial)

- **Lazy locale loading** ([src/i18n/index.ts](src/i18n/index.ts)) —
  only `en-US` is bundled eagerly; the other 18 locales are loaded on
  demand via dynamic `import()`. New public exports:
  - `loadLocale(key)` — async loader for built-in locales
  - `BUILTIN_LOCALES` — the canonical list
  - Existing `loadLocales(key, dictionary)` continues to work for custom
    translations.
- **Drawing & layout persistence** — `serializeState()` and `loadState(state)`
  on `AstroneumHandle` capture / restore theme, locale, timezone, symbol,
  period, styles, indicators, and overlays as JSON.
  See [docs/api.md](docs/api.md#serializestate--loadstate).
- **Accessibility pass** — opt-in via the new `accessible` prop on
  `<AstroneumChart>`. When enabled, the chart container gets `tabindex=0`,
  `role="img"`, and an `aria-label`; a visually-hidden `aria-live="polite"`
  region announces OHLCV on crosshair changes (throttled to ~10/s).
- **High-contrast theme** — set `theme="high-contrast"` for a
  WCAG-conscious black/white/yellow palette with strong focus rings.
- **Benchmark CI workflow**
  ([.github/workflows/benchmark.yml](.github/workflows/benchmark.yml)) —
  runs `pnpm size` and the perf tests on every PR and posts the perf
  output as a sticky comment.

### Changed

- `WasmIndicators.ts` renamed to **`TypedArrayIndicators.ts`** to match
  what it actually is (a column-store TS implementation). A back-compat
  shim is kept at the old path with `@deprecated` JSDoc and will be
  removed in v1.0.

### Deferred

Still tracked for v0.6 – v1.0; not in this release:

- WebGPU renderer / real Rust + WASM SIMD indicators
- `OrderManager` + broker package
- Heatmap / footprint / options-chain panes
- Full mobile audit & Storybook site
- React component tests (jsdom + RTL) + Playwright visual regression
- Compare overlay UI

---

## [0.2.0] — 2026-05-30

### Added — v0.3 Hardening

- **Subpath exports** for tree-shakeable, opt-in feature modules
  (roadmap item 4):
  - `astroneum/replay` — `BarReplay`
  - `astroneum/multichart` — `MultiChartLayout`
  - `astroneum/watchlist` — `WatchlistManager`
  - `astroneum/portfolio` — `PortfolioTracker`
  - `astroneum/alerts` — `AlertManager`
  - `astroneum/script` — `ScriptEngine`
  - `astroneum/datafeeds/polygon` — `DefaultDatafeed` + `WebSocketDatafeed`
  - `astroneum/datafeeds/crypto` — `createStandardCryptoDatafeed` + adapters
- **`size-limit` budget** ([.size-limit.json](.size-limit.json)) with one
  budget per entry. Run `pnpm size` after `pnpm build`.
- **Datafeed contract tests** ([src/__tests__/datafeed-contract.test.ts](src/__tests__/datafeed-contract.test.ts))
  — type-level + behavioural checks for any `Datafeed` implementation.
- **SSR smoke tests** ([src/__tests__/ssr-smoke.test.ts](src/__tests__/ssr-smoke.test.ts))
  — verifies the root entry and all subpath entries import cleanly with no
  DOM globals defined, and that the root entry's public API surface is stable.
- **`CONTRIBUTING.md`**, **`SECURITY.md`**, **`CODE_OF_CONDUCT.md`**,
  and this `CHANGELOG.md`.
- **Browser support matrix** documented in [README](README.md#browser-support).

### Changed

- `pnpm verify` order is now `lint → typecheck → build → test` so SSR and
  bundle tests can assert against fresh `dist/` output.
- `tsup.config.ts` now bundles every subpath entry and injects `'use client'`
  into every emitted JS file (not just `dist/index.js`).
- `package.json#files` widened from `dist/*.{js,css,d.ts}` to
  `dist/**/*.{js,css,d.ts}` so nested subpath artifacts ship.

### Fixed

- `src/index.ts` no longer side-imports the non-existent
  `./styles/index.less` (was a leftover from a SCSS migration and caused the
  build to fail outright on a clean install).

---

## [0.2.0-baseline] — 2026-05-30

Initial public roadmap baseline. See git history for details prior to this
changelog being introduced.
