import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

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
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, average] = params
    const state = { vrSum: 0 }
    return {
      state,
      step: (_, i, row) => {
        if (i < n - 1) return
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let uvs = 0
        let dvs = 0
        let pvs = 0
        for (let j = i - (n - 1); j <= i; j++) {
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
        row.vr = dvs + halfPvs === 0 ? 0 : (uvs + halfPvs) / (dvs + halfPvs) * 100
        state.vrSum += row.vr
        if (i >= n + average - 2) {
          row.maVr = state.vrSum / average
          state.vrSum -= (rows[i - (average - 1)].vr ?? 0)
        }
      }
    }
  })
}

export default volumeRatio
