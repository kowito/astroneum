# Astroneum

Professional financial charting library for React applications — now with
TradingView-class features, zero licensing fees, and MIT license.

[![npm version](https://img.shields.io/npm/v/astroneum?label=npm)](https://www.npmjs.com/package/astroneum)
[![npm downloads](https://img.shields.io/npm/dm/astroneum)](https://www.npmjs.com/package/astroneum)
[![React 18-19](https://img.shields.io/badge/react-18%20%7C%2019-149eca)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/typescript-ready-3178c6)](https://www.typescriptlang.org/)
[![Node >=22](https://img.shields.io/badge/node-%3E%3D22-339933)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

**[Website](https://kowito.github.io/astroneum/) · [Live demo](https://kowito.github.io/astroneum/demo/)**

![Astroneum: trading charts for React, with live prices, 51 indicators, 35 drawing tools, 8 live chart types and 18 languages. 16 live charts take 10 ms of work per frame, and one frame at 60 fps has 16.7 ms. Pine Script versions 1 to 6 run on the chart.](docs/images/infographic.png)

## What's new in 0.6

| | 0.5 | 0.6 |
|---|---|---|
| TradingView Pine Script | no, JavaScript scripts only | versions 1 to 6, strategies with a report included |
| Drawing tools in apps built with Vite or webpack | 15 of 35 | all 35 |
| Indicator lines and bars | Canvas2D | WebGPU or WebGL2, with Canvas2D as the fallback |
| After a lost connection | gap in the chart | the missed bars are loaded |
| OKX live prices | not updating | live |
| Extended hours | not shown | shaded, with `SessionVisualizer` |
| Languages | call `loadLocale()` first | set `locale`, and the chart loads it |
| **Live ticks:** work per frame, 1 chart | 11.6 ms | 3.1 ms |
| **Live ticks:** work per frame, 16 charts | 164 ms | 10 ms |
| **Live ticks:** late frames, 1 chart on a CPU 4× slower | 57 of 80 | 0 of 80 |
| Memory of a page with 2 charts of 2,000 bars | 73 MB | 7 MB |
| Download of an app with one chart | 97 KB | 101 KB; the script engine loads when it is first used |

<sub>Measured on 2 January 2027 with the published 0.5.0 and the 0.6.0 build: headless Chrome on an Apple M3 Pro, 20,000 bars
per chart unless stated, with EMA, Bollinger Bands, volume, MACD and RSI. One tick per frame went to every chart. Memory is the
JavaScript heap. Downloads are brotli-compressed, without React. Panning and zooming a single chart cost about the same in both
versions.</sub>

**Upgrading from 0.5.** Run `npm install astroneum@latest`; a `^0.5.0` range does not pick up 0.6 by itself. No export was
removed, but check these first:

- **Indicator values change.** RSI uses Wilder's averages, VWAP starts again every trading day on intraday charts, and about
  a dozen other formulas were corrected. OKX derivatives report volume in the base currency instead of contracts.
- **Renko, Kagi, range and point-and-figure charts** are built differently.
- **Price alerts fire by themselves** for the symbols of open charts, without a call to `AlertManager.check()`.
- **`UndoManager` restores drawings only**, not the symbol, period or other settings.
- **Keyboard shortcuts** act on the chart that was clicked last.
- **JavaScript scripts** are stopped after 2 seconds.
- **Wrappers around a datafeed** have to pass on the new fourth argument of `subscribe`, `onReconnect`.

The [changelog](https://github.com/kowito/astroneum/blob/main/CHANGELOG.md) lists every change.

## Features

### Chart Types
- **Candlestick, OHLC, bar, area, line, Heikin-Ashi** — drawn on the GPU with WebGPU or WebGL2, or with Canvas2D
- **Real-time line chart** — `styles={{ candle: { type: 'line' } }}` (or `'area'` for a filled line); the last point follows every datafeed tick
- **Live Heikin-Ashi, Renko and Range bars** — wrap any datafeed with `createTransformedDatafeed(datafeed, …)`: history and live ticks are re-derived and streamed to the chart
- **Non-time-based bars** — Renko, Kagi, Tick, Range, and Point & Figure generators
- **Multi-chart grid** (2/4/8/16 panes) and **multi-period stacked layout** (e.g. 4H + 1H + 15m)

### Indicators & Analysis
- **51 built-in indicators** — SMA, EMA, MACD, RSI, KDJ, Bollinger Bands, Ichimoku, SuperTrend, and more
- **Volume Profile** — horizontal histogram with POC, Value Area, and price-level bucketing
- **ZigZag + auto pattern detection** — swing highs/lows, support/resistance clustering
- **Depth of Market** — bid/ask volume ladder visualization
- **Compare/Overlay** — second symbol normalized to percentage on same pane
- **Multi-timeframe indicators** — resample any TF, forward-fill to lower TF bars
- **Custom indicator plugins** via `registerIndicatorPlugin()` with Canvas2D or WebGL2 render path
- **Pine Script v1–v6** — paste a TradingView indicator or strategy into the script editor and it runs on the chart: inputs, drawings, `request.security`, alerts and a strategy report included ([differences from TradingView](https://github.com/kowito/astroneum/blob/main/docs/pine-script.md#differences-from-tradingview))
- **JavaScript indicators** — the script editor also takes plain JS with `ta.*` helpers

### Drawing Tools
- **35 drawing tools** — trend lines, shapes, Fibonacci (circle, spiral, extension, segment, fan), Gann boxes, pitchforks, Elliott waves, harmonic patterns (ABCD, XABCD), and **measure/ruler tool**
- **Magnet/Snap** — snap to bar OHLC within 8px, angle snap to 0°/30°/45°/60°/90°
- **Drawing style presets** (7 built-in + custom) with live preview and per-drawing color
- **Undo/Redo** — `UndoManager` with 50-entry depth; bind `undo()` and `redo()` to your own keys or buttons
- **Copy/Paste drawings** — Ctrl+C/V across charts via clipboard
- **Lock all drawings** toggle
- **Session visualizer** — auto session high/low/open/close lines

### Navigation & UX
- **Keyboard shortcuts** — arrows pan, Page/Home/End scroll/jump, mouse wheel zoom at cursor
- **Crosshair sync** across multi-chart and multi-period layouts
- **Price axis scaling** — linear, log, percentage, indexed-to-100
- **Chart templates** — save/load named configurations to localStorage
- **Accessibility** — `accessible` prop with aria-live OHLCV announcement
- **State serialization** — full chart state persistence & recovery via `serializeState()`/`loadState()`

### Data & Performance
- **History cache** — opt-in `historyCache` prop keeps loaded history per symbol in the Origin Private File System: reloads fetch only the newest bars, and the chart still opens with cached bars when the datafeed is down. Stored as compact `BarsCodec` frames (56 bytes per bar, volume included)
- **Indicator acceleration** — built-in indicators update only the changed bar on each live tick. Opt-in `configureIndicatorWorkers({ enabled: true })` also runs the full recomputes of MA, EMA, RSI, BOLL, VOL and MACD in Web Workers on series of 20 000+ bars, with results identical to the main-thread calculation
- **GPU indicator rendering** — solid indicator lines and histogram bars are drawn with WebGPU (or WebGL2), in one instanced draw call per pane for each, like the candles. Dashed, smooth and gradient figures use Canvas2D
- **Many charts on one page** — all charts share one WebGPU device, and a tick redraws only the layers that look different
- **TickAnimator** — smooth close/high/low interpolation at 60fps
- **TaskScheduler** with priority queue (data > indicator > overlay)

### Datafeeds
- **StandardCryptoDatafeed** — 100+ symbols, Binance/Bitget/OKX futures, real-time WebSocket
- **DefaultDatafeed & WebSocketDatafeed** — Polygon.io REST + WebSocket
- **WebTransportDatafeed** — experimental, `astroneum/datafeeds/webtransport`: HTTP/3 streams for servers implementing its [documented protocol](https://github.com/kowito/astroneum/blob/main/docs/datafeed-guide.md#pattern-4-webtransport-experimental)
- **BYO datafeed** — 4-method interface (`searchSymbols`, `getHistoryData`, `subscribe`, `unsubscribe`)

### Developer Experience
- **Fully typed TypeScript** — branded financial types (`Price`, `Volume`, `Timestamp`)
- **9 tree-shakeable subpath exports** — import only what you need
- **18 languages** — lazy-loaded on demand, dark/light/high-contrast themes
- **SSR-safe** — `'use client'` on every entry, Next.js App Router compatible
- **MIT license** — no usage limits and no "Powered by" branding; the `watermark` prop replaces the faint logo behind the candles, and `watermark=""` removes it

---

![Astroneum chart — dark theme with EMA, volume, MACD and RSI indicators](screenshort-1.png)

![Astroneum chart — dark theme with Ichimoku, volume, KDJ and OBV indicators](screenshort-2.png)

### Chart type demos

Every type below runs live on its own link:

| Chart type | Live demo |
|---|---|
| Candlestick | [open](https://kowito.github.io/astroneum/demo/?type=candles) |
| Hollow candles | [open](https://kowito.github.io/astroneum/demo/?type=hollow) |
| OHLC bars | [open](https://kowito.github.io/astroneum/demo/?type=ohlc) |
| **Line** | [open](https://kowito.github.io/astroneum/demo/?type=line) |
| Area | [open](https://kowito.github.io/astroneum/demo/?type=area) |
| Heikin-Ashi | [open](https://kowito.github.io/astroneum/demo/?type=heikin-ashi) |
| Renko | [open](https://kowito.github.io/astroneum/demo/?type=renko) |
| Range bars | [open](https://kowito.github.io/astroneum/demo/?type=range) |

## Install

```bash
npm install astroneum
```

`react` and `react-dom` ≥ 18 are peer dependencies.

## Quick Start

```tsx
import { useMemo, useRef, useState } from 'react'
import {
  AstroneumChart,
  createStandardCryptoDatafeed,
  STANDARD_CRYPTO_SYMBOLS,
  type AstroneumHandle,
  type Period,
  type SymbolInfo,
} from 'astroneum'
import 'astroneum/style.css'

export default function App() {
  const chartRef = useRef<AstroneumHandle>(null)
  const datafeed = useMemo(() => createStandardCryptoDatafeed(), [])
  const [symbol] = useState<SymbolInfo>(STANDARD_CRYPTO_SYMBOLS[0])
  const [period] = useState<Period>({ multiplier: 1, timespan: 'hour', text: '1H' })

  return (
    <AstroneumChart
      ref={chartRef}
      symbol={symbol}
      period={period}
      datafeed={datafeed}
      theme="dark"
      subIndicators={['VOL']}
      style={{ width: '100%', height: 560 }}
    />
  )
}
```

## Documentation

**[Read the docs on the website](https://kowito.github.io/astroneum/docs/)** — the same guides with live charts you can
change, interactive diagrams and a playground for chart types and indicators.

The pages below are the plain-Markdown versions, for reading on GitHub:

| Guide | |
|---|---|
| [Getting started](https://github.com/kowito/astroneum/blob/main/docs/getting-started.md) | Ten small steps from an empty folder to a live chart, with diagrams |
| [How it works](https://github.com/kowito/astroneum/blob/main/docs/architecture.md) | The parts of the chart and how data moves through them |
| [Datafeed guide](https://github.com/kowito/astroneum/blob/main/docs/datafeed-guide.md) | Connect a REST API or WebSocket |
| [API reference](https://github.com/kowito/astroneum/blob/main/docs/api.md) | Every prop, method and export |
| [Plugin guide](https://github.com/kowito/astroneum/blob/main/docs/plugin-development.md) | Write your own indicator |
| [Pine Script](https://github.com/kowito/astroneum/blob/main/docs/pine-script.md) | Run TradingView Pine Script indicators and strategies |

## Key Props

| Prop | Type | Description |
|------|------|-------------|
| `symbol` | `SymbolInfo` | Symbol to display |
| `period` | `Period` | Timeframe (1m, 5m, 1H, 4H, D, etc.) |
| `datafeed` | `Datafeed` | Data source (crypto, Polygon, or custom) |
| `theme` | `string` | `'dark'`, `'light'`, or `'high-contrast'` |
| `barStyle` | `'candle' \| 'heikin_ashi'` | Candle rendering style |
| `priceScale` | `'linear' \| 'log' \| 'percent' \| 'indexed'` | Price axis scale |
| `locale` | `string` | Language, e.g. `'ja-JP'`; 18 are built in, and the chart loads the one it shows |
| `drawingBarVisible` | `boolean` | Show drawing toolbar |
| `mainIndicators` | `IndicatorDef[]` | Main pane indicators |
| `subIndicators` | `string[]` | Sub-pane indicators (`['VOL', 'MACD', 'RSI']`); add `'LINE'` for a live close-price line chart pane under the candles |
| `plugins` | `ChartPlugin[]` | Custom plugins with lifecycle hooks |
| `historyCache` | `boolean \| { namespace?, maxBars? }` | Cache loaded history in the browser (OPFS); off by default |
| `scriptBars` | `number` | How many bars Pine scripts calculate at least (default: 5000); `0` for the bars on the chart |
| `accessible` | `boolean` | Screen-reader support |
| `style` / `className` | | Container styling |

## Subpath Exports

```tsx
// Main entry
import { AstroneumChart, DefaultDatafeed } from 'astroneum'

// Tree-shakeable subpaths
import { BarReplay }            from 'astroneum/replay'
import { MultiChartLayout }     from 'astroneum/multichart'
import { MultiPeriodLayout }    from 'astroneum'              // same symbol, stacked periods
import { WatchlistManager }     from 'astroneum/watchlist'
import { PortfolioTracker }     from 'astroneum/portfolio'
import { AlertManager }         from 'astroneum/alerts'
import { ScriptEngine }         from 'astroneum/script'
import { UndoManager }          from 'astroneum'
import { ChartTemplateManager } from 'astroneum'
import { SessionVisualizer }    from 'astroneum'

// Datafeeds
import { createStandardCryptoDatafeed, STANDARD_CRYPTO_SYMBOLS } from 'astroneum/datafeeds/crypto'
import { DefaultDatafeed, WebSocketDatafeed }                     from 'astroneum/datafeeds/polygon'
import { WebTransportDatafeed, BarsCodec }                        from 'astroneum/datafeeds/webtransport' // experimental

// Utilities
import { heikinAshi }                     from 'astroneum'  // OHLC → Heikin-Ashi transform
import { zigzag, detectSupportResistance } from 'astroneum' // pattern detection
import { resampleBars, forwardFill }      from 'astroneum'  // multi-TF resampling
import { generateRenko, generateKagi,
         generateTickBars, generateRangeBars,
         generatePointAndFigure }         from 'astroneum'  // non-time-based bars
import { transformCandles, untransformPrice } from 'astroneum' // price scale transforms

// Plugins
import { volumeProfilePlugin, domPlugin, zigzagPlugin,
         pointAndFigurePlugin }           from 'astroneum'  // registerIndicatorPlugin(...)
import { createCompareIndicator }         from 'astroneum'  // compare symbols overlay
```

## Browser Support

| Browser | Minimum | Notes |
|---------|---------|-------|
| Chrome / Edge | 110+ | WebGPU (113+), WebGL2, history cache, WebTransport |
| Firefox | 115+ | WebGPU where the browser has it, WebGL2, history cache, WebTransport |
| Safari | 16.4+ | WebGPU (26+), WebGL2; history cache on 26+ |
| iOS Safari | 16.4+ | Touch + pinch |

Graceful fallback: no WebGPU → WebGL2; no WebGL2 → Canvas2D; no writable OPFS (older Safari, private browsing) → history loads from the datafeed as usual; no Web Workers → indicators stay on the main thread; no OffscreenCanvas → main-thread rendering.

## Next.js Usage

```ts
// next.config.ts
const nextConfig = { transpilePackages: ['astroneum'] }
```

```tsx
// app/layout.tsx
import 'astroneum/style.css'
```

The library ships with `'use client'` built in — no extra directive needed.

## License

MIT — use it anywhere, no fees, no limits, no branding requirement.

The chart engine and the dialogs are based on KLineChart and KLineChart Pro, and the mouse and touch handling on TradingView
Lightweight Charts. Those parts are under the Apache License 2.0; see [NOTICE](https://github.com/kowito/astroneum/blob/main/NOTICE).
