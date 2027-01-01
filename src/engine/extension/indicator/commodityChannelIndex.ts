import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Cci {
  cci?: number
}

/**
 * CCI
 * CCI（N日）=（TP－MA）÷MD÷0.015
 * 其中，TP=（最高价+最低价+收盘价）÷3
 * MA=近N日TP价的累计之和÷N
 * MD=近N日TP - 当前MA绝对值的累计之和÷N
 *
 */
const commodityChannelIndex: IndicatorTemplate<Cci, number> = {
  name: 'CCI',
  shortName: 'CCI',
  calcParams: [20],
  figures: [
    { key: 'cci', title: 'CCI: ', type: 'line' }
  ],
  calc: stepByStep(({ params }) => {
    const p = params[0] - 1
    const tpList: number[] = []
    return {
      state: {},
      step: ({ high, low, close }, i, row) => {
        const tp = (high + low + close) / 3
        tpList[i] = tp
        if (i < p) return
        // Measured from the current price, so that a flat window is exactly zero.
        let offsetSum = 0
        for (let j = i - p; j <= i; j++) {
          offsetSum += tpList[j] - tp
        }
        const maOffset = offsetSum / params[0]
        let sum = 0
        for (let j = i - p; j <= i; j++) {
          sum += Math.abs(tpList[j] - tp - maOffset)
        }
        const md = sum / params[0]
        row.cci = md !== 0 ? -maOffset / md / 0.015 : 0
      }
    }
  })
}

export default commodityChannelIndex
