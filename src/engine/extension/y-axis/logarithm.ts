import { index10 } from '../../common/utils/number'
import type { AxisRange, AxisTemplate } from '../../component/Axis'

/**
 * Prices above zero sit on a plain log10 scale. A range that reaches zero or below
 * (spreads, negative prices) has no logarithm, so it uses ±log10(1 + |value|), which is
 * continuous through zero. Both can be inverted for every value they are given.
 */
function toLog (value: number, range: AxisRange): number {
  if (range.from > 0) return Math.log10(Math.max(value, Number.MIN_VALUE))
  return value < 0 ? -Math.log10(1 - value) : Math.log10(1 + value)
}

function fromLog (value: number, range: AxisRange): number {
  if (range.from > 0) return index10(value)
  return value < 0 ? 1 - index10(-value) : index10(value) - 1
}

const logarithm: AxisTemplate = {
  name: 'logarithm',
  minSpan: (precision) => 0.05 * index10(-precision),
  valueToRealValue: (value, { range }) => toLog(value, range),
  realValueToDisplayValue: (value, { range }) => fromLog(value, range),
  displayValueToRealValue: (value, { range }) => toLog(value, range),
  realValueToValue: (value, { range }) => fromLog(value, range),
  createRange: ({ defaultRange }) => {
    const { from, to, range } = defaultRange
    const realFrom = toLog(from, defaultRange)
    const realTo = toLog(to, defaultRange)
    return {
      from,
      to,
      range,
      realFrom,
      realTo,
      realRange: realTo - realFrom,
      displayFrom: from,
      displayTo: to,
      displayRange: range
    }
  }
}

export default logarithm
