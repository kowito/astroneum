import type { OverlayTemplate } from '@/types'

import i18n from '@/i18n'

/** Shows how far apart two points are: the difference in price, in percent and in bars. */
const measure: OverlayTemplate = {
  name: 'measure',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ chart, overlay, coordinates }) => {
    if (coordinates.length < 2) return []
    const [start, end] = coordinates
    const from = overlay.points[0].value ?? 0
    const change = (overlay.points[1].value ?? 0) - from
    const sign = change > 0 ? '+' : ''
    const percent = from === 0 ? '' : ` (${sign}${(change / Math.abs(from) * 100).toFixed(2)}%)`
    const price = chart.getDecimalFold().format(chart.getThousandsSeparator().format(change.toFixed(chart.getSymbol()?.pricePrecision ?? 2)))
    const bars = Math.round((end.x - start.x) / chart.getBarSpace().bar)
    const isRight = end.x >= start.x
    return [
      {
        type: 'line',
        attrs: { coordinates: [start, end] }
      },
      {
        type: 'text',
        ignoreEvent: true,
        attrs: {
          x: end.x + (isRight ? 6 : -6),
          y: end.y + 4,
          text: `${sign}${price}${percent}  ${i18n('bars', chart.getLocale())}: ${bars}`,
          align: isRight ? 'left' : 'right',
          baseline: 'top'
        }
      }
    ]
  }
}

export default measure
