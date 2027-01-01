import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Psy {
  psy?: number
  maPsy?: number
}

/**
 * PSY
 * 公式：PSY=N日内的上涨天数/N×100%。
 */
const psychologicalLine: IndicatorTemplate<Psy, number> = {
  name: 'PSY',
  shortName: 'PSY',
  calcParams: [12, 6],
  figures: [
    { key: 'psy', title: 'PSY: ', type: 'line' },
    { key: 'maPsy', title: 'MAPSY: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, average] = params
    const upList: number[] = []
    const state = { upCount: 0, psySum: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const prevClose = (dataList[i - 1] ?? bar).close
        const upFlag = bar.close - prevClose > 0 ? 1 : 0
        upList[i] = upFlag
        state.upCount += upFlag
        if (i < n - 1) return
        row.psy = state.upCount / n * 100
        state.psySum += row.psy
        if (i >= n + average - 2) {
          row.maPsy = state.psySum / average
          state.psySum -= (rows[i - (average - 1)].psy ?? 0)
        }
        state.upCount -= upList[i - (n - 1)]
      }
    }
  })
}

export default psychologicalLine
