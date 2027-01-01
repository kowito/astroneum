import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Hv {
  hv?: number
}

/**
 * HV - Historical Volatility
 *
 * Annualized volatility calculated from log returns.
 *
 * R_i = LN(CLOSE_i / CLOSE_{i-1})
 * HV = STDEV(R, N) * SQRT(252)
 *
 * The result is expressed as annualized volatility (e.g., 0.25 = 25%).
 */
const historicalVolatility: IndicatorTemplate<Hv, number> = {
  name: 'HV',
  shortName: 'HV',
  calcParams: [20],
  precision: 4,
  figures: [
    { key: 'hv', title: 'HV: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const logReturns: number[] = []
    return {
      state: {},
      step: ({ close }, i, row) => {
        const prevClose = dataList[i - 1]?.close ?? 0
        logReturns[i] = prevClose !== 0 ? Math.log(close / prevClose) : 0
        // A sample deviation needs at least two returns
        if (n > 1 && i >= n) {
          let sum = 0
          for (let j = i - n + 1; j <= i; j++) {
            sum += logReturns[j]
          }
          const mean = sum / n
          let sumSqDiff = 0
          for (let j = i - n + 1; j <= i; j++) {
            sumSqDiff += (logReturns[j] - mean) ** 2
          }
          const stdDev = Math.sqrt(sumSqDiff / (n - 1))
          row.hv = stdDev * Math.sqrt(252)
        }
      }
    }
  })
}

export default historicalVolatility
