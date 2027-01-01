import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Mtm {
  mtm?: number
  maMtm?: number
}

/**
 * mtm
 * 公式 MTM（N日）=C－CN
 */
const momentum: IndicatorTemplate<Mtm, number> = {
  name: 'MTM',
  shortName: 'MTM',
  calcParams: [12, 6],
  figures: [
    { key: 'mtm', title: 'MTM: ', type: 'line' },
    { key: 'maMtm', title: 'MAMTM: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, average] = params
    const state = { mtmSum: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        if (i < n) return
        row.mtm = close - dataList[i - n].close
        state.mtmSum += row.mtm
        if (i >= n + average - 1) {
          row.maMtm = state.mtmSum / average
          state.mtmSum -= (rows[i - (average - 1)].mtm ?? 0)
        }
      }
    }
  })
}

export default momentum
