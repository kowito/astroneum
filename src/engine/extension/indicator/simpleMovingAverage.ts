import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Sma {
  sma?: number
}

/**
 * sma
 */
const simpleMovingAverage: IndicatorTemplate<Sma, number> = {
  name: 'SMA',
  shortName: 'SMA',
  series: 'price',
  calcParams: [12, 2],
  precision: 2,
  figures: [
    { key: 'sma', title: 'SMA: ', type: 'line' }
  ],
  shouldOhlc: true,
  calc: stepByStep(({ params }) => {
    const [n, weight] = params
    const state = { closeSum: 0, sma: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        state.closeSum += close
        if (i < n - 1) return
        if (i > n - 1) {
          state.sma = (close * weight + state.sma * (n - weight + 1)) / (n + 1)
        } else {
          state.sma = state.closeSum / n
        }
        row.sma = state.sma
      }
    }
  })
}

export default simpleMovingAverage
