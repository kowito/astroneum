import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Trix {
  trix?: number
  maTrix?: number
}

/**
 * trix
 *
 * TR=收盘价的N日指数移动平均的N日指数移动平均的N日指数移动平均；
 * TRIX=(TR-昨日TR)/昨日TR*100；
 * MATRIX=TRIX的M日简单移动平均；
 * 默认参数N设为12，默认参数M设为9；
 * 默认参数12、9
 * 公式：MTR:=EMA(EMA(EMA(CLOSE,N),N),N)
 * TRIX:(MTR-REF(MTR,1))/REF(MTR,1)*100;
 * TRMA:MA(TRIX,M)
 *
 */
const tripleExponentiallySmoothedAverage: IndicatorTemplate<Trix, number> = {
  name: 'TRIX',
  shortName: 'TRIX',
  calcParams: [12, 9],
  figures: [
    { key: 'trix', title: 'TRIX: ', type: 'line' },
    { key: 'maTrix', title: 'MATRIX: ', type: 'line' }
  ],
  calc: stepByStep(({ rows, params }) => {
    const [n, average] = params
    const state = { closeSum: 0, ema1: 0, ema2: 0, oldTr: 0, ema1Sum: 0, ema2Sum: 0, trixSum: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        state.closeSum += close
        if (i < n - 1) return
        if (i > n - 1) {
          state.ema1 = (2 * close + (n - 1) * state.ema1) / (n + 1)
        } else {
          state.ema1 = state.closeSum / n
        }
        state.ema1Sum += state.ema1

        if (i < n * 2 - 2) return
        if (i > n * 2 - 2) {
          state.ema2 = (2 * state.ema1 + (n - 1) * state.ema2) / (n + 1)
        } else {
          state.ema2 = state.ema1Sum / n
        }
        state.ema2Sum += state.ema2

        if (i < n * 3 - 3) return
        if (i > n * 3 - 3) {
          const tr = (2 * state.ema2 + (n - 1) * state.oldTr) / (n + 1)
          row.trix = (tr - state.oldTr) / state.oldTr * 100
          state.oldTr = tr
          state.trixSum += row.trix
          if (i >= n * 3 + average - 3) {
            row.maTrix = state.trixSum / average
            state.trixSum -= (rows[i - (average - 1)].trix ?? 0)
          }
        } else {
          // The first TR has no previous one to compare with
          state.oldTr = state.ema2Sum / n
        }
      }
    }
  })
}

export default tripleExponentiallySmoothedAverage
