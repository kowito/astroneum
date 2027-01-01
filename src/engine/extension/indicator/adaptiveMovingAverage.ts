import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Ama {
  ama?: number
}

/**
 * AMA - Adaptive Moving Average (Kaufman's Adaptive Moving Average / KAMA)
 *
 * Efficiency Ratio (ER) = SIGNAL / NOISE
 *   SIGNAL = ABS(CLOSE - REF(CLOSE, N))
 *   NOISE  = SUM(ABS(CLOSE - REF(CLOSE, 1)), N)
 * Smoothing Constant (SC) = [ER * (fastest - slowest) + slowest]²
 *   fastest = 2 / (2 + 1) = 0.6667
 *   slowest = 2 / (30 + 1) = 0.0645
 * AMA = REF(AMA, 1) + SC * (CLOSE - REF(AMA, 1))
 *
 * Default period: 10
 */
const adaptiveMovingAverage: IndicatorTemplate<Ama, number> = {
  name: 'AMA',
  shortName: 'AMA',
  series: 'price',
  calcParams: [10],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'ama', title: 'AMA: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const fastest = 2 / (2 + 1)
    const slowest = 2 / (30 + 1)
    const state = { ama: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        if (i < n - 1) return
        if (i === n - 1) {
          // Initialize AMA as SMA over first N periods
          let sum = 0
          for (let j = 0; j < n; j++) {
            sum += dataList[j].close
          }
          state.ama = sum / n
        } else {
          const signal = Math.abs(close - dataList[i - n].close)
          let noise = 0
          for (let j = i - n + 1; j <= i; j++) {
            noise += Math.abs(dataList[j].close - dataList[j - 1].close)
          }
          const er = noise !== 0 ? signal / noise : 0
          const sc = (er * (fastest - slowest) + slowest) ** 2
          state.ama = state.ama + sc * (close - state.ama)
        }
        row.ama = state.ama
      }
    }
  })
}

export default adaptiveMovingAverage
