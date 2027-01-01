import type { CandleData } from '../../common/Data'
import { createDayDetector } from '../../common/utils/tradingDay'
import type { IndicatorTemplate } from '../../component/Indicator'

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

function isIntraday (dataList: CandleData[]): boolean {
  return dataList.some((bar, i) => i > 0 && bar.timestamp - dataList[i - 1].timestamp < DAILY_SPACING)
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
  calc: (dataList, _indicator, chart) => {
    const startsDay = isIntraday(dataList) ? createDayDetector(chart?.symbol?.timezone) : () => false
    let cumTypicalVolume = 0
    let cumVolume = 0
    return dataList.map((candleData) => {
      const vwapResult: Vwap = {}
      if (startsDay(candleData.timestamp)) {
        cumTypicalVolume = 0
        cumVolume = 0
      }
      const volume = candleData.volume ?? 0
      const typicalPrice = (candleData.high + candleData.low + candleData.close) / 3
      cumTypicalVolume += typicalPrice * volume
      cumVolume += volume
      if (cumVolume !== 0) {
        vwapResult.vwap = cumTypicalVolume / cumVolume
      }
      return vwapResult
    })
  }
}

export default volumeWeightedAveragePrice
