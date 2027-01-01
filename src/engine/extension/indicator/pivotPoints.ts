import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Pp {
  pp?: number
  r1?: number
  r2?: number
  r3?: number
  s1?: number
  s2?: number
  s3?: number
}

/**
 * PP - Pivot Points (Classic)
 *
 * Pivot Point   = (HIGH + LOW + CLOSE) / 3
 * Resistance 1  = 2 * PP - LOW
 * Resistance 2  = PP + (HIGH - LOW)
 * Resistance 3  = HIGH + 2 * (PP - LOW)
 * Support 1     = 2 * PP - HIGH
 * Support 2     = PP - (HIGH - LOW)
 * Support 3     = LOW - 2 * (HIGH - PP)
 *
 * Pivot points are calculated from the previous period's OHLC.
 * The first bar has no prior period, so it yields no values.
 */
const pivotPoints: IndicatorTemplate<Pp, number> = {
  name: 'PP',
  shortName: 'PP',
  series: 'price',
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'pp', title: 'PP: ', type: 'line' },
    { key: 'r1', title: 'R1: ', type: 'line' },
    { key: 'r2', title: 'R2: ', type: 'line' },
    { key: 'r3', title: 'R3: ', type: 'line' },
    { key: 's1', title: 'S1: ', type: 'line' },
    { key: 's2', title: 'S2: ', type: 'line' },
    { key: 's3', title: 'S3: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList }) => ({
    state: {},
    step: (_, i, row) => {
      if (i === 0) return
      const { high, low, close } = dataList[i - 1]
      const pp = (high + low + close) / 3
      row.pp = pp
      row.r1 = 2 * pp - low
      row.r2 = pp + (high - low)
      row.r3 = high + 2 * (pp - low)
      row.s1 = 2 * pp - high
      row.s2 = pp - (high - low)
      row.s3 = low - 2 * (high - pp)
    }
  }))
}

export default pivotPoints
