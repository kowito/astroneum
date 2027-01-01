import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Dema {
  dema?: number
}

/**
 * DEMA - Double Exponential Moving Average
 *
 * EMA1 = EMA(CLOSE, N)
 * EMA2 = EMA(EMA1, N)
 * DEMA = 2 * EMA1 - EMA2
 */
const doubleExponentialMovingAverage: IndicatorTemplate<Dema, number> = {
  name: 'DEMA',
  shortName: 'DEMA',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'dema', title: 'DEMA: ', type: 'line' }
  ],
  calc: stepByStep(({ params }) => {
    const n = params[0]
    const state = { closeSum: 0, ema1: 0, ema2: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        state.closeSum += close
        if (i < n - 1) return
        if (i > n - 1) {
          state.ema1 = (2 * close + (n - 1) * state.ema1) / (n + 1)
          state.ema2 = (2 * state.ema1 + (n - 1) * state.ema2) / (n + 1)
        } else {
          state.ema1 = state.closeSum / n
          state.ema2 = state.ema1
        }
        row.dema = 2 * state.ema1 - state.ema2
      }
    }
  })
}

export default doubleExponentialMovingAverage
