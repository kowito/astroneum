import type { Coordinate, OverlayTemplate } from '@/types'

import { getRayLine } from './utils'

/**
 * Andrews Pitchfork
 * 3 points: A (handle), B (upper), C (lower)
 * Median line: from A through midpoint(B,C) to the chart edge
 * Parallel lines from B and C in the same direction
 * Optional 25% / 75% midlines between median and parallels
 */
const pitchfork: OverlayTemplate = {
  name: 'pitchfork',
  totalStep: 4,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, bounding }) => {
    if (coordinates.length < 2) return []

    const [A, B, C] = coordinates

    if (coordinates.length === 2) {
      // Only A and B placed — draw provisional segment
      return [{ type: 'line', attrs: { coordinates: [A, B] } }]
    }

    // Midpoint of B and C
    const M = { x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 }

    // Direction vector of the median line (A → M)
    const dx = M.x - A.x
    const dy = M.y - A.y

    // All lines start at their own point and run in the median's direction
    const ray = (from: Coordinate) => getRayLine([from, { x: from.x + dx, y: from.y + dy }], bounding)

    // Handle lines: A → B and A → C
    const handleLines = [
      { coordinates: [A, B] },
      { coordinates: [A, C] }
    ]

    const handles = { type: 'line', attrs: handleLines, styles: { style: 'dashed' } }
    if (dx === 0 && dy === 0) {
      // A sits on the midpoint, so there is no direction to draw in
      return [handles]
    }

    return [
      // Median line (solid)
      { type: 'line', attrs: ray(A) },
      // Parallel channel lines (solid)
      { type: 'line', attrs: ray(B) },
      { type: 'line', attrs: ray(C) },
      // Handle connector lines (dashed)
      handles,
      // 25% and 75% midlines (dashed)
      { type: 'line', attrs: ray(midpoint(B, M, 0.5)), styles: { style: 'dashed' } },
      { type: 'line', attrs: ray(midpoint(C, M, 0.5)), styles: { style: 'dashed' } }
    ]
  }
}

/** Return a point between p1 and p2 at the given ratio (0=p1, 1=p2) */
function midpoint (
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  t: number
): { x: number; y: number } {
  return { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t }
}

export default pitchfork
