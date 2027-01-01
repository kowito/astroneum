/** The strategy on the home page. The page shows this text and runs it on the chart next to it. */
export const PINE_EXAMPLE = `//@version=6
strategy("EMA cross", overlay=true)

fast = ta.ema(close, input.int(5, "Fast"))
slow = ta.ema(close, input.int(13, "Slow"))

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long", comment="Exit")

plot(fast, "Fast", color.orange)
plot(slow, "Slow", color.blue, 2)`
