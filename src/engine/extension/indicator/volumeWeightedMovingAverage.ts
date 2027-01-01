import type { IndicatorTemplate } from '../../component/Indicator'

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
  calc: (dataList, indicator) => {
    const params = indicator.calcParams
    const n = params[0]
    const result: Vwma[] = []
    dataList.forEach((_, i) => {
      const vwmaResult: Vwma = {}
      if (i >= n - 1) {
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let closeVolSum = 0
        let volSum = 0
        for (let j = i - (n - 1); j <= i; j++) {
          const volume = dataList[j].volume ?? 0
          closeVolSum += dataList[j].close * volume
          volSum += volume
        }
        if (volSum !== 0) {
          vwmaResult.vwma = closeVolSum / volSum
        }
      }
      result.push(vwmaResult)
    })
    return result
  }
}

export default volumeWeightedMovingAverage
