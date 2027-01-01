import type { IndicatorTemplate } from '../../component/Indicator'

interface Rsi {
  rsi1?: number
  rsi2?: number
  rsi3?: number
}

/**
 * RSI
 * RSI = 100 - 100 / (1 + AVG(gains, N) / AVG(losses, N))
 * with Wilder's averages: the mean of the first N changes, then
 * AVG = (REF(AVG, 1) * (N - 1) + change) / N.
 *
 * rsiKernel in workers/TypedArrayIndicators.ts mirrors this arithmetic.
 */
const relativeStrengthIndex: IndicatorTemplate<Rsi, number> = {
  name: 'RSI',
  shortName: 'RSI',
  calcParams: [6, 12, 24],
  figures: [
    { key: 'rsi1', title: 'RSI1: ', type: 'line' },
    { key: 'rsi2', title: 'RSI2: ', type: 'line' },
    { key: 'rsi3', title: 'RSI3: ', type: 'line' }
  ],
  regenerateFigures: (params) => params.map((_, index) => {
    const num = index + 1
    return { key: `rsi${num}`, title: `RSI${num}: `, type: 'line' }
  }),
  calc: (dataList, indicator) => {
    const { calcParams: params, figures } = indicator
    const avgGains: number[] = params.map(() => 0)
    const avgLosses: number[] = params.map(() => 0)
    return dataList.map((candleData, dataIndex) => {
      const rsi: Rsi = {}
      const change = candleData.close - (dataList[dataIndex - 1] ?? candleData).close
      const gain = Math.max(change, 0)
      const loss = Math.max(-change, 0)
      params.forEach((period, index) => {
        if (dataIndex <= period) {
          avgGains[index] += gain / period
          avgLosses[index] += loss / period
        } else {
          avgGains[index] = (avgGains[index] * (period - 1) + gain) / period
          avgLosses[index] = (avgLosses[index] * (period - 1) + loss) / period
        }
        if (dataIndex >= period) {
          rsi[figures[index].key as keyof Rsi] = avgLosses[index] === 0
            ? 100
            : 100 - 100 / (1 + avgGains[index] / avgLosses[index])
        }
      })
      return rsi
    })
  }
}

export default relativeStrengthIndex
