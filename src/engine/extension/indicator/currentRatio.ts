import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Cr {
  cr?: number
  ma1?: number
  ma2?: number
  ma3?: number
  ma4?: number
}

/**
 * MID:=REF(HIGH+LOW,1)/2;
 * CR:SUM(MAX(0,HIGH-MID),N)/SUM(MAX(0,MID-LOW),N)*100;
 * MA1:REF(MA(CR,M1),M1/2.5+1);
 * MA2:REF(MA(CR,M2),M2/2.5+1);
 * MA3:REF(MA(CR,M3),M3/2.5+1);
 * MA4:REF(MA(CR,M4),M4/2.5+1);
 * MID赋值:(昨日最高价+昨日最低价)/2
 * 输出带状能量线:0和最高价-MID的较大值的N日累和/0和MID-最低价的较大值的N日累和*100
 * 输出MA1:M1(5)/2.5+1日前的CR的M1(5)日简单移动平均
 * 输出MA2:M2(10)/2.5+1日前的CR的M2(10)日简单移动平均
 * 输出MA3:M3(20)/2.5+1日前的CR的M3(20)日简单移动平均
 * 输出MA4:M4/2.5+1日前的CR的M4日简单移动平均
 *
 */
const currentRatio: IndicatorTemplate<Cr, number> = {
  name: 'CR',
  shortName: 'CR',
  calcParams: [26, 10, 20, 40, 60],
  figures: [
    { key: 'cr', title: 'CR: ', type: 'line' },
    { key: 'ma1', title: 'MA1: ', type: 'line' },
    { key: 'ma2', title: 'MA2: ', type: 'line' },
    { key: 'ma3', title: 'MA3: ', type: 'line' },
    { key: 'ma4', title: 'MA4: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const n = params[0]
    // Every average is plotted `forward` bars after the one it ends at.
    const averages = (['ma1', 'ma2', 'ma3', 'ma4'] as const).map((key, k) => {
      const period = params[k + 1]
      return { key, period, forward: Math.ceil(period / 2.5 + 1), first: n + period - 2, values: [] as number[] }
    })
    const state = { sums: averages.map(() => 0) }

    const prevMid = (i: number): number => {
      const prevData = dataList[i - 1] ?? dataList[i]
      return (prevData.high + prevData.low) / 2
    }
    return {
      state,
      step: (_, i, row) => {
        if (i < n - 1) return
        // Summed per bar, not rolled: float residue left by a rolling sum is not zero when the window is.
        let highSubPreMidSum = 0
        let preMidSubLowSum = 0
        for (let j = i - (n - 1); j <= i; j++) {
          const mid = prevMid(j)
          highSubPreMidSum += Math.max(0, dataList[j].high - mid)
          preMidSubLowSum += Math.max(0, mid - dataList[j].low)
        }
        const cr = preMidSubLowSum !== 0 ? highSubPreMidSum / preMidSubLowSum * 100 : 0
        row.cr = cr
        averages.forEach(({ key, period, forward, first, values }, k) => {
          state.sums[k] += cr
          if (i >= first) {
            values[i - first] = state.sums[k] / period
            if (i >= first + forward - 1) {
              row[key] = values[i - first - forward]
            }
            state.sums[k] -= (rows[i - (period - 1)].cr ?? 0)
          }
        })
      }
    }
  })
}
export default currentRatio
