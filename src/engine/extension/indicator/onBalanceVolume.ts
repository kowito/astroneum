import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Obv {
  obv?: number
  maObv?: number
}

/**
 * OBV
 * OBV = REF(OBV) + sign * V
 */
const onBalanceVolume: IndicatorTemplate<Obv, number> = {
  name: 'OBV',
  shortName: 'OBV',
  calcParams: [30],
  figures: [
    { key: 'obv', title: 'OBV: ', type: 'line' },
    { key: 'maObv', title: 'MAOBV: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const n = params[0]
    const state = { obvSum: 0, obv: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const prevClose = (dataList[i - 1] ?? bar).close
        if (bar.close < prevClose) {
          state.obv -= (bar.volume ?? 0)
        } else if (bar.close > prevClose) {
          state.obv += (bar.volume ?? 0)
        }
        row.obv = state.obv
        state.obvSum += state.obv
        if (i >= n - 1) {
          row.maObv = state.obvSum / n
          state.obvSum -= (rows[i - (n - 1)].obv ?? 0)
        }
      }
    }
  })
}

export default onBalanceVolume
