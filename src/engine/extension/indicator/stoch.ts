import type { CandleData } from '../../common/Data'
import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

import { getMaxMin } from '../../common/utils/number'

interface Kdj {
  k?: number
  d?: number
  j?: number
}

/**
 * KDJ
 *
 * 当日K值=2/3×前一日K值+1/3×当日RSV
 * 当日D值=2/3×前一日D值+1/3×当日K值
 * 若无前一日K 值与D值，则可分别用50来代替。
 * J值=3*当日K值-2*当日D值
 */
const stoch: IndicatorTemplate<Kdj, number> = {
  name: 'KDJ',
  shortName: 'KDJ',
  calcParams: [9, 3, 3],
  figures: [
    { key: 'k', title: 'K: ', type: 'line' },
    { key: 'd', title: 'D: ', type: 'line' },
    { key: 'j', title: 'J: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [n, kPeriod, dPeriod] = params
    return {
      state: {},
      step: ({ close }, i, row) => {
        if (i < n - 1) return
        const [hn, ln] = getMaxMin<CandleData>(dataList.slice(i - (n - 1), i + 1), 'high', 'low')
        const hnSubLn = hn - ln
        const rsv = (close - ln) / (hnSubLn === 0 ? 1 : hnSubLn) * 100
        const previous = rows[i - 1] as Kdj | undefined
        const k = ((kPeriod - 1) * (previous?.k ?? 50) + rsv) / kPeriod
        const d = ((dPeriod - 1) * (previous?.d ?? 50) + k) / dPeriod
        row.k = k
        row.d = d
        row.j = 3.0 * k - 2.0 * d
      }
    }
  })
}

export default stoch
