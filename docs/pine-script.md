# Pine Script

Astroneum runs TradingView **Pine Script** indicators and strategies, versions 1 to 6. Open **Script Editor** in the
chart's toolbar, paste a script, press **Compile** and then **Add to Chart**.

```pine
//@version=6
indicator("EMA Cross", overlay=true)

fast = ta.ema(close, input.int(9, "Fast", minval=1))
slow = ta.ema(close, input.int(21, "Slow", minval=1))

plot(fast, "Fast", color.orange)
plot(slow, "Slow", color.blue, 2)
plotshape(ta.crossover(fast, slow), "Buy", shape.triangleup, location.belowbar, color.green)
```

- `overlay=true` puts the script on the price pane, otherwise it gets a pane of its own.
- The gear in the legend opens the script's inputs, and the properties of a strategy.
- Adding a script with the same title replaces the one on the chart.
- An error names the line. If it only happens while the script runs, it is shown on the script's pane.
- The `//@version=` line decides which rules apply. A script without it is read as v5 if it calls `indicator()`,
  `strategy()` or `library()`, and as the [JavaScript dialect](./plugin-development.md) otherwise.

## Strategies

A `strategy()` script marks its orders on the candles. The columns icon in the legend opens its report: profit,
drawdown, the equity curve, figures for long and short trades, and the list of trades.

Orders are filled as TradingView's broker emulator does: market orders at the next open, stops and limits along the
assumed path of the bar, with commission, slippage, pyramiding, margin calls, trailing stops and OCA groups.

`ScriptEngine.getReport()` gives the same results to your code. `chartRef` is the `ref` of your `AstroneumChart`:

```ts
const [indicator] = chartRef.current!.getIndicators({ name: strategy.name })
const report = ScriptEngine.getInstance().getReport(indicator) // null if it is not a strategy
report?.netProfit
report?.trades // entry, exit, quantity and profit of each finished trade
```

## From code

`ScriptEngine.compile()` recognises Pine Script, registers the indicator and returns it. Compile before the chart is
created, then use the name like that of any other indicator:

```tsx
import { AstroneumChart, ScriptEngine } from 'astroneum'

const emaCross = ScriptEngine.getInstance().compile(source) // throws an Error like "Line 3: ..."

<AstroneumChart
  mainIndicators={[{ name: emaCross.name, calcParams: [12, 26] }]}
  {...props}
/>
```

Scripts with `overlay=false` go in `subIndicators={[template.name]}`.

| Field of the result | |
|---|---|
| `name` | the title of the script, with ` (Pine)` added when a built-in indicator has that name |
| `kind` | `'indicator'` or `'strategy'` |
| `overlay` | whether the script asks for the price pane |
| `inputs` | the script's `input.*()` calls: type, title, default, limits and options (`PineInput[]`). The properties of a strategy follow them, in the group `Properties` |
| `calcParams` | the values of the inputs, in the order of `inputs` |
| `describe(values)` | the inputs as they are with these values, for a form of your own: one input can turn off another |

`serializeState()` saves the names and inputs of scripts, but not their source. Compile the scripts again before
`loadState()`.

### Libraries

TradingView's published libraries can't be downloaded from here. Give the engine the source of those your scripts
import, before you compile the scripts:

```ts
ScriptEngine.getInstance().addLibrary('TradingView/ta/7', librarySource)
```

### Alerts

`alert()`, `alertcondition()` and filled orders of a strategy reach your code through `onAlert()`. What happens then,
such as a sound or a message, is up to you.

```ts
const stop = ScriptEngine.getInstance().onAlert(({ script, ticker, message }) => {
  new Notification(`${script} on ${ticker}`, { body: message })
})
```

Only live bars cause alerts. Placeholders such as `{{close}}` and `{{strategy.order.action}}` are filled in.

### Tiles

Tables and charts that a script makes with `tile.table()` and `tile.chart()` are shown behind the same legend icon as
the report of a strategy. `ScriptEngine.getTiles(indicator)` returns their contents.

## Other symbols and timeframes

`request.security()` and its relatives load what the chart does not have through your datafeed:

- **Symbols** are looked up with `searchSymbols()`. `"BTCUSDT"` and `"BINANCE:BTCUSDT"` both find the symbol with
  ticker `BTCUSDT` and exchange `BINANCE`.
- **Timeframes** are requested with `getHistoryData()`. If your datafeed has no bars for a higher timeframe of the
  chart's own symbol, they are built from the bars on the chart.
- **Other chart types** (`ticker.heikinashi`, `renko`, `kagi`, `linebreak`, `pointfigure`) are made from ordinary bars.

Your datafeed can also serve data that is not a price. The script gets the `close` of the daily bars of these tickers,
or `na` if the datafeed does not know them:

| Call | Ticker |
|---|---|
| `request.economic("US", "GDP")` | `ECONOMICS:USGDP` |
| `request.financial("NASDAQ:AAPL", "TOTAL_REVENUE", "FQ")` | `FINANCIAL:NASDAQ:AAPL:TOTAL_REVENUE:FQ` |
| `request.earnings("NASDAQ:AAPL", earnings.actual)` | `EARNINGS:NASDAQ:AAPL:actual` |
| `request.dividends("NASDAQ:AAPL", dividends.gross)` | `DIVIDENDS:NASDAQ:AAPL:gross` |
| `request.splits("NASDAQ:AAPL", splits.numerator)` | `SPLITS:NASDAQ:AAPL:numerator` |
| `request.quandl("FRED/GDP", index=0)` | `QUANDL:FRED/GDP:0` |
| `request.seed("seed_name", "SYMBOL", close)` | `SEED_seed_name:SYMBOL`, on the timeframe of the chart |
| `request.currency_rate("EUR", "USD")` | `EURUSD`, or `USDEUR` turned around |

Facts about the symbol, such as `syminfo.sector` or `syminfo.employees`, are read from the `SymbolInfo` object of your
datafeed: add a property with that name. `minContract` and `pointValue` matter for the order sizes of strategies.

If you use the engine without `AstroneumChart`, give your `DataLoader` a `requestBars({ ticker, period, from, to })`
function that returns a promise of bars.

## Safety

Scripts are not turned into JavaScript code, so they can't reach the page or the network, except for the bars they
request through your datafeed. A loop that runs longer than half a second on one bar is stopped, and so is a script
that needs more than 20 seconds.

## Differences from TradingView

The whole language and all built-in functions are there. These work differently:

- **Only the loaded bars are calculated.** Values that build up over the whole history, such as `ta.cum` or the
  trades of a strategy, change when older bars are loaded. `calc_bars_count` is ignored.
- **Live bars of a strategy.** Orders are placed when a bar closes, or on every tick with `calc_on_every_tick=true`.
- **Libraries** have to be added with `addLibrary()`.
- **`currency` in `request.*()`** is ignored, with a warning in the console: a datafeed does not tell the currency of
  other symbols. The `currency` of a strategy works if the datafeed has the exchange rate.
- **Data the chart does not have:** `bid`, `ask` and future earnings and dividends are `na`, and every bar counts as
  part of the regular session.
- **The chart always counts as standard** for `chart.is_*`, also when it shows Heikin-Ashi or other candles.
- **`request.footprint()`** estimates bought and sold volume from the bars of a lower timeframe.
- **`behind_chart`** has no effect: scripts draw in front of the candles.
- **Indicators on another timeframe** (`indicator(timeframe="D")`) show their plots and tables, but no other drawings.
- Times are in UTC unless the symbol has a `timezone`.
