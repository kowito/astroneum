import type { CandleData, IndicatorPlugin, Viewport } from '@/types'

import { createPriceScale } from './priceRows'

/**
 * ZigZag indicator — detects alternating swing highs and lows.
 *
 * A swing high occurs when price is the highest within a `deviation`-bar
 * window on both sides. Of several swing highs without a low in between, the
 * highest one counts; likewise for the lows. The resulting array contains the pivot prices at
 * swing points, with NaN for non-pivot bars.
 *
 * @param data       Source candle data
 * @param deviation  Number of bars to confirm a swing (default 5)
 * @returns          Array of pivot values (NaN = no pivot at that bar)
 */
export function zigzag(data: CandleData[], deviation = 5): number[] {
  const n = data.length
  const result: number[] = new Array(n).fill(NaN)

  if (n < deviation * 2 + 1) return result

  let lastPivotIdx = -1
  let lastHigh = false

  for (let i = deviation; i < n - deviation; i++) {
    const { high, low } = data[i]

    let isHigh = true
    let isLow = true
    for (let j = i - deviation; j <= i + deviation && (isHigh || isLow); j++) {
      if (j === i) continue
      if (data[j].high >= high) isHigh = false
      if (data[j].low <= low) isLow = false
    }
    if (!isHigh && !isLow) continue

    // A bar can be both; then it is the end of the move that is under way.
    const swingHigh: boolean = isHigh && (!isLow || !lastHigh)
    const price = swingHigh ? high : low
    if (lastPivotIdx !== -1 && swingHigh === lastHigh) {
      const last = result[lastPivotIdx]
      if (swingHigh ? price <= last : price >= last) continue
      result[lastPivotIdx] = NaN
    }
    result[i] = price
    lastPivotIdx = i
    lastHigh = swingHigh
  }

  return result
}

/**
 * Detect support and resistance zones from clustered pivot points.
 * Returns price levels where swings cluster within `tolerance` percentage.
 */
export function detectSupportResistance(
  data: CandleData[],
  zigzagDeviation = 5,
  clusterTolerance = 0.005
): Array<{ price: number; count: number; type: 'support' | 'resistance' }> {
  const pivots = zigzag(data, zigzagDeviation)
  const levels: number[] = []

  for (const p of pivots) {
    if (!isNaN(p)) levels.push(p)
  }

  // Cluster similar levels
  const clusters: Array<{ price: number; count: number; highs: number; lows: number }> = []

  for (const level of levels) {
    let found = false
    for (const c of clusters) {
      if (Math.abs(c.price - level) / c.price <= clusterTolerance) {
        c.price = (c.price * c.count + level) / (c.count + 1) // rolling average
        c.count++
        found = true
        break
      }
    }
    if (!found) {
      clusters.push({ price: level, count: 1, highs: 0, lows: 0 })
    }
  }

  // Determine if each cluster is support or resistance
  // A cluster near highs is resistance, near lows is support
  const avgPrice = levels.reduce((a, b) => a + b, 0) / levels.length
  return clusters
    .filter(c => c.count >= 2) // require at least 2 touches
    .map(c => ({
      price: c.price,
      count: c.count,
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- TS infers `string` without it
      type: (c.price > avgPrice ? 'resistance' : 'support') as 'support' | 'resistance',
    }))
    .sort((a, b) => a.price - b.price)
}

/**
 * ZigZag IndicatorPlugin — can be registered as a chart indicator and will
 * render swing lines between pivot points on the chart.
 */
export const zigzagPlugin: IndicatorPlugin<number> = {
  name: 'zigzag',
  shortName: 'ZigZag',
  calcParams: [5],

  calc(data: CandleData[], params: number[]): number[] {
    const deviation = Math.max(2, Math.min(20, Math.round(params[0] ?? 5)))
    return zigzag(data, deviation)
  },

  render2D(
    ctx: CanvasRenderingContext2D,
    output: number[],
    viewport: Viewport
  ): void {
    if (output.length === 0) return

    const width = viewport.resolution[0]
    const scale = createPriceScale(viewport)
    if (scale === null) return

    // Pivots outside of the screen are needed for the lines that lead to them.
    const pivots: Array<{ x: number; y: number }> = []
    output.forEach((price, index) => {
      if (isNaN(price)) return
      pivots.push({
        x: (index - viewport.barFrom) / (viewport.barTo - viewport.barFrom) * width,
        y: scale.y(price)
      })
    })

    if (pivots.length < 2) return

    // Draw connecting lines between pivots
    ctx.strokeStyle = 'rgba(255, 152, 0, 0.7)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(pivots[0].x, pivots[0].y)
    for (let i = 1; i < pivots.length; i++) {
      ctx.lineTo(pivots[i].x, pivots[i].y)
    }
    ctx.stroke()

    // Draw pivot points
    ctx.fillStyle = 'rgba(255, 152, 0, 0.9)'
    for (const p of pivots) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2)
      ctx.fill()
    }
  },
}

export default { zigzag, detectSupportResistance, zigzagPlugin }
