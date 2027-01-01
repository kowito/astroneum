import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Avp {
  avp?: number
}

/**
 * average price
 */
const averagePrice: IndicatorTemplate<Avp> = {
  name: 'AVP',
  shortName: 'AVP',
  series: 'price',
  precision: 2,
  figures: [
    { key: 'avp', title: 'AVP: ', type: 'line' }
  ],
  calc: stepByStep(() => {
    const state = { totalTurnover: 0, totalVolume: 0 }
    return {
      state,
      step: (bar, _, row) => {
        const volume = bar.volume ?? 0
        // Without turnover, assume the bar's volume traded at its typical price.
        const turnover = bar.turnover ?? (bar.high + bar.low + bar.close) / 3 * volume
        state.totalTurnover += turnover
        state.totalVolume += volume
        if (state.totalVolume !== 0) {
          row.avp = state.totalTurnover / state.totalVolume
        }
      }
    }
  })
}

export default averagePrice
