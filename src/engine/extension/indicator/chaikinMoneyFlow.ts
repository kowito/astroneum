import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Cmf {
  cmf?: number
}

/**
 * CMF - Chaikin Money Flow
 *
 * AD = ((CLOSE - LOW) - (HIGH - CLOSE)) / (HIGH - LOW)
 * CMF = SUM(AD * VOLUME, N) / SUM(VOLUME, N)
 */
const chaikinMoneyFlow: IndicatorTemplate<Cmf, number> = {
  name: 'CMF',
  shortName: 'CMF',
  calcParams: [20],
  precision: 4,
  figures: [
    { key: 'cmf', title: 'CMF: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    return {
      state: {},
      step: (_, i, row) => {
        if (i < n - 1) return
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let adVolumeSum = 0
        let volumeSum = 0
        for (let j = i - (n - 1); j <= i; j++) {
          const { high, low, close } = dataList[j]
          const volume = dataList[j].volume ?? 0
          if (high !== low) {
            adVolumeSum += ((close - low) - (high - close)) / (high - low) * volume
          }
          volumeSum += volume
        }
        if (volumeSum !== 0) {
          row.cmf = adVolumeSum / volumeSum
        }
      }
    }
  })
}

export default chaikinMoneyFlow
