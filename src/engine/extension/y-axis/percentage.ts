import { formatPrecision } from '../../common/utils/format'
import { isValid } from '../../common/utils/typeChecks'
import type { AxisTemplate } from '../../component/Axis'

const percentage: AxisTemplate = {
  name: 'percentage',
  minSpan: () => Math.pow(10, -2),
  displayValueToText: value => `${formatPrecision(value, 2)}%`,
  // Value and percent are linear in each other. When every visible price is the same the range
  // gives no slope, so it comes from the price itself.
  valueToRealValue: (value, { range }) => range.range === 0
    ? (range.from === 0 ? range.realFrom : (value - range.from) / range.from * 100 + range.realFrom)
    : (value - range.from) / range.range * range.realRange + range.realFrom,
  realValueToValue: (value, { range }) => range.realRange === 0
    ? (value - range.realFrom) / 100 * range.from + range.from
    : (value - range.realFrom) / range.realRange * range.range + range.from,
  createRange: ({ chart, defaultRange }) => {
    const candleDataList = chart.getDataList()
    const visibleRange = chart.getVisibleRange()
    const candleData = candleDataList[visibleRange.from]
    if (isValid(candleData) && candleData.close !== 0) {
      const { from, to, range } = defaultRange
      const realFrom = (defaultRange.from - candleData.close) / candleData.close * 100
      const realTo = (defaultRange.to - candleData.close) / candleData.close * 100
      const realRange = realTo - realFrom
      return {
        from,
        to,
        range,
        realFrom,
        realTo,
        realRange,
        displayFrom: realFrom,
        displayTo: realTo,
        displayRange: realRange
      }
    }
    return defaultRange
  }
}

export default percentage
