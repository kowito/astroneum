import type { OverlayTemplate } from '@/types'

import { OVERLAY_FILL_COLOR } from './utils'

const parallelogram: OverlayTemplate = {
  name: 'parallelogram',
  totalStep: 4,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  styles: {
    polygon: {
      color: OVERLAY_FILL_COLOR
    }
  },
  createPointFigures: ({ coordinates }) => {
    if (coordinates.length === 2) {
      return [
        {
          type: 'line',
          ignoreEvent: true,
          attrs: { coordinates }
        }
      ]
    }
    if (coordinates.length === 3) {
      const coordinate = {
        x: coordinates[0].x + (coordinates[2].x - coordinates[1].x),
        y: coordinates[0].y + (coordinates[2].y - coordinates[1].y)
      }
      return [
        {
          type: 'polygon',
          attrs: { coordinates: [coordinates[0], coordinates[1], coordinates[2], coordinate] },
          styles: { style: 'stroke_fill' }
        }
      ]
    }
    return []
  }
}

export default parallelogram
