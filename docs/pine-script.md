# Pine Script

Astroneum runs TradingView **Pine Script v5** indicators. Open **Script Editor** in the chart's toolbar, paste a
script that starts with `//@version=5`, press **Compile** and then **Add to Chart**.

```pine
//@version=5
indicator("EMA Cross", overlay=true)

fast = ta.ema(close, input.int(9, "Fast", minval=1))
slow = ta.ema(close, input.int(21, "Slow", minval=1))

plot(fast, "Fast", color.orange)
plot(slow, "Slow", color.blue, 2)
plotshape(ta.crossover(fast, slow), "Buy", shape.triangleup, location.belowbar, color.green)
```

- `overlay=true` puts the script on the price pane, otherwise it gets a pane of its own.
- The gear in the legend opens the script's inputs.
- Adding a script with the same title replaces the one on the chart.
- An error names the line. If it only happens while the script runs, it is shown on the script's pane.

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
| `overlay` | whether the script asks for the price pane |
| `inputs` | the script's `input.*()` calls: type, title, default, limits and options (`PineInput[]`) |
| `calcParams` | the values of the inputs, in the order of `inputs` |

`serializeState()` lists the names of the scripts on the chart, but not their source.

## Other symbols and timeframes

`request.security()` loads what the chart does not have through your datafeed:

- **Symbols** are looked up with `searchSymbols()`. `"BTCUSDT"` and `"BINANCE:BTCUSDT"` both find the symbol with
  ticker `BTCUSDT` and exchange `BINANCE`.
- **Timeframes** are requested with `getHistoryData()`. If your datafeed has no bars for a higher timeframe of the
  chart's own symbol, they are built from the bars on the chart.

If you use the engine without `AstroneumChart`, give your `DataLoader` a `requestBars({ ticker, period, from, to })`
function that returns a promise of bars.

## What is supported

- **The language:** `var`, tuples, `if`, `switch`, `for`, `for...in`, `while`, functions, user-defined types, methods,
  arrays, maps and matrices.
- **Plots:** `plot` in every style, `plotshape`, `plotchar`, `plotarrow`, `plotcandle`, `plotbar`, `hline`, `fill` (gradients
  too), `bgcolor` and `barcolor`.
- **Drawings:** lines, labels, boxes, tables, polylines and linefills.
- **Functions:** all of `ta.*`, `math.*`, `str.*`, `array.*`, `map.*` and `color.*`, and most of `matrix.*`.
- **Inputs** of every type.

Scripts are not turned into JavaScript code, so they can't reach the page or the network, except for the bars they
request through your datafeed. A loop that runs longer than half a second on one bar is stopped.

## What is not supported

These stop the script with an error:

- `strategy()` scripts, libraries (`library()`, `import`, `export`) and other versions of Pine Script
- `indicator(timeframe=...)` with a timeframe other than `""`
- `request.financial`, `request.economic`, `request.currency_rate`, `request.seed` and `request.quandl`
- `ticker.renko`, `ticker.kagi`, `ticker.linebreak`, `ticker.pointfigure` and `ticker.inherit`
- `chart.bg_color` and `chart.fg_color`
- `syminfo` facts about companies, such as `syminfo.sector`
- `matrix.rank`, `matrix.pinv`, `matrix.kron`, eigenvalues, and the `matrix.is_*` tests other than `is_square`

These work differently from TradingView:

- `alert()` and `alertcondition()` are accepted and do nothing.
- `request.earnings`, `request.dividends` and `request.splits` always give `na`.
- `varip` behaves like `var`.
- `array.slice()` returns a copy, not a window on the original array.
- Tooltips of labels and table cells are not shown.
- `chart.left_visible_bar_time` and `chart.right_visible_bar_time` are the first and last loaded bar.
- Times are in UTC unless the symbol has a `timezone`.
- Only the loaded bars are calculated. Values that build up over the whole history, such as `ta.cum`, change when
  older bars are loaded.
