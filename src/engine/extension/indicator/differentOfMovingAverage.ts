import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Dma {
  dma?: number
  ama?: number
}

/**
 * DMA
 * 公式：DIF:MA(CLOSE,N1)-MA(CLOSE,N2);DIFMA:MA(DIF,M)
 */
const differentOfMovingAverage: IndicatorTemplate<Dma, number> = {
  name: 'DMA',
  shortName: 'DMA',
  calcParams: [10, 50, 10],
  figures: [
    { key: 'dma', title: 'DMA: ', type: 'line' },
    { key: 'ama', title: 'AMA: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const [short, long, average] = params
    const maxPeriod = Math.max(short, long)
    const state = { closeSum1: 0, closeSum2: 0, dmaSum: 0 }
    return {
      state,
      step: ({ close }, i, row) => {
        state.closeSum1 += close
        state.closeSum2 += close
        let ma1 = 0
        let ma2 = 0
        if (i >= short - 1) {
          ma1 = state.closeSum1 / short
          state.closeSum1 -= dataList[i - (short - 1)].close
        }
        if (i >= long - 1) {
          ma2 = state.closeSum2 / long
          state.closeSum2 -= dataList[i - (long - 1)].close
        }

        if (i >= maxPeriod - 1) {
          const dif = ma1 - ma2
          row.dma = dif
          state.dmaSum += dif
          if (i >= maxPeriod + average - 2) {
            row.ama = state.dmaSum / average
            state.dmaSum -= (rows[i - (average - 1)].dma ?? 0)
          }
        }
      }
    }
  })
}

export default differentOfMovingAverage
