import type Coordinate from '../../common/Coordinate'
import { getDistance } from '../../common/Coordinate'
import type { LineStyle } from '../../common/Styles'

import { type FigureTemplate, DEVIATION } from '../../component/Figure'

import type { CircleAttrs } from './circle'

const FULL_TURN = Math.PI * 2

function normalizeAngle (angle: number): number {
  return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN
}

export function checkCoordinateOnArc (coordinate: Coordinate, attrs: ArcAttrs | ArcAttrs[]): boolean {
  let arcs: ArcAttrs[] = []
  arcs = arcs.concat(attrs)
  for (const arc of arcs) {
    if (Math.abs(getDistance(coordinate, arc) - arc.r) < DEVIATION) {
      const { r, startAngle, endAngle } = arc
      // Same rule as CanvasRenderingContext2D.arc: clockwise from start to end,
      // and a full circle from one turn on.
      const sweep = endAngle - startAngle >= FULL_TURN ? FULL_TURN : normalizeAngle(endAngle - startAngle)
      const offset = normalizeAngle(Math.atan2(coordinate.y - arc.y, coordinate.x - arc.x) - startAngle)
      const tolerance = DEVIATION / Math.max(r, 1)
      if (offset <= sweep + tolerance || offset >= FULL_TURN - tolerance) {
        return true
      }
    }
  }

  return false
}

export function drawArc (ctx: CanvasRenderingContext2D, attrs: ArcAttrs | ArcAttrs[], styles: Partial<LineStyle>): void {
  let arcs: ArcAttrs[] = []
  arcs = arcs.concat(attrs)
  const { style = 'solid', size = 1, color = 'currentColor', dashedValue = [2, 2] } = styles
  ctx.lineWidth = size
  ctx.strokeStyle = color
  if (style === 'dashed') {
    ctx.setLineDash(dashedValue)
  } else {
    ctx.setLineDash([])
  }
  arcs.forEach(({ x, y, r, startAngle, endAngle }) => {
    ctx.beginPath()
    ctx.arc(x, y, r, startAngle, endAngle)
    ctx.stroke()
    ctx.closePath()
  })
}

export interface ArcAttrs extends CircleAttrs {
  startAngle: number
  endAngle: number
}

const arc: FigureTemplate<ArcAttrs | ArcAttrs[], Partial<LineStyle>> = {
  name: 'arc',
  checkEventOn: checkCoordinateOnArc,
  draw: (ctx: CanvasRenderingContext2D, attrs: ArcAttrs | ArcAttrs[], styles: Partial<LineStyle>) => {
    drawArc(ctx, attrs, styles)
  }
}

export default arc
