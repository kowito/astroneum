import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Kc {
  up?: number
  mid?: number
  dn?: number
}

/**
 * KC - Keltner Channels
 *
 * Middle Line = EMA(CLOSE, N)
 * True Range = MAX(HIGH - LOW, ABS(HIGH - REF(CLOSE, 1)), ABS(REF(CLOSE, 1) - LOW))
 * ATR = EMA(TR, N)
 * Upper Channel = Middle + Multiplier * ATR
 * Lower Channel = Middle - Multiplier * ATR
 *
 * Default params: [20, 1.5]
 */
const keltnerChannels: IndicatorTemplate<Kc, number> = {
  name: 'KC',
  shortName: 'KC',
  series: 'price',
  calcParams: [20, 1.5],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'up', title: 'UP: ', type: 'line' },
    { key: 'mid', title: 'MID: ', type: 'line' },
    { key: 'dn', title: 'DN: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const [n, multiplier] = params
    const state = { closeSum: 0, ema: 0, trSum: 0, atr: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const { high, low, close } = bar
        const prev = dataList[i - 1] ?? bar
        const tr = Math.max(
          high - low,
          Math.abs(high - prev.close),
          Math.abs(prev.close - low)
        )
        state.closeSum += close
        state.trSum += tr
        if (i < n - 1) return
        if (i > n - 1) {
          state.ema = (2 * close + (n - 1) * state.ema) / (n + 1)
          state.atr = (state.atr * (n - 1) + tr) / n
        } else {
          state.ema = state.closeSum / n
          state.atr = state.trSum / n
        }
        row.mid = state.ema
        row.up = state.ema + multiplier * state.atr
        row.dn = state.ema - multiplier * state.atr
      }
    }
  })
}

export default keltnerChannels
