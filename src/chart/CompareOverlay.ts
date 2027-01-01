import type { Datafeed, SymbolInfo, Period, CandleData, IndicatorPlugin, Viewport } from '@/types'

import { createPriceScale } from './priceRows'

/**
 * CompareOverlay — overlays a second symbol's price as a colored line on the
 * main chart pane. Uses registerIndicatorPlugin infrastructure for rendering.
 *
 * Unlike TradingView's compare feature (which supports dual Y-axis), this
 * implementation scales the second symbol to the price of the first one at the
 * first bar they have in common, so that both lines start at the same point and
 * the distance between them is the difference in performance.
 *
 * Usage:
 *   const compare = createCompareIndicator({ ticker: 'AAPL' }, myDatafeed, period)
 *   registerIndicatorPlugin(compare)
 *   chart.createIndicator({ name: compare.name }, true, { id: 'candle_pane' })
 */

export interface CompareIndicatorOptions {
  /** Display name shown in legend */
  name: string
  /** Color of the compare line */
  color?: string
}

/**
 * Create an indicator plugin that overlays a comparison symbol's price, scaled
 * to the main symbol. Bars that the compare symbol did not trade keep its last
 * price. Its history is loaded for the bars the chart has, and again for the
 * newest ones whenever a bar is added.
 */
export function createCompareIndicator(
  compareSymbol: SymbolInfo,
  datafeed: Datafeed,
  period: Period,
  color = '#ff6d00'
): IndicatorPlugin<number> {
  /** Bars of the compare symbol, ascending. */
  let compareBars: CandleData[] = []
  let requestedFrom = Infinity
  let requestedTo = -Infinity
  /** Start of a range that failed to load. */
  let retryFrom = Infinity
  let pending: Promise<unknown> | null = null

  const load = async (from: number, to: number): Promise<void> => {
    try {
      const loaded = await datafeed.getHistoryData(compareSymbol, period, from, to)
      const byTime = new Map(compareBars.map(bar => [bar.timestamp, bar]))
      loaded.forEach(bar => { byTime.set(bar.timestamp, bar) })
      compareBars = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp)
    } catch {
      // The line stays as it is until the chart gets its next bar.
      retryFrom = Math.min(retryFrom, from)
    }
  }

  /** Loads what the compare symbol lacks for this time range. */
  const loadMissing = (from: number, to: number): void => {
    const requests: Array<Promise<void>> = []
    if (requestedFrom > requestedTo) {
      requests.push(load(from, to))
    } else {
      if (from < requestedFrom) requests.push(load(from, requestedFrom - 1))
      // Starts at the newest known bar, which was not finished when it was loaded.
      if (to > requestedTo) {
        requests.push(load(Math.min(requestedTo, retryFrom), to))
        retryFrom = Infinity
      }
    }
    if (requests.length === 0) return
    requestedFrom = Math.min(requestedFrom, from)
    requestedTo = Math.max(requestedTo, to)
    const current = Promise.all([pending, ...requests]).then(() => {
      if (pending === current) pending = null
    })
    pending = current
  }

  const align = (data: CandleData[]): number[] => {
    const output = new Array<number>(data.length).fill(NaN)
    let next = 0
    let close = 0
    let ratio = 0
    data.forEach((bar, index) => {
      while (next < compareBars.length && compareBars[next].timestamp <= bar.timestamp) close = compareBars[next++].close
      if (close === 0) return
      if (ratio === 0) ratio = bar.close / close
      output[index] = close * ratio
    })
    return output
  }

  const name = `compare_${compareSymbol.ticker.replace(/[^a-zA-Z0-9]/g, '_')}`

  return {
    name,
    shortName: compareSymbol.ticker.split(':').pop() ?? compareSymbol.ticker,
    calcParams: [],

    calc(data: CandleData[]): number[] | Promise<number[]> {
      if (data.length === 0) return []
      loadMissing(data[0].timestamp, data[data.length - 1].timestamp)
      return pending === null ? align(data) : pending.then(() => align(data))
    },

    render2D(
      ctx: CanvasRenderingContext2D,
      output: number[],
      viewport: Viewport
    ): void {
      const scale = createPriceScale(viewport)
      const first = output.find(price => isFinite(price))
      if (scale === null || first === undefined) return

      const { barFrom, barTo, resolution: [width, height] } = viewport
      const firstVisible = Math.max(0, Math.floor(barFrom))
      const lastVisible = Math.min(output.length - 1, Math.ceil(barTo))

      ctx.save()
      ctx.globalAlpha = 0.9
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.beginPath()
      for (let i = firstVisible; i <= lastVisible; i++) {
        if (isFinite(output[i])) ctx.lineTo((i - barFrom) / (barTo - barFrom) * width, scale.y(output[i]))
      }
      ctx.stroke()

      // Label at the right edge: the change since the first common bar
      const last = output[lastVisible]
      if (isFinite(last)) {
        ctx.fillStyle = color
        ctx.font = '10px sans-serif'
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        const change = ((last / first - 1) * 100).toFixed(2)
        ctx.fillText(`${compareSymbol.ticker} ${change}%`, width - 4, Math.max(10, Math.min(height - 4, scale.y(last))))
      }
      ctx.restore()
    },
  }
}

export default createCompareIndicator
