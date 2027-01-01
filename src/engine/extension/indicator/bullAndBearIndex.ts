import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Bbi {
  bbi?: number
}

/**
 * 多空指标
 * 公式: BBI = (MA(CLOSE, M) + MA(CLOSE, N) + MA(CLOSE, O) + MA(CLOSE, P)) / 4
 * With a different number of periods, the average of that many MAs.
 *
 */
const bullAndBearIndex: IndicatorTemplate<Bbi, number> = {
  name: 'BBI',
  shortName: 'BBI',
  series: 'price',
  precision: 2,
  calcParams: [3, 6, 12, 24],
  shouldOhlc: true,
  figures: [
    { key: 'bbi', title: 'BBI: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const maxPeriod = Math.max(...params)
    const state = { closeSums: params.map(() => 0), mas: params.map(() => 0) }
    return {
      state,
      step: ({ close }, i, row) => {
        const { closeSums, mas } = state
        params.forEach((p, index) => {
          closeSums[index] += close
          if (i >= p - 1) {
            mas[index] = closeSums[index] / p
            closeSums[index] -= dataList[i - (p - 1)].close
          }
        })
        if (i >= maxPeriod - 1) {
          let maSum = 0
          mas.forEach(ma => {
            maSum += ma
          })
          row.bbi = maSum / params.length
        }
      }
    }
  })
}

export default bullAndBearIndex
