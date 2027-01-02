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
- On the price pane, plots and drawings are behind the candles, unless the script says `behind_chart=false`. Tables and
  the order marks of a strategy are in front.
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

On a live bar, waiting orders are filled as soon as the price gets there. The script itself runs when the bar closes,
or on every tick with `calc_on_every_tick=true`.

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
- **Currencies.** `currency=` converts prices at the rate of the day before. The rate comes from a pair such as `EURUSD`
  or `USDEUR`, or through the dollar. Your symbols need a `priceCurrency`. Without a rate, prices stay as they are,
  with a warning in the console.
- **A value shows once its bar has closed**, by the hours in the symbol's [`session`](#what-the-symbol-should-tell).
- **Other chart types** (`ticker.heikinashi`, `renko`, `kagi`, `linebreak`, `pointfigure`) are made from ordinary bars.
- **On a Heikin-Ashi chart** (`barStyle="heikin_ashi"`), `syminfo.tickerid` asks for Heikin-Ashi bars and the plain
  ticker, or `ticker.standard()`, for the real prices. Strategies fill their orders at Heikin-Ashi prices, or at real
  ones with `fill_orders_on_standard_ohlc=true`.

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

### How many bars a script calculates

Scripts calculate at least 5,000 bars, as on TradingView's free plan, so that moving averages, running totals and the trades of a
strategy do not depend on how far you have scrolled back. Bars that the chart has not loaded are requested with
`getHistoryData()`, once for all scripts of the chart. They are not shown.

`scriptBars` changes the number. With `scriptBars={0}`, scripts calculate the bars on the chart, and nothing more is
requested:

```tsx
<AstroneumChart scriptBars={20000} {...props} />
```

Until these bars are there, a script shows what the bars on the chart give, and sends no alerts. One that also uses
`request.security()` or other data appears when it has everything. If your datafeed is slow or counts requests, choose a
lower number. If the older bars can't be loaded, scripts keep to those on the chart, with a warning in the console.

### What the symbol should tell

Scripts read these properties of `SymbolInfo`, for the symbol of the chart and for those that `request.security()` finds
with `searchSymbols()`:

| Property | What scripts use it for |
|---|---|
| `timezone` | `hour`, `dayofweek`, `time()` and the start of a day. Without it, times are in UTC |
| `session`, such as `'0930-1600'` | the start and end of days and of intraday bars, `session.*` and `time_close`. Without it, the market never closes |
| `sessionCorrections`, such as `{ '2026-11-27': '0930-1300' }` | days with other hours, such as half days. Holidays need not be listed |
| `regularSession` | `session.ismarket`, `ispremarket` and `ispostmarket`, when `session` includes the extended hours |
| `pricePrecision`, `minTick` | `syminfo.mintick`. `minTick` is for prices that do not move by one unit of the last decimal, such as 0.25 |
| `priceCurrency`, `baseCurrency` | `syminfo.currency`, `syminfo.basecurrency`, and conversions |
| `type`, such as `'stock'`, `'crypto'` or `'forex'` | `syminfo.type`. Crypto without a `session` trades around the clock |
| `minContract` | the smallest quantity of an order. Strategies round down to it, so it decides whether their trades are the same as on TradingView. Without it, `volumePrecision` counts; without that, shares are whole and everything else has six decimals |
| `pointValue` | the profit of strategies on futures: what a contract makes when the price rises by 1 |

Other facts are read from a property with the name that Pine gives them, in camel case: `sector` for `syminfo.sector`,
`sharesOutstandingTotal` for `syminfo.shares_outstanding_total`, `earningsFutureTime` for `earnings.future_time`, and
`dividendsFutureAmount` for `dividends.future_amount`. What the symbol does not tell is `na`, or an empty text.

### Without `AstroneumChart`

If you use the engine on its own, your `DataLoader` can have these members. Without `requestBars`, other symbols are
`na` and higher timeframes are built from the bars on the chart. Without `requestSymbol`, scripts know nothing but the
ticker of other symbols.

| Function | |
|---|---|
| `requestBars({ ticker, period, from, to, standard })` | returns a promise of bars. `standard` asks for real prices on a Heikin-Ashi chart |
| `requestSymbol(ticker)` | returns a promise of the `SymbolInfo`, and rejects if there is no such symbol |
| `scriptBars` | not a function but a number: how many bars scripts calculate at least. Without it, those on the chart |
| `barStyle()` | `'heikin_ashi'` if the bars of the chart are that; each has the real bar as `standard` |

## Safety

Scripts are not turned into JavaScript code, so they can't reach the page or the network, except for the bars they
request through your datafeed. A loop that runs longer than half a second on one bar is stopped, and so is a script
that needs more than 20 seconds.

## Differences from TradingView

The whole language and all built-in functions are there. Indicators, text functions and the order simulator were
compared with values and lists of trades exported from TradingView. They give the same results, apart from the last
digits of a few functions, such as `math.log`. For your charts to agree as well, the bars have to
be the same as TradingView's, and the symbol needs the properties [above](#what-the-symbol-should-tell).

These work differently:

- **The history may start at another bar.** Scripts calculate [at least 5,000 bars](#how-many-bars-a-script-calculates).
  On TradingView, it is 5,000 to 40,000 on intraday charts, depending on the plan. This matters for values that build up
  over the whole history, such as `ta.cum` or the trades of a strategy.
- **Libraries** have to be added with `addLibrary()`.
- **Data the chart does not have:** `bid`, `ask` and `aggressor_side` are `na`. On TradingView, they have values on
  charts of single trades (`1T`) only.
- **Half days** are full days, unless the symbol has `sessionCorrections`.
- **Nights on which the clocks change** can cut bars of several hours at other times.
- **`request.footprint()`** estimates bought and sold volume from the bars of a lower timeframe.
- **`chart.is_*`** knows standard and Heikin-Ashi charts. Renko, Kagi and range charts count as standard.
