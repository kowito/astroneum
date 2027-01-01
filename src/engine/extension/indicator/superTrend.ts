import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface SuperTrend {
  superTrend?: number
  direction?: number
}

/**
 * SuperTrend
 *
 * Combines trend direction and volatility-based trailing stops.
 *
 * ATR = ATR(N)
 * Upper Band = (HIGH + LOW) / 2 + Multiplier * ATR
 * Lower Band = (HIGH + LOW) / 2 - Multiplier * ATR
 *
 * SuperTrend follows the lower band in uptrends and the upper band
 * in downtrends. When price crosses the supertrend line, the trend
 * reverses.
 *
 * direction = 1 (uptrend), direction = -1 (downtrend)
 *
 * Default params: [10, 3]
 */
const superTrend: IndicatorTemplate<SuperTrend, number> = {
  name: 'SuperTrend',
  shortName: 'SuperTrend',
  series: 'price',
  calcParams: [10, 3],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'superTrend', title: 'SuperTrend: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const [n, multiplier] = params
    const state = { trSum: 0, atr: 0, direction: 1, finalUpper: 0, finalLower: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const { high, low, close } = bar
        const hl2 = (high + low) / 2
        const prev = dataList[i - 1] ?? bar
        const tr = Math.max(
          high - low,
          Math.abs(high - prev.close),
          Math.abs(prev.close - low)
        )
        state.trSum += tr
        if (i < n - 1) return
        if (i > n - 1) {
          state.atr = (state.atr * (n - 1) + tr) / n
        } else {
          state.atr = state.trSum / n
        }

        const upperBand = hl2 + multiplier * state.atr
        const lowerBand = hl2 - multiplier * state.atr

        if (i === n - 1) {
          state.finalUpper = upperBand
          state.finalLower = lowerBand
          state.direction = 1
        } else {
          // Ratchet bands: only tighten in the direction of the trend
          state.finalUpper = (upperBand < state.finalUpper || prev.close > state.finalUpper) ? upperBand : state.finalUpper
          state.finalLower = (lowerBand > state.finalLower || prev.close < state.finalLower) ? lowerBand : state.finalLower

          if (state.direction === 1 && close < state.finalLower) {
            state.direction = -1
          } else if (state.direction === -1 && close > state.finalUpper) {
            state.direction = 1
          }
        }

        row.superTrend = state.direction === 1 ? state.finalLower : state.finalUpper
        row.direction = state.direction
      }
    }
  })
}

export default superTrend
