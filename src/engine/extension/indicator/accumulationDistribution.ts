import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Ad {
  ad?: number
}

/**
 * A/D - Accumulation / Distribution Line
 *
 * CLV = ((CLOSE - LOW) - (HIGH - CLOSE)) / (HIGH - LOW)
 * AD = PREV_AD + CLV * VOLUME
 */
const accumulationDistribution: IndicatorTemplate<Ad, number> = {
  name: 'A/D',
  shortName: 'A/D',
  precision: 2,
  shouldFormatBigNumber: true,
  figures: [
    { key: 'ad', title: 'A/D: ', type: 'line' }
  ],
  calc: stepByStep(() => {
    const state = { ad: 0 }
    return {
      state,
      step: (bar, _, row) => {
        const { high, low, close } = bar
        const volume = bar.volume ?? 0
        if (high !== low) {
          const clv = ((close - low) - (high - close)) / (high - low)
          state.ad += clv * volume
        }
        row.ad = state.ad
      }
    }
  })
}

export default accumulationDistribution
