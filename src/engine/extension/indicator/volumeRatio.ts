import type { IndicatorTemplate } from '../../component/Indicator'

interface Vr {
  vr?: number
  maVr?: number
}

/**
 * VR
 * VR=（UVS+1/2PVS）/（DVS+1/2PVS）
 * 24天以来凡是股价上涨那一天的成交量都称为AV，将24天内的AV总和相加后称为UVS
 * 24天以来凡是股价下跌那一天的成交量都称为BV，将24天内的BV总和相加后称为DVS
 * 24天以来凡是股价不涨不跌，则那一天的成交量都称为CV，将24天内的CV总和相加后称为PVS
 *
 */
const volumeRatio: IndicatorTemplate<Vr, number> = {
  name: 'VR',
  shortName: 'VR',
  calcParams: [26, 6],
  figures: [
    { key: 'vr', title: 'VR: ', type: 'line' },
    { key: 'maVr', title: 'MAVR: ', type: 'line' }
  ],
  calc: (dataList, indicator) => {
    const params = indicator.calcParams
    let vrSum = 0
    const result: Vr[] = []
    dataList.forEach((_, i) => {
      const vr: Vr = {}
      result.push(vr) // first, as an average over one value reads this row
      if (i >= params[0] - 1) {
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let uvs = 0
        let dvs = 0
        let pvs = 0
        for (let j = i - (params[0] - 1); j <= i; j++) {
          const close = dataList[j].close
          const preClose = (dataList[j - 1] ?? dataList[j]).close
          const volume = dataList[j].volume ?? 0
          if (close > preClose) {
            uvs += volume
          } else if (close < preClose) {
            dvs += volume
          } else {
            pvs += volume
          }
        }
        const halfPvs = pvs / 2
        if (dvs + halfPvs === 0) {
          vr.vr = 0
        } else {
          vr.vr = (uvs + halfPvs) / (dvs + halfPvs) * 100
        }
        vrSum += vr.vr
        if (i >= params[0] + params[1] - 2) {
          vr.maVr = vrSum / params[1]
          vrSum -= (result[i - (params[1] - 1)].vr ?? 0)
        }
      }
    })
    return result
  }
}

export default volumeRatio
