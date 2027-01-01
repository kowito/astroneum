import type { CandleData, IndicatorPlugin, Viewport } from '@/types'

import { createPriceScale, formatRowPrice, priceRowIndex } from './priceRows'

/** Share of the volume that makes up the value area. */
const VALUE_AREA = 0.7

/**
 * Volume Profile indicator — horizontal histogram of volume at each price level.
 *
 * Usage:
 *   import { volumeProfilePlugin } from 'astroneum'
 *   registerIndicatorPlugin(volumeProfilePlugin)
 *   // On the candle pane, whose price scale it needs.
 *   chart.createIndicator({ name: 'volume_profile' }, true, { id: 'candle_pane' })
 *
 * Or as a main indicator:
 *   <AstroneumChart mainIndicators={[{ name: 'EMA' }, { name: 'volume_profile' }]} />
 */

export interface VolumeProfileRow {
  price: number
  volume: number
  /** Cumulative volume from the lowest level up to and including this one */
  cumulative: number
}

function computeVolumeProfile(
  data: CandleData[],
  rowsCount = 30
): VolumeProfileRow[] {
  if (data.length === 0) return []

  // Find visible price range
  let priceHigh = -Infinity
  let priceLow = Infinity
  for (const bar of data) {
    const high = bar.high
    const low = bar.low
    if (high > priceHigh) priceHigh = high
    if (low < priceLow) priceLow = low
  }

  const priceRange = priceHigh - priceLow
  if (priceRange <= 0) return []

  const step = priceRange / rowsCount
  const buckets = new Array<number>(rowsCount).fill(0)

  // Assign volume to each price bucket
  for (const bar of data) {
    const vol = bar.volume ?? 0
    // Simple allocation: distribute volume uniformly across bar's HL range
    const barRange = bar.high - bar.low
    if (barRange <= 0) {
      buckets[priceRowIndex(bar.close, priceLow, step, rowsCount)] += vol
    } else {
      // Proportional distribution
      const volPerUnit = vol / barRange
      for (let i = 0; i < rowsCount; i++) {
        const levelLow = priceLow + i * step
        const levelHigh = levelLow + step
        // Overlap between bar range and level range
        const overlapLow = Math.max(bar.low, levelLow)
        const overlapHigh = Math.min(bar.high, levelHigh)
        if (overlapHigh > overlapLow) {
          buckets[i] += (overlapHigh - overlapLow) * volPerUnit
        }
      }
    }
  }

  // Build rows from low to high (bottom to top visually)
  const rows: VolumeProfileRow[] = []
  let cumulative = 0
  for (let i = 0; i < rowsCount; i++) {
    cumulative += buckets[i]
    rows.push({
      price: priceLow + i * step + step / 2,
      volume: buckets[i],
      cumulative,
    })
  }

  return rows
}

/**
 * The rows around the busiest one that hold 70% of the volume: the next row up
 * or down is added, whichever has more volume, until the share is reached.
 */
export function findValueArea(rows: VolumeProfileRow[]): { poc: number; low: number; high: number } {
  let poc = 0
  let total = 0
  rows.forEach((row, index) => {
    total += row.volume
    if (row.volume > rows[poc].volume) poc = index
  })

  let low = poc
  let high = poc
  let volume = rows[poc]?.volume ?? 0
  while (volume < total * VALUE_AREA && (low > 0 || high < rows.length - 1)) {
    const below = rows[low - 1]?.volume ?? -1
    const above = rows[high + 1]?.volume ?? -1
    if (above >= below) high++
    else low--
    volume += Math.max(above, below)
  }
  return { poc, low, high }
}

export const volumeProfilePlugin: IndicatorPlugin<VolumeProfileRow> = {
  name: 'volume_profile',
  shortName: 'VProfile',
  calcParams: [30], // default 30 rows/buckets
  perBar: false,

  calc(data: CandleData[], params: number[]): VolumeProfileRow[] {
    const rowsCount = Math.max(5, Math.min(100, Math.round(params[0] ?? 30)))
    return computeVolumeProfile(data, rowsCount)
  },

  render2D(
    ctx: CanvasRenderingContext2D,
    output: VolumeProfileRow[],
    viewport: Viewport
  ): void {
    if (output.length < 2) return

    const width = viewport.resolution[0]
    const scale = createPriceScale(viewport)
    if (scale === null) return
    const step = output[1].price - output[0].price
    const rowHeight = Math.max(1, scale.height(step) - 1)

    // Find max volume for scaling
    let maxVol = 0
    for (const row of output) maxVol = Math.max(maxVol, row.volume)
    if (maxVol === 0) return

    const barMaxWidth = width * 0.25
    const barX = width - barMaxWidth - 8 // Right side of chart

    const { poc, low, high } = findValueArea(output)

    output.forEach((row, index) => {
      const y = scale.y(row.price + step / 2)
      const barWidth = Math.max(1, (row.volume / maxVol) * barMaxWidth)

      // Value Area: green, outside: gray
      ctx.fillStyle = index === poc
        ? 'rgba(255, 235, 59, 0.7)'     // POC — amber
        : index >= low && index <= high
          ? 'rgba(76, 175, 80, 0.5)'    // Value Area — green
          : 'rgba(158, 158, 158, 0.4)'  // Outside — gray

      ctx.fillRect(barX, y, barWidth, rowHeight)
    })

    // Draw POC line
    const pocY = Math.round(scale.y(output[poc].price))
    ctx.strokeStyle = 'rgba(255, 235, 59, 0.9)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 2])
    ctx.beginPath()
    ctx.moveTo(0, pocY)
    ctx.lineTo(width, pocY)
    ctx.stroke()
    ctx.setLineDash([])

    // Label POC price
    ctx.fillStyle = 'rgba(255, 235, 59, 0.9)'
    ctx.font = '10px sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(`POC ${formatRowPrice(output[poc].price, step)}`, 4, pocY - 3)
  },
}

export default volumeProfilePlugin
