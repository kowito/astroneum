import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Dmi {
  pdi?: number
  mdi?: number
  adx?: number
  adxr?: number
}

/**
 * DMI
 *
 * MTR:=EXPMEMA(MAX(MAX(HIGH-LOW,ABS(HIGH-REF(CLOSE,1))),ABS(REF(CLOSE,1)-LOW)),N)
 * HD :=HIGH-REF(HIGH,1);
 * LD :=REF(LOW,1)-LOW;
 * DMP:=EXPMEMA(IF(HD>0&&HD>LD,HD,0),N);
 * DMM:=EXPMEMA(IF(LD>0&&LD>HD,LD,0),N);
 *
 * PDI: DMP*100/MTR;
 * MDI: DMM*100/MTR;
 * ADX: EXPMEMA(ABS(MDI-PDI)/(MDI+PDI)*100,MM);
 * ADXR:EXPMEMA(ADX,MM);
 * 公式含义：
 * MTR赋值:最高价-最低价和最高价-昨收的绝对值的较大值和昨收-最低价的绝对值的较大值的N日指数平滑移动平均
 * HD赋值:最高价-昨日最高价
 * LD赋值:昨日最低价-最低价
 * DMP赋值:如果HD>0并且HD>LD,返回HD,否则返回0的N日指数平滑移动平均
 * DMM赋值:如果LD>0并且LD>HD,返回LD,否则返回0的N日指数平滑移动平均
 * 输出PDI:DMP*100/MTR
 * 输出MDI:DMM*100/MTR
 * 输出ADX:MDI-PDI的绝对值/(MDI+PDI)*100的MM日指数平滑移动平均
 * 输出ADXR:ADX的MM日指数平滑移动平均
 *
 */
const directionalMovementIndex: IndicatorTemplate<Dmi, number> = {
  name: 'DMI',
  shortName: 'DMI',
  calcParams: [14, 6],
  figures: [
    { key: 'pdi', title: 'PDI: ', type: 'line' },
    { key: 'mdi', title: 'MDI: ', type: 'line' },
    { key: 'adx', title: 'ADX: ', type: 'line' },
    { key: 'adxr', title: 'ADXR: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, back] = params
    const state = { trSum: 0, hSum: 0, lSum: 0, mtr: 0, dmp: 0, dmm: 0, dxSum: 0, adx: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const prev = dataList[i - 1] ?? bar
        const { high, low } = bar
        const hl = high - low
        const hcy = Math.abs(high - prev.close)
        const lcy = Math.abs(prev.close - low)
        const hhy = high - prev.high
        const lyl = prev.low - low
        const tr = Math.max(Math.max(hl, hcy), lcy)
        const h = (hhy > 0 && hhy > lyl) ? hhy : 0
        const l = (lyl > 0 && lyl > hhy) ? lyl : 0
        state.trSum += tr
        state.hSum += h
        state.lSum += l
        if (i < n - 1) return
        if (i > n - 1) {
          state.mtr = state.mtr - state.mtr / n + tr
          state.dmp = state.dmp - state.dmp / n + h
          state.dmm = state.dmm - state.dmm / n + l
        } else {
          state.mtr = state.trSum
          state.dmp = state.hSum
          state.dmm = state.lSum
        }
        let pdi = 0
        let mdi = 0
        if (state.mtr !== 0) {
          pdi = state.dmp * 100 / state.mtr
          mdi = state.dmm * 100 / state.mtr
        }
        row.pdi = pdi
        row.mdi = mdi
        let dx = 0
        if (mdi + pdi !== 0) {
          dx = Math.abs((mdi - pdi)) / (mdi + pdi) * 100
        }
        state.dxSum += dx
        if (i >= n * 2 - 2) {
          if (i > n * 2 - 2) {
            state.adx = (state.adx * (n - 1) + dx) / n
          } else {
            state.adx = state.dxSum / n
          }
          row.adx = state.adx
          if (i >= n * 2 + back - 3) {
            row.adxr = ((rows[i - (back - 1)].adx ?? 0) + state.adx) / 2
          }
        }
      }
    }
  })
}

export default directionalMovementIndex
