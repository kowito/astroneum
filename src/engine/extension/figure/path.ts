import type { PathStyle } from '../../common/Styles'

import type { FigureTemplate } from '../../component/Figure'
import { checkCoordinateOnRect } from './rect'

function drawEllipticalArc (ctx: CanvasRenderingContext2D, x1: number, y1: number, args: number[], targetX: number, targetY: number): void {
  const [rx, ry, rotation, largeArcFlag, sweepFlag] = args

  if (x1 === targetX && y1 === targetY) {
    return
  }
  if (rx === 0 || ry === 0) {
    ctx.lineTo(targetX, targetY)
    return
  }

  const segments = ellipticalArcToBeziers(x1, y1, Math.abs(rx), Math.abs(ry), rotation, largeArcFlag, sweepFlag, targetX, targetY)

  segments.forEach(segment => {
    ctx.bezierCurveTo(segment[0], segment[1], segment[2], segment[3], segment[4], segment[5])
  })
}

function ellipticalArcToBeziers (x1: number, y1: number, radiusX: number, radiusY: number, rotation: number, largeArcFlag: number, sweepFlag: number, x2: number, y2: number): number[][] {
  const { cx, cy, rx, ry, phi, startAngle, deltaAngle } = computeEllipticalArcParameters(
    x1, y1, radiusX, radiusY, rotation, largeArcFlag, sweepFlag, x2, y2
  )

  const segments: number[][] = []
  const numSegments = Math.ceil(Math.abs(deltaAngle) / (Math.PI / 2))
  for (let i = 0; i < numSegments; i++) {
    const start = startAngle + (i * deltaAngle) / numSegments
    const end = startAngle + ((i + 1) * deltaAngle) / numSegments

    const bezier = ellipticalArcToBezier(cx, cy, rx, ry, phi, start, end)
    segments.push(bezier)
  }

  return segments
}

function computeEllipticalArcParameters (x1: number, y1: number, rx: number, ry: number, rotation: number, largeArcFlag: number, sweepFlag: number, x2: number, y2: number): { cx: number; cy: number; rx: number; ry: number; phi: number; startAngle: number; deltaAngle: number } {
  const phi = (rotation * Math.PI) / 180

  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const x1p = Math.cos(phi) * dx + Math.sin(phi) * dy
  const y1p = -Math.sin(phi) * dx + Math.cos(phi) * dy

  const lambda = (x1p ** 2) / (rx ** 2) + (y1p ** 2) / (ry ** 2)
  if (lambda > 1) {
    rx *= Math.sqrt(lambda)
    ry *= Math.sqrt(lambda)
  }

  const sign = largeArcFlag === sweepFlag ? -1 : 1
  const numerator = (rx ** 2) * (ry ** 2) - (rx ** 2) * (y1p ** 2) - (ry ** 2) * (x1p ** 2)
  const denominator = (rx ** 2) * (y1p ** 2) + (ry ** 2) * (x1p ** 2)
  const cxp = sign * Math.sqrt(Math.abs(numerator / denominator)) * (rx * y1p / ry)
  const cyp = sign * Math.sqrt(Math.abs(numerator / denominator)) * (-ry * x1p / rx)

  const cx = Math.cos(phi) * cxp - Math.sin(phi) * cyp + (x1 + x2) / 2
  const cy = Math.sin(phi) * cxp + Math.cos(phi) * cyp + (y1 + y2) / 2

  const startAngle = Math.atan2((y1p - cyp) / ry, (x1p - cxp) / rx)
  let deltaAngle = Math.atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx) - startAngle

  if (deltaAngle < 0 && sweepFlag === 1) {
    deltaAngle += 2 * Math.PI
  } else if (deltaAngle > 0 && sweepFlag === 0) {
    deltaAngle -= 2 * Math.PI
  }

  // Radii too small to reach both ends were scaled up above, so they go back too.
  return { cx, cy, rx, ry, phi, startAngle, deltaAngle }
}

/**
 * Ellipse arc segment to Bezier curve
 * @param cx
 * @param cy
 * @param rx
 * @param ry
 * @param rotation in radians
 * @param startAngle
 * @param endAngle
 * @returns
 */
function ellipticalArcToBezier (cx: number, cy: number, rx: number, ry: number, rotation: number, startAngle: number, endAngle: number): number[] {
  // 计算控制点
  const alpha = Math.sin(endAngle - startAngle) * (Math.sqrt(4 + 3 * Math.tan((endAngle - startAngle) / 2) ** 2) - 1) / 3
  const cosPhi = Math.cos(rotation)
  const sinPhi = Math.sin(rotation)

  const x1 = cx + rx * Math.cos(startAngle) * cosPhi - ry * Math.sin(startAngle) * sinPhi
  const y1 = cy + rx * Math.cos(startAngle) * sinPhi + ry * Math.sin(startAngle) * cosPhi

  const x2 = cx + rx * Math.cos(endAngle) * cosPhi - ry * Math.sin(endAngle) * sinPhi
  const y2 = cy + rx * Math.cos(endAngle) * sinPhi + ry * Math.sin(endAngle) * cosPhi

  const cp1x = x1 + alpha * (-rx * Math.sin(startAngle) * cosPhi - ry * Math.cos(startAngle) * sinPhi)
  const cp1y = y1 + alpha * (-rx * Math.sin(startAngle) * sinPhi + ry * Math.cos(startAngle) * cosPhi)

  const cp2x = x2 - alpha * (-rx * Math.sin(endAngle) * cosPhi - ry * Math.cos(endAngle) * sinPhi)
  const cp2y = y2 - alpha * (-rx * Math.sin(endAngle) * sinPhi + ry * Math.cos(endAngle) * cosPhi)

  return [cp1x, cp1y, cp2x, cp2y, x2, y2]
}

/** Number of arguments that one segment of each SVG path command takes. */
const COMMAND_SIZES: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }

function tracePath (ctx: CanvasRenderingContext2D, path: string, offsetX: number, offsetY: number): void {
  // The pen position carries over from one command to the next.
  let currentX = offsetX
  let currentY = offsetY
  let startX = currentX
  let startY = currentY
  // Last control point of the previous curve, mirrored by the S and T shorthands.
  let control: { type: 'cubic' | 'quadratic', x: number, y: number } | null = null

  const commands = path.match(/[MLHVCSQTAZ][^MLHVCSQTAZ]*/gi) ?? []
  commands.forEach(command => {
    const isRelative = command[0] === command[0].toLowerCase()
    let type = command[0].toUpperCase()
    const values = (command.slice(1).match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    const size = COMMAND_SIZES[type]
    if (type === 'Z') {
      ctx.closePath()
      currentX = startX
      currentY = startY
      control = null
      return
    }
    // One letter can be followed by the arguments of several segments.
    for (let i = 0; i + size <= values.length; i += size) {
      const args = values.slice(i, i + size)
      const originX = isRelative ? currentX : offsetX
      const originY = isRelative ? currentY : offsetY
      // Every command but H and V ends with the target point.
      let x = args[size - 2] + originX
      let y = args[size - 1] + originY
      let nextControl: typeof control = null
      switch (type) {
        case 'M': {
          ctx.moveTo(x, y)
          startX = x
          startY = y
          type = 'L' // further pairs are lines
          break
        }
        case 'L': {
          ctx.lineTo(x, y)
          break
        }
        case 'H': {
          x = args[0] + originX
          y = currentY
          ctx.lineTo(x, y)
          break
        }
        case 'V': {
          x = currentX
          y = args[0] + originY
          ctx.lineTo(x, y)
          break
        }
        case 'C': {
          nextControl = { type: 'cubic', x: args[2] + originX, y: args[3] + originY }
          ctx.bezierCurveTo(args[0] + originX, args[1] + originY, nextControl.x, nextControl.y, x, y)
          break
        }
        case 'S': {
          const mirrored = control?.type === 'cubic' ? control : { x: currentX, y: currentY }
          nextControl = { type: 'cubic', x: args[0] + originX, y: args[1] + originY }
          ctx.bezierCurveTo(2 * currentX - mirrored.x, 2 * currentY - mirrored.y, nextControl.x, nextControl.y, x, y)
          break
        }
        case 'Q': {
          nextControl = { type: 'quadratic', x: args[0] + originX, y: args[1] + originY }
          ctx.quadraticCurveTo(nextControl.x, nextControl.y, x, y)
          break
        }
        case 'T': {
          const mirrored = control?.type === 'quadratic' ? control : { x: currentX, y: currentY }
          nextControl = { type: 'quadratic', x: 2 * currentX - mirrored.x, y: 2 * currentY - mirrored.y }
          ctx.quadraticCurveTo(nextControl.x, nextControl.y, x, y)
          break
        }
        case 'A': {
          // reference https://www.w3.org/TR/SVG/implnote.html#ArcImplementationNotes
          drawEllipticalArc(ctx, currentX, currentY, args, x, y)
          break
        }
        default: { break }
      }
      currentX = x
      currentY = y
      control = nextControl
    }
  })
}

export function drawPath (ctx: CanvasRenderingContext2D, attrs: PathAttrs | PathAttrs[], styles: Partial<PathStyle>): void {
  let paths: PathAttrs[] = []
  paths = paths.concat(attrs)
  const { lineWidth = 1, color = 'currentColor' } = styles
  ctx.lineWidth = lineWidth
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.setLineDash([])
  paths.forEach(({ x, y, path }) => {
    ctx.beginPath()
    tracePath(ctx, path, x, y)
    if (styles.style === 'fill') {
      ctx.fill()
    } else {
      ctx.stroke()
    }
  })
}

export interface PathAttrs {
  x: number
  y: number
  width: number
  height: number
  path: string
}

const path: FigureTemplate<PathAttrs | PathAttrs[], Partial<PathStyle>> = {
  name: 'path',
  checkEventOn: checkCoordinateOnRect,
  draw: (ctx: CanvasRenderingContext2D, attrs: PathAttrs | PathAttrs[], styles: Partial<PathStyle>) => {
    drawPath(ctx, attrs, styles)
  }
}

export default path
