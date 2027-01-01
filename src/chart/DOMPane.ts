import type { IndicatorPlugin, Viewport, CandleData } from '@/types'

import { createPriceScale, formatRowPrice, priceRowIndex } from './priceRows'

/**
 * Depth of Market (DOM) / Order Book indicator plugin.
 *
 * Renders a ladder-style order book on the right side of the chart showing
 * cumulative bid/ask volume at each price level.
 *
 * This is a client-side approximation — a real DOM requires Level 2 market
 * data from the exchange. This implementation uses the visible candle data
 * to visualize historical volume distribution at price levels, which is
 * useful for identifying support/resistance and liquidity zones.
 *
 * Usage:
 *   import { domPlugin } from 'astroneum'
 *   registerIndicatorPlugin(domPlugin)
 *   // On the candle pane, whose price scale it needs. 20 price levels.
 *   chart.createIndicator({ name: 'dom', calcParams: [20] }, true, { id: 'candle_pane' })
 */

export interface DOMLevel {
  price: number
  bidVolume: number
  askVolume: number
  totalVolume: number
}

function computeDOM(data: CandleData[], levels = 20): DOMLevel[] {
  if (data.length === 0) return []

  let priceHigh = -Infinity
  let priceLow = Infinity

  for (const bar of data) {
    if (bar.high > priceHigh) priceHigh = bar.high
    if (bar.low < priceLow) priceLow = bar.low
  }

  const priceRange = priceHigh - priceLow
  if (priceRange <= 0) return []

  const step = priceRange / levels

  const result: DOMLevel[] = []

  for (let i = 0; i < levels; i++) {
    const levelPrice = priceHigh - i * step - step / 2

    let bidVolume = 0
    let askVolume = 0

    for (const bar of data) {
      const vol = bar.volume ?? 0
      // Bars whose close is below this level = buying pressure (bid)
      // Bars whose close is above this level = selling pressure (ask)
      const barRange = bar.high - bar.low
      if (barRange <= 0) {
        // The whole bar traded at one price.
        if (levels - 1 - priceRowIndex(bar.close, priceLow, step, levels) === i) {
          if (bar.close <= levelPrice) bidVolume += vol
          else askVolume += vol
        }
        continue
      }

      // Proportional volume allocation
      const volPerUnit = vol / barRange
      const overlapLow = Math.max(bar.low, levelPrice - step / 2)
      const overlapHigh = Math.min(bar.high, levelPrice + step / 2)

      if (overlapHigh > overlapLow) {
        const allocation = (overlapHigh - overlapLow) * volPerUnit
        if (bar.close <= levelPrice) {
          bidVolume += allocation
        } else {
          askVolume += allocation
        }
      }
    }

    result.push({
      price: levelPrice,
      bidVolume,
      askVolume,
      totalVolume: bidVolume + askVolume,
    })
  }

  return result.sort((a, b) => b.price - a.price)
}

export const domPlugin: IndicatorPlugin<DOMLevel> = {
  name: 'dom',
  shortName: 'DOM',
  calcParams: [20],
  perBar: false,

  calc(data: CandleData[], params: number[]): DOMLevel[] {
    const levels = Math.max(5, Math.min(50, Math.round(params[0] ?? 20)))
    return computeDOM(data, levels)
  },

  render2D(
    ctx: CanvasRenderingContext2D,
    output: DOMLevel[],
    viewport: Viewport
  ): void {
    if (output.length < 2) return

    const [width, height] = viewport.resolution
    const scale = createPriceScale(viewport)
    if (scale === null) return

    const barMaxWidth = width * 0.3
    const barX = width - barMaxWidth - 8
    const step = output[0].price - output[1].price

    // Find max for scaling
    let maxVol = 0
    for (const row of output) {
      const total = row.bidVolume + row.askVolume
      if (total > maxVol) maxVol = total
    }
    if (maxVol === 0) return

    for (const row of output) {
      const y = scale.y(row.price + step / 2)
      const rowHeight = Math.max(1, scale.height(step) - 1)
      if (y + rowHeight < 0 || y > height) continue

      const bidWidth = (row.bidVolume / maxVol) * barMaxWidth
      const askWidth = (row.askVolume / maxVol) * barMaxWidth

      // Bid volume (buyers) — green
      if (bidWidth > 0) {
        ctx.fillStyle = 'rgba(76, 175, 80, 0.5)'
        ctx.fillRect(barX, y, bidWidth, rowHeight)
      }

      // Ask volume (sellers) — red
      if (askWidth > 0) {
        ctx.fillStyle = 'rgba(244, 67, 54, 0.5)'
        ctx.fillRect(barX + bidWidth, y, askWidth, rowHeight)
      }
    }

    // Label top and bottom prices
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
    ctx.font = '9px monospace'
    ctx.textAlign = 'right'

    const top = output[0]
    ctx.fillText(formatRowPrice(top.price, step), width - 4, Math.max(12, scale.y(top.price) + 4))

    const bottom = output[output.length - 1]
    ctx.fillText(formatRowPrice(bottom.price, step), width - 4, Math.min(height - 4, scale.y(bottom.price) + 4))
  },
}

export default domPlugin
