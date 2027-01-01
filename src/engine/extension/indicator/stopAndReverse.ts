import { formatValue } from '../../common/utils/format'

import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Sar {
  sar?: number
  high: number
  low: number
}

const stopAndReverse: IndicatorTemplate<Sar, number> = {
  name: 'SAR',
  shortName: 'SAR',
  series: 'price',
  calcParams: [2, 2, 20],
  precision: 2,
  shouldOhlc: true,
  figures: [
    {
      key: 'sar',
      title: 'SAR: ',
      type: 'circle',
      styles: ({ data, indicator, defaultStyles }) => {
        const { current } = data
        const sar = current?.sar ?? Number.MIN_SAFE_INTEGER
        const halfHL = ((current?.high ?? 0) + (current?.low ?? 0)) / 2
        const color = sar < halfHL
          ? formatValue(indicator.styles, 'circles[0].upColor', (defaultStyles!.circles)[0].upColor) as string
          : formatValue(indicator.styles, 'circles[0].downColor', (defaultStyles!.circles)[0].downColor) as string
        return { color }
      }
    }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const startAf = params[0] / 100
    const step = params[1] / 100
    const maxAf = params[2] / 100

    const state = {
      // 加速因子
      af: startAf,
      // 极值
      ep: -100,
      // 判断是上涨还是下跌  false：下跌
      isIncreasing: false,
      sar: 0
    }
    return {
      state,
      step: ({ high, low }, i, row) => {
        // 上一个周期的sar
        const preSar = state.sar
        const previous = dataList[Math.max(1, i) - 1]
        if (state.isIncreasing) {
          // 上涨
          if (state.ep === -100) {
            // 重新初始化值
            state.ep = high
            state.af = startAf
          } else if (state.ep < high) {
            state.ep = high
            state.af = Math.min(state.af + step, maxAf)
          }
          state.sar = preSar + state.af * (state.ep - preSar)
          const lowMin = Math.min(previous.low, low)
          if (state.sar > low) {
            state.sar = state.ep
            // 重新初始化值
            state.ep = -100
            state.isIncreasing = !state.isIncreasing
          } else if (state.sar > lowMin) {
            state.sar = lowMin
          }
        } else {
          if (state.ep === -100) {
            // 重新初始化值
            state.ep = low
            state.af = startAf
          } else if (state.ep > low) {
            state.ep = low
            state.af = Math.min(state.af + step, maxAf)
          }
          state.sar = preSar + state.af * (state.ep - preSar)
          const highMax = Math.max(previous.high, high)
          if (state.sar < high) {
            state.sar = state.ep
            // 重新初始化值
            state.ep = -100
            state.isIncreasing = !state.isIncreasing
          } else if (state.sar < highMax) {
            state.sar = highMax
          }
        }
        row.high = high
        row.low = low
        row.sar = state.sar
      }
    }
  })
}

export default stopAndReverse
