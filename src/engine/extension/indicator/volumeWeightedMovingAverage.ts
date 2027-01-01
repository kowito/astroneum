import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Vwma {
  vwma?: number
}

/**
 * VWMA - Volume Weighted Moving Average
 *
 * VWMA = SUM(CLOSE * VOLUME, N) / SUM(VOLUME, N)
 */
const volumeWeightedMovingAverage: IndicatorTemplate<Vwma, number> = {
  name: 'VWMA',
  shortName: 'VWMA',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'vwma', title: 'VWMA: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    return {
      state: {},
      step: (_, i, row) => {
        if (i < n - 1) return
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let closeVolSum = 0
        let volSum = 0
        for (let j = i - (n - 1); j <= i; j++) {
          const volume = dataList[j].volume ?? 0
          closeVolSum += dataList[j].close * volume
          volSum += volume
        }
        if (volSum !== 0) {
          row.vwma = closeVolSum / volSum
        }
      }
    }
  })
}

export default volumeWeightedMovingAverage
