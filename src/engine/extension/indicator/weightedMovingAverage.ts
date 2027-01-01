import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Wma {
  wma?: number
}

/**
 * WMA - Weighted Moving Average
 *
 * WMA = SUM(PRICE_i * WEIGHT_i) / SUM(WEIGHT_i)
 * Where weight_i = index + 1 (most recent has highest weight)
 */
const weightedMovingAverage: IndicatorTemplate<Wma, number> = {
  name: 'WMA',
  shortName: 'WMA',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'wma', title: 'WMA: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const weightSum = n * (n + 1) / 2
    return {
      state: {},
      step: (_, i, row) => {
        if (i < n - 1) return
        let weightedSum = 0
        for (let j = 0; j < n; j++) {
          const weight = j + 1
          weightedSum += dataList[i - (n - 1) + j].close * weight
        }
        row.wma = weightedSum / weightSum
      }
    }
  })
}

export default weightedMovingAverage
