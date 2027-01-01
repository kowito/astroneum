import type { IndicatorTemplate } from '../../component/Indicator'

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
  calc: (dataList, indicator) => {
    const params = indicator.calcParams
    const n = params[0]
    const halfN = Math.max(Math.floor(n / 2), 1)
    const sqrtN = Math.max(Math.round(Math.sqrt(n)), 1)
    const result: Hma[] = []

    // Precompute all raw = 2*WMA(close, n/2) - WMA(close, n) values first
    const closes = dataList.map(d => d.close)
    const rawValues = closes.map((_, i) => i >= n - 1 ? 2 * wma(closes, i, halfN) - wma(closes, i, n) : NaN)

    // Now compute WMA of raw values over sqrtN periods
    for (let i = 0; i < dataList.length; i++) {
      const resultItem: Hma = {}
      if (i >= n + sqrtN - 2) {
        resultItem.hma = wma(rawValues, i, sqrtN)
      }
      result.push(resultItem)
    }
    return result
  }
}

export default hullMovingAverage
