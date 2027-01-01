import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Pvt {
  pvt?: number
}

/**
 * 价量趋势指标
 * 公式:
 * X = (CLOSE - REF(CLOSE, 1)) / REF(CLOSE, 1) * VOLUME
 * PVT = SUM(X)
 *
 */
const priceAndVolumeTrend: IndicatorTemplate<Pvt> = {
  name: 'PVT',
  shortName: 'PVT',
  figures: [
    { key: 'pvt', title: 'PVT: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList }) => {
    const state = { sum: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const { close } = bar
        const volume = bar.volume ?? 1
        const prevClose = (dataList[i - 1] ?? bar).close
        let x = 0
        if (prevClose !== 0) {
          x = (close - prevClose) / prevClose * volume
        }
        state.sum += x
        row.pvt = state.sum
      }
    }
  })
}

export default priceAndVolumeTrend
