import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Emv {
  emv?: number
  maEmv?: number
}

/**
 *
 * EMV 简易波动指标
 * 公式：
 * A=（今日最高+今日最低）/2
 * B=（前日最高+前日最低）/2
 * C=今日最高-今日最低
 * EM=（A-B）*C/今日成交额
 * EMV=N日内EM的累和
 * MAEMV=EMV的M日的简单移动平均
 *
 */
const easeOfMovementValue: IndicatorTemplate<Emv, number> = {
  name: 'EMV',
  shortName: 'EMV',
  calcParams: [14, 9],
  figures: [
    { key: 'emv', title: 'EMV: ', type: 'line' },
    { key: 'maEmv', title: 'MAEMV: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, average] = params
    const first = Math.max(1, n)
    const emList: number[] = []
    const state = { emSum: 0, emvSum: 0 }
    return {
      state,
      step: ({ high, low, volume: barVolume }, i, row) => {
        if (i === 0) return
        const prevCandleData = dataList[i - 1]
        const volume = barVolume ?? 0
        const distanceMoved = (high + low) / 2 - (prevCandleData.high + prevCandleData.low) / 2
        let em = 0
        if (volume !== 0 && high - low !== 0) {
          const ratio = volume / 100000000 / (high - low)
          em = distanceMoved / ratio
        }
        state.emSum += em
        emList[i - 1] = em
        if (i >= first) {
          row.emv = state.emSum
          state.emSum -= emList[i - n]
          state.emvSum += row.emv
          if (i - first + 1 >= average) {
            row.maEmv = state.emvSum / average
            state.emvSum -= (rows[i - (average - 1)].emv ?? 0)
          }
        }
      }
    }
  })
}

export default easeOfMovementValue
