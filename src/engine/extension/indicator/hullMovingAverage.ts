import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Hma {
  hma?: number
}

/**
 * HMA - Hull Moving Average
 *
 * HMA = WMA(2 * WMA(CLOSE, N/2) - WMA(CLOSE, N), SQRT(N))
 *
 * Reduces lag of traditional moving averages by using weighted
 * calculations of the difference of two WMAs.
 */

/** Weighted average of the `period` values ending at `end`; the newest weighs most. */
function wma(values: number[], end: number, period: number): number {
  let sum = 0
  let weightSum = 0
  for (let weight = 1; weight <= period; weight++) {
    sum += values[end - period + weight] * weight
    weightSum += weight
  }
  return sum / weightSum
}

const hullMovingAverage: IndicatorTemplate<Hma, number> = {
  name: 'HMA',
  shortName: 'HMA',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'hma', title: 'HMA: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const halfN = Math.max(Math.floor(n / 2), 1)
    const sqrtN = Math.max(Math.round(Math.sqrt(n)), 1)
    const closes: number[] = []
    // raw = 2*WMA(close, n/2) - WMA(close, n)
    const rawValues: number[] = []
    return {
      state: {},
      step: (_, i, row) => {
        closes[i] = dataList[i].close
        rawValues[i] = i >= n - 1 ? 2 * wma(closes, i, halfN) - wma(closes, i, n) : NaN
        if (i >= n + sqrtN - 2) {
          row.hma = wma(rawValues, i, sqrtN)
        }
      }
    }
  })
}

export default hullMovingAverage
