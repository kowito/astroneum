import type { IndicatorTemplate } from '../../component/Indicator'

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
  calc: (dataList, indicator) => {
    const params = indicator.calcParams
    let emSum = 0
    const emList: number[] = []
    let emvSum = 0
    const emvList: number[] = []
    return dataList.map((candleData, i) => {
      const emv: Emv = {}
      if (i > 0) {
        const prevCandleData = dataList[i - 1]
        const high = candleData.high
        const low = candleData.low
        const volume = candleData.volume ?? 0
        const distanceMoved = (high + low) / 2 - (prevCandleData.high + prevCandleData.low) / 2

        let em = 0
        if (volume !== 0 && high - low !== 0) {
          const ratio = volume / 100000000 / (high - low)
          em = distanceMoved / ratio
        }
        emSum += em
        emList.push(em)
        if (i >= params[0]) {
          emv.emv = emSum
          emSum -= emList[i - params[0]]
          emvSum += emv.emv
          emvList.push(emv.emv)
          if (emvList.length >= params[1]) {
            emv.maEmv = emvSum / params[1]
            emvSum -= emvList[emvList.length - params[1]]
          }
        }
      }
      return emv
    })
  }
}

export default easeOfMovementValue
