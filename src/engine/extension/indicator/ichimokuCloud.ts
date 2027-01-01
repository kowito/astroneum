import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

/**
 * Ichimoku Cloud (一目均衡表)
 *
 * Tenkan-sen (Conversion Line)  = (9-period high + 9-period low) / 2
 * Kijun-sen   (Base Line)       = (26-period high + 26-period low) / 2
 * Senkou Span A (Leading Span A) = (Tenkan + Kijun) / 2, shifted 26 periods ahead
 * Senkou Span B (Leading Span B) = (52-period high + 52-period low) / 2, shifted 26 ahead
 * Chikou Span (Lagging Span)     = Close shifted 26 periods behind
 *
 * Default periods: 9, 26, 52
 */

interface Ichimoku {
  tenkan?: number
  kijun?: number
  senkouA?: number
  senkouB?: number
  chikou?: number
}

const ichimokuCloud: IndicatorTemplate<Ichimoku, number> = {
  name: 'Ichimoku',
  shortName: 'Ichimoku',
  series: 'price',
  calcParams: [9, 26, 52],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'tenkan', title: 'Tenkan: ', type: 'line' },
    { key: 'kijun', title: 'Kijun: ', type: 'line' },
    { key: 'senkouA', title: 'SenkouA: ', type: 'line' },
    { key: 'senkouB', title: 'SenkouB: ', type: 'line' },
    { key: 'chikou', title: 'Chikou: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [tenkanPeriod, kijunPeriod, senkouBPeriod] = params
    const spanB: Array<number | undefined> = []

    /** (highest high + lowest low) / 2 over `period`, or undefined while there are fewer bars. */
    const middle = (i: number, period: number): number | undefined => {
      if (i < period - 1) return undefined
      let highMax = -Infinity
      let lowMin = Infinity
      for (let j = i - (period - 1); j <= i; j++) {
        highMax = Math.max(highMax, dataList[j].high)
        lowMin = Math.min(lowMin, dataList[j].low)
      }
      return (highMax + lowMin) / 2
    }
    return {
      state: {},
      step: ({ close }, i, row) => {
        const tenkan = middle(i, tenkanPeriod)
        if (tenkan !== undefined) row.tenkan = tenkan
        const kijun = middle(i, kijunPeriod)
        if (kijun !== undefined) row.kijun = kijun
        spanB[i] = middle(i, senkouBPeriod)

        if (i < kijunPeriod) return
        // Chikou Span: current close plotted kijunPeriod bars in the past
        const source = rows[i - kijunPeriod]
        source.chikou = close
        // Both Senkou spans are plotted kijunPeriod bars ahead of the bar they are computed on
        if (source.tenkan !== undefined && source.kijun !== undefined) {
          row.senkouA = (source.tenkan + source.kijun) / 2
        }
        const senkouB = spanB[i - kijunPeriod]
        if (senkouB !== undefined) row.senkouB = senkouB
      }
    }
  })
}

export default ichimokuCloud
