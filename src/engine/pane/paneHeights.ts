/** Share of the height that the candles keep when the panes do not fit. */
const CANDLE_SHARE = 0.4

/**
 * Divides the height left over by the axes between the panes under the candles.
 * Every pane gets the height it wants while that leaves `minCandleHeight` for
 * the candles; with less room they all shrink in proportion. Without candles
 * (behind a maximized pane) `minCandleHeight` is 0 and the panes get everything.
 */
export function fitPaneHeights (wanted: readonly number[], available: number, minCandleHeight: number): number[] {
  const total = wanted.reduce((sum, height) => sum + height, 0)
  if (total === 0 || total <= available - minCandleHeight) return [...wanted]
  const candles = minCandleHeight > 0 ? Math.max(minCandleHeight, available * CANDLE_SHARE) : 0
  const space = Math.max(available - candles, 0)
  return wanted.map(height => Math.min(Math.floor(height * space / total), height))
}
