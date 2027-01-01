import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Adx {
  adx?: number
}

/**
 * ADX - Average Directional Index (standalone)
 *
 * Measures trend strength (not direction).
 * Values: 0-25 weak trend, 25-50 strong trend, 50-75 very strong, 75+ extremely strong.
 *
 * MTR  := EMA(MAX(HIGH-LOW, ABS(HIGH-REF(CLOSE,1)), ABS(REF(CLOSE,1)-LOW)), N)
 * HD   := HIGH - REF(HIGH, 1)
 * LD   := REF(LOW, 1) - LOW
 * DMP  := EMA(IF(HD>0 AND HD>LD, HD, 0), N)
 * DMM  := EMA(IF(LD>0 AND LD>HD, LD, 0), N)
 * PDI  := DMP * 100 / MTR
 * MDI  := DMM * 100 / MTR
 * DX   := ABS(MDI - PDI) / (MDI + PDI) * 100
 * ADX  := EMA(DX, N)
 */
const averageDirectionalIndex: IndicatorTemplate<Adx, number> = {
  name: 'ADX',
  shortName: 'ADX',
  calcParams: [14],
  precision: 2,
  figures: [
    { key: 'adx', title: 'ADX: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const state = { trSum: 0, hSum: 0, lSum: 0, mtr: 0, dmp: 0, dmm: 0, dxSum: 0, adx: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const prev = dataList[i - 1] ?? bar
        const { high, low } = bar
        const hl = high - low
        const hcy = Math.abs(high - prev.close)
        const lcy = Math.abs(prev.close - low)
        const hhy = high - prev.high
        const lyl = prev.low - low

        const tr = Math.max(hl, hcy, lcy)
        const h = (hhy > 0 && hhy > lyl) ? hhy : 0
        const l = (lyl > 0 && lyl > hhy) ? lyl : 0

        state.trSum += tr
        state.hSum += h
        state.lSum += l

        if (i < n - 1) return
        if (i > n - 1) {
          state.mtr = state.mtr - state.mtr / n + tr
          state.dmp = state.dmp - state.dmp / n + h
          state.dmm = state.dmm - state.dmm / n + l
        } else {
          state.mtr = state.trSum
          state.dmp = state.hSum
          state.dmm = state.lSum
        }

        let pdi = 0
        let mdi = 0
        if (state.mtr !== 0) {
          pdi = state.dmp * 100 / state.mtr
          mdi = state.dmm * 100 / state.mtr
        }

        let dx = 0
        if (mdi + pdi !== 0) {
          dx = Math.abs(mdi - pdi) / (mdi + pdi) * 100
        }
        state.dxSum += dx

        if (i >= n * 2 - 2) {
          if (i > n * 2 - 2) {
            state.adx = (state.adx * (n - 1) + dx) / n
          } else {
            state.adx = state.dxSum / n
          }
          row.adx = state.adx
        }
      }
    }
  })
}

export default averageDirectionalIndex
