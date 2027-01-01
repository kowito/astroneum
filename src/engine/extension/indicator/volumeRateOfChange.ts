import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Vroc {
  vroc?: number
}

/**
 * VROC - Volume Rate of Change
 *
 * Measures the percentage change in volume over N periods.
 * VROC = (VOLUME - REF(VOLUME, N)) / REF(VOLUME, N) * 100
 */
const volumeRateOfChange: IndicatorTemplate<Vroc, number> = {
  name: 'VROC',
  shortName: 'VROC',
  calcParams: [14],
  precision: 2,
  figures: [
    { key: 'vroc', title: 'VROC: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    return {
      state: {},
      step: (bar, i, row) => {
        if (i < n) return
        const prevVolume = dataList[i - n].volume ?? 0
        const currentVolume = bar.volume ?? 0
        if (prevVolume !== 0) {
          row.vroc = ((currentVolume - prevVolume) / prevVolume) * 100
        }
      }
    }
  })
}

export default volumeRateOfChange
