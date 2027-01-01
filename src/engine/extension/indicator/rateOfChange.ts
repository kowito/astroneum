import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Roc {
  roc?: number
  maRoc?: number
}

/**
 * 变动率指标
 * 公式：ROC = (CLOSE - REF(CLOSE, N)) / REF(CLOSE, N)
 */
const rateOfChange: IndicatorTemplate<Roc, number> = {
  name: 'ROC',
  shortName: 'ROC',
  calcParams: [12, 6],
  figures: [
    { key: 'roc', title: 'ROC: ', type: 'line' },
    { key: 'maRoc', title: 'MAROC: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, average] = params
    const state = { rocSum: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        if (i < n) return
        const agoClose = dataList[i - n].close
        row.roc = agoClose !== 0 ? (close - agoClose) / agoClose * 100 : 0
        state.rocSum += row.roc
        if (i >= n + average - 1) {
          row.maRoc = state.rocSum / average
          state.rocSum -= (rows[i - (average - 1)].roc ?? 0)
        }
      }
    }
  })
}

export default rateOfChange
