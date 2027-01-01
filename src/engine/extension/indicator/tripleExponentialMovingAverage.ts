import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Tema {
  tema?: number
}

/**
 * TEMA - Triple Exponential Moving Average
 *
 * EMA1 = EMA(CLOSE, N)
 * EMA2 = EMA(EMA1, N)
 * EMA3 = EMA(EMA2, N)
 * TEMA = 3 * EMA1 - 3 * EMA2 + EMA3
 */
const tripleExponentialMovingAverage: IndicatorTemplate<Tema, number> = {
  name: 'TEMA',
  shortName: 'TEMA',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'tema', title: 'TEMA: ', type: 'line' }
  ],
  calc: stepByStep(({ params }) => {
    const n = params[0]
    const state = { closeSum: 0, ema1: 0, ema2: 0, ema3: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        state.closeSum += close
        if (i < n - 1) return
        if (i > n - 1) {
          state.ema1 = (2 * close + (n - 1) * state.ema1) / (n + 1)
          state.ema2 = (2 * state.ema1 + (n - 1) * state.ema2) / (n + 1)
          state.ema3 = (2 * state.ema2 + (n - 1) * state.ema3) / (n + 1)
        } else {
          state.ema1 = state.closeSum / n
          state.ema2 = state.ema1
          state.ema3 = state.ema1
        }
        row.tema = 3 * state.ema1 - 3 * state.ema2 + state.ema3
      }
    }
  })
}

export default tripleExponentialMovingAverage
