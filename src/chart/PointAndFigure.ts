/**
 * Point & Figure chart generator.
 *
 * P&F charts use X and O columns on a grid instead of time-based candles.
 * X = rising price column, O = falling price column.
 * Box size = minimum price move to add a mark. Reversal = number of boxes
 * required to reverse the current column direction.
 *
 * Since the engine requires CandleData[] (time-based), we convert P&F
 * boxes into synthetic candles with artificial 1-minute timestamps
 * and uniform spacing. Each box = one candle bar rendered as a solid
 * block (open=low, close=high for X, open=high, close=low for O), in the
 * order in which the price reached them.
 *
 * Usage:
 *   import { generatePointAndFigure } from 'astroneum'
 *   const pfBars = generatePointAndFigure(bars, 10, 3) // $10 box, 3-box reversal
 *   // Feed to chart as regular candles
 *
 * Also exports a standalone renderer for true P&F grid visualization
 * via canvas (used with IndicatorPlugin infrastructure).
 */

import type { CandleData, IndicatorPlugin, Viewport } from '@/types'

/** Distance between the artificial timestamps. */
const BAR_SPACING_MS = 60_000

/** Keeps a price on a box edge in its box: 100.3 / 0.1 is 1002.9999999999999. */
const ROUNDING_TOLERANCE = 1e-9

export interface PFConfig {
  /** Box size in price units. Default: derived from data (1% of average price) */
  boxSize?: number
  /** Number of boxes to reverse direction. Default: 3 */
  reversal?: number
  /** Prices that move the columns: the close, or the high and the low of each bar. Default: 'hilo' */
  method?: 'close' | 'hilo'
}

export interface PFColumn {
  /** X (rising) or O (falling) */
  type: 'X' | 'O'
  /** Price of the highest box in this column */
  top: number
  /** Price of the lowest box in this column */
  bottom: number
  /** Number of boxes in this column */
  boxes: number
  /** Column index (0-based from left) */
  columnIndex: number
}

/** The configured box size, or 1% of the average price. 0 when there is none. */
function resolveBoxSize(data: CandleData[], boxSize?: number): number {
  if (boxSize !== undefined && boxSize > 0) return boxSize
  let sum = 0
  for (const bar of data) sum += bar.close
  const size = sum / data.length * 0.01
  return size > 0 ? size : 0
}

/**
 * Generate Point & Figure columns from price data.
 * Returns the raw columns for custom rendering.
 */
export function computePFColumns(
  data: CandleData[],
  config: PFConfig = {}
): PFColumn[] {
  const boxSize = resolveBoxSize(data, config.boxSize)
  if (boxSize === 0) return []
  const reversal = Math.max(1, Math.round(config.reversal ?? 3))

  // Boxes are counted from price 0. A rising price fills a box when it reaches
  // the box, a falling price when it drops to it.
  const reachedUp = (price: number): number => Math.floor(price / boxSize + ROUNDING_TOLERANCE)
  const reachedDown = (price: number): number => Math.ceil(price / boxSize - ROUNDING_TOLERANCE)

  const columns: PFColumn[] = []
  const addColumn = (type: PFColumn['type'], low: number, high: number): void => {
    columns.push({
      type,
      top: high * boxSize,
      bottom: low * boxSize,
      boxes: high - low + 1,
      columnIndex: columns.length
    })
  }

  let type: PFColumn['type'] | null = null
  let low = reachedDown(data[0].close)
  let high = reachedUp(data[0].close)

  for (const bar of data) {
    const up = reachedUp(config.method === 'close' ? bar.close : bar.high)
    const down = reachedDown(config.method === 'close' ? bar.close : bar.low)

    if (type === null) {
      // The first move decides the direction. The start box itself is not part of it.
      if (up > high) {
        type = 'X'
        low = high + 1
        high = up
      } else if (down < low) {
        type = 'O'
        high = low - 1
        low = down
      }
    } else if (type === 'X') {
      // A bar that extends the column can't turn it around as well.
      if (up > high) {
        high = up
      } else if (down <= high - reversal) {
        addColumn(type, low, high)
        type = 'O'
        high -= 1
        low = down
      }
    } else if (down < low) {
      low = down
    } else if (up >= low + reversal) {
      addColumn(type, low, high)
      type = 'X'
      low += 1
      high = up
    }
  }

  if (type !== null) addColumn(type, low, high)
  return columns
}

/**
 * Convert P&F columns to CandleData for rendering in the standard chart engine.
 * Each X box = green candle (open < close), each O box = red candle (open > close).
 *
 * @param options.boxSize   Needed only when no column has more than one box
 * @param options.startTime Timestamp of the first bar. Default: now
 */
export function pfColumnsToBars(
  columns: PFColumn[],
  options: { boxSize?: number; startTime?: number } = {}
): CandleData[] {
  const tallest = columns.find(column => column.boxes > 1)
  const boxSize = options.boxSize ?? (tallest !== undefined ? (tallest.top - tallest.bottom) / (tallest.boxes - 1) : 0)
  const startTime = options.startTime ?? Date.now()
  const bars: CandleData[] = []

  for (const column of columns) {
    for (let box = 0; box < column.boxes; box++) {
      // An X box ends at its price from below, an O box from above.
      const close = column.type === 'X' ? column.bottom + box * boxSize : column.top - box * boxSize
      const open = column.type === 'X' ? close - boxSize : close + boxSize
      bars.push({
        timestamp: startTime + bars.length * BAR_SPACING_MS,
        open,
        high: Math.max(open, close),
        low: Math.min(open, close),
        close,
        volume: 1
      })
    }
  }

  return bars
}

/**
 * One-shot: generate P&F bars from OHLC data.
 */
export function generatePointAndFigure(
  data: CandleData[],
  boxSize?: number,
  reversal?: number
): CandleData[] {
  if (data.length === 0) return []
  return pfColumnsToBars(computePFColumns(data, { boxSize, reversal }), {
    boxSize: resolveBoxSize(data, boxSize),
    startTime: data[0].timestamp
  })
}

/**
 * Point & Figure IndicatorPlugin — renders true X/O grid on the chart
 * via Canvas2D custom render path.
 */
export const pointAndFigurePlugin: IndicatorPlugin<number> = {
  name: 'point_and_figure',
  shortName: 'P&F',
  calcParams: [10, 3], // [boxSize, reversal]
  perBar: false,

  calc(data: CandleData[], params: number[]): number[] {
    // Store global config in the first two output values
    const boxSize = params[0] ?? 10
    const reversal = Math.max(1, Math.round(params[1] ?? 3))
    return [boxSize, reversal]
  },

  render2D(
    _ctx: CanvasRenderingContext2D,
    _output: number[],
    _viewport: Viewport
  ): void {
    // This render path is a stub — true P&F grid rendering with
    // X/O glyphs and 45° trend lines requires access to raw data.
    // The generatePointAndFigure() function above provides the
    // data transform that renders P&F via standard candlesticks.
  },
}

export default { generatePointAndFigure, computePFColumns, pfColumnsToBars, pointAndFigurePlugin }
