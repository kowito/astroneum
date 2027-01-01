import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Atr {
  atr?: number
}

/**
 * ATR - Average True Range
 *
 * TR = MAX(HIGH - LOW, ABS(HIGH - REF(CLOSE, 1)), ABS(REF(CLOSE, 1) - LOW))
 * ATR = SMA(TR, N)
 */
const averageTrueRange: IndicatorTemplate<Atr, number> = {
  name: 'ATR',
  shortName: 'ATR',
  calcParams: [14],
  precision: 2,
  figures: [
    { key: 'atr', title: 'ATR: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const state = { trSum: 0, atr: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const prevClose = (dataList[i - 1] ?? bar).close
        const { high, low } = bar
        const hl = high - low
        const hc = Math.abs(high - prevClose)
        const lc = Math.abs(prevClose - low)
        const tr = Math.max(hl, hc, lc)
        state.trSum += tr
        if (i < n - 1) return
        if (i > n - 1) {
          state.atr = (state.atr * (n - 1) + tr) / n
        } else {
          state.atr = state.trSum / n
        }
        row.atr = state.atr
      }
    }
  })
}

export default averageTrueRange
