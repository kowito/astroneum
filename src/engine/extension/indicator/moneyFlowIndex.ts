import type { IndicatorTemplate } from '../../component/Indicator'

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
  calc: (dataList, indicator) => {
    const params = indicator.calcParams
    const n = params[0]
    const typicalPrice = (i: number): number => (dataList[i].high + dataList[i].low + dataList[i].close) / 3
    const result: Mfi[] = []
    dataList.forEach((_, i) => {
      const mfiResult: Mfi = {}
      if (i >= n - 1) {
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let pmfSum = 0
        let nmfSum = 0
        for (let j = Math.max(1, i - (n - 1)); j <= i; j++) {
          const tp = typicalPrice(j)
          const prevTp = typicalPrice(j - 1)
          const mf = tp * (dataList[j].volume ?? 0)
          if (tp > prevTp) {
            pmfSum += mf
          } else if (tp < prevTp) {
            nmfSum += mf
          }
        }

        if (nmfSum !== 0 && pmfSum + nmfSum !== 0) {
          const mfr = pmfSum / nmfSum
          mfiResult.mfi = 100 - 100 / (1 + mfr)
        } else if (pmfSum === 0 && nmfSum === 0) {
          mfiResult.mfi = 50
        } else if (pmfSum === 0) {
          mfiResult.mfi = 0
        } else {
          mfiResult.mfi = 100
        }
      }
      result.push(mfiResult)
    })
    return result
  }
}

export default moneyFlowIndex
