import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface LinReg {
  linreg?: number
  slope?: number
}

/**
 * LinReg - Linear Regression Line
 *
 * Fits a least-squares regression line to close prices over N periods.
 * The line value at the current bar is returned.
 *
 * y = slope * x + intercept
 * where x = N (most recent bar in the window)
 */
const linearRegression: IndicatorTemplate<LinReg, number> = {
  name: 'LinReg',
  shortName: 'LinReg',
  series: 'price',
  calcParams: [20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'linreg', title: 'LinReg: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    return {
      state: {},
      step: (_, i, row) => {
        if (i < n - 1) return
        let sumX = 0
        let sumY = 0
        let sumXy = 0
        let sumX2 = 0
        for (let j = 0; j < n; j++) {
          const x = j + 1
          const y = dataList[i - (n - 1) + j].close
          sumX += x
          sumY += y
          sumXy += x * y
          sumX2 += x * x
        }
        const slope = (n * sumXy - sumX * sumY) / (n * sumX2 - sumX * sumX)
        const intercept = (sumY - slope * sumX) / n
        row.linreg = slope * n + intercept
        row.slope = slope
      }
    }
  })
}

export default linearRegression
