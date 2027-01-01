import type { YAxis } from '../../component/YAxis'

/**
 * The lowest and highest price on the axis as it is on screen: the range trails
 * its target while the axis animates, and a percentage or logarithmic axis
 * counts in other units than the price.
 */
export function getVisiblePrices (yAxis: YAxis): [number, number] {
  const range = yAxis.getRange()
  const { realFrom, realTo } = yAxis.getDisplayRange()
  const from = yAxis.realValueToValue(realFrom, { range })
  const to = yAxis.realValueToValue(realTo, { range })
  return [Math.min(from, to), Math.max(from, to)]
}
