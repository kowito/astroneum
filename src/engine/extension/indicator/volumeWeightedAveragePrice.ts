import type { CandleData } from '../../common/Data'
import { tradingDayEnd } from '../../common/utils/tradingDay'
import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Vwap {
  vwap?: number
}

/**
 * VWAP - Volume Weighted Average Price
 *
 * VWAP = SUM(PRICE_HL * VOLUME) / SUM(VOLUME)
 * Where PRICE_HL = (HIGH + LOW + CLOSE) / 3
 *
 * The sums start again with every trading day, in the time zone of the symbol.
 * Bars of a day or more have no day to start in and are summed up over the
 * whole chart.
 */
/** A little under a day, as daily bars are an hour closer when the clocks go forward. */
const DAILY_SPACING = 20 * 3_600_000

function isIntraday (dataList: CandleData[], first: number): boolean {
  for (let i = first; i < dataList.length; i++) {
    if (dataList[i].timestamp - dataList[i - 1].timestamp < DAILY_SPACING) return true
  }
  return false
}

const volumeWeightedAveragePrice: IndicatorTemplate<Vwap, number> = {
  name: 'VWAP',
  shortName: 'VWAP',
  series: 'price',
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'vwap', title: 'VWAP: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, context }) => {
    const intraday = isIntraday(dataList, 1)
    const state = { cumTypicalVolume: 0, cumVolume: 0, dayEnd: -Infinity }
    return {
      state,
      // Daily bars so far, and now they turn out to be intraday ones
      restart: first => !intraday && isIntraday(dataList, first),
      step: (bar, _, row) => {
        if (intraday && bar.timestamp >= state.dayEnd) {
          state.dayEnd = tradingDayEnd(bar.timestamp, context?.symbol?.timezone)
          state.cumTypicalVolume = 0
          state.cumVolume = 0
        }
        const volume = bar.volume ?? 0
        const typicalPrice = (bar.high + bar.low + bar.close) / 3
        state.cumTypicalVolume += typicalPrice * volume
        state.cumVolume += volume
        if (state.cumVolume !== 0) {
          row.vwap = state.cumTypicalVolume / state.cumVolume
        }
      }
    }
  })
}

export default volumeWeightedAveragePrice
