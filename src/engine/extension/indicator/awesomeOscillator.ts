import { formatValue } from '../../common/utils/format'

import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Ao {
  ao?: number
}

const awesomeOscillator: IndicatorTemplate<Ao, number> = {
  name: 'AO',
  shortName: 'AO',
  calcParams: [5, 34],
  figures: [{
    key: 'ao',
    title: 'AO: ',
    type: 'bar',
    baseValue: 0,
    styles: ({ data, indicator, defaultStyles }) => {
      const { prev, current } = data
      const prevAo = prev?.ao ?? Number.MIN_SAFE_INTEGER
      const currentAo = current?.ao ?? Number.MIN_SAFE_INTEGER
      let color = ''
      if (currentAo > prevAo) {
        color = formatValue(indicator.styles, 'bars[0].upColor', (defaultStyles!.bars)[0].upColor) as string
      } else {
        color = formatValue(indicator.styles, 'bars[0].downColor', (defaultStyles!.bars)[0].downColor) as string
      }
      const style = currentAo > prevAo ? 'stroke' : 'fill'
      return { color, style, borderColor: color }
    }
  }],
  calc: stepByStep(({ dataList, params }) => {
    const [short, long] = params
    const maxPeriod = Math.max(short, long)
    const state = { shortSum: 0, longSum: 0, shortAverage: 0, longAverage: 0 }
    return {
      state,
      step: ({ high, low }, i, row) => {
        const midpointPrice = (low + high) / 2
        state.shortSum += midpointPrice
        state.longSum += midpointPrice
        if (i >= short - 1) {
          state.shortAverage = state.shortSum / short
          const exiting = dataList[i - (short - 1)]
          state.shortSum -= ((exiting.low + exiting.high) / 2)
        }
        if (i >= long - 1) {
          state.longAverage = state.longSum / long
          const exiting = dataList[i - (long - 1)]
          state.longSum -= ((exiting.low + exiting.high) / 2)
        }
        if (i >= maxPeriod - 1) {
          row.ao = state.shortAverage - state.longAverage
        }
      }
    }
  })
}

export default awesomeOscillator
