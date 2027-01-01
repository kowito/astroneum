import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Dc {
  up?: number
  mid?: number
  dn?: number
}

/**
 * DC - Donchian Channels
 *
 * Upper Channel = Highest High over N periods
 * Middle Channel = (Highest High + Lowest Low) / 2
 * Lower Channel = Lowest Low over N periods
 *
 * Default period: 20
 */
const donchianChannels: IndicatorTemplate<Dc, number> = {
  name: 'DC',
  shortName: 'DC',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'up', title: 'UP: ', type: 'line' },
    { key: 'mid', title: 'MID: ', type: 'line' },
    { key: 'dn', title: 'DN: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    return {
      state: {},
      step: (_, i, row) => {
        if (i < n - 1) return
        let highMax = -Infinity
        let lowMin = Infinity
        for (let j = i - (n - 1); j <= i; j++) {
          highMax = Math.max(highMax, dataList[j].high)
          lowMin = Math.min(lowMin, dataList[j].low)
        }
        row.up = highMax
        row.dn = lowMin
        row.mid = (highMax + lowMin) / 2
      }
    }
  })
}

export default donchianChannels
