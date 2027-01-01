import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Mfi {
  mfi?: number
}

/**
 * MFI - Money Flow Index
 *
 * TP = (HIGH + LOW + CLOSE) / 3
 * MF = TP * VOLUME
 * PMF = sum of MF when TP > REF(TP, 1)
 * NMF = sum of MF when TP < REF(TP, 1)
 * MFR = PMF / NMF
 * MFI = 100 - 100 / (1 + MFR)
 */
const moneyFlowIndex: IndicatorTemplate<Mfi, number> = {
  name: 'MFI',
  shortName: 'MFI',
  calcParams: [14],
  precision: 2,
  figures: [
    { key: 'mfi', title: 'MFI: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const typicalPrices: number[] = []
    return {
      state: {},
      step: ({ high, low, close }, i, row) => {
        typicalPrices[i] = (high + low + close) / 3
        if (i < n - 1) return
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let pmfSum = 0
        let nmfSum = 0
        for (let j = Math.max(1, i - (n - 1)); j <= i; j++) {
          const tp = typicalPrices[j]
          const prevTp = typicalPrices[j - 1]
          const mf = tp * (dataList[j].volume ?? 0)
          if (tp > prevTp) {
            pmfSum += mf
          } else if (tp < prevTp) {
            nmfSum += mf
          }
        }
        if (nmfSum !== 0 && pmfSum + nmfSum !== 0) {
          const mfr = pmfSum / nmfSum
          row.mfi = 100 - 100 / (1 + mfr)
        } else if (pmfSum === 0 && nmfSum === 0) {
          row.mfi = 50
        } else if (pmfSum === 0) {
          row.mfi = 0
        } else {
          row.mfi = 100
        }
      }
    }
  })
}

export default moneyFlowIndex
