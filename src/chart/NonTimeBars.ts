/**
 * Non-time-based bar generators: Renko, Kagi, Line Break, Tick, Range, Volume.
 *
 * Each function takes standard time-based OHLC data and produces a new array
 * of synthetic bars where timestamps are artificially spaced for equal-width
 * rendering on a time-based X-axis. This workaround avoids modifying the
 * engine core BarSpace/VisibleRange.
 *
 * Usage:
 *   const renko = generateRenko(bars, 10) // $10 brick size
 *   chart.setData(renko)                  // feed to chart as candles
 */

import type { CandleData } from '@/types'

/** Distance between the artificial timestamps. */
const BAR_SPACING_MS = 60_000

/** Keeps a price on a box edge in its box: 100.3 / 0.1 is 1002.9999999999999. */
const ROUNDING_TOLERANCE = 1e-9

// ── Renko ──────────────────────────────────────────────────────────────────

/**
 * Generate Renko bricks from OHLC data.
 * Each brick has a fixed price size. A new brick forms when the price closes a
 * full brick beyond the previous one. Turning around therefore takes two brick
 * sizes, because the first one only covers the previous brick again.
 *
 * @param data      Source OHLC bars (sorted ascending)
 * @param brickSize Price size of each Renko brick
 * @returns         Array of synthetic bricks with artificial timestamps
 */
export function generateRenko(data: CandleData[], brickSize: number): CandleData[] {
  if (data.length === 0 || !(brickSize > 0)) return []

  // Edges of the last brick, counted in bricks.
  let top = Math.round(data[0].close / brickSize)
  let bottom = top
  let volume = data[0].volume ?? 0

  const startPrice = top * brickSize
  const bricks: CandleData[] = [{
    timestamp: data[0].timestamp,
    open: startPrice,
    high: startPrice,
    low: startPrice,
    close: startPrice,
    volume
  }]
  volume = 0

  for (let i = 1; i < data.length; i++) {
    const position = data[i].close / brickSize
    volume += data[i].volume ?? 0
    const rising = Math.floor(position + ROUNDING_TOLERANCE) - top
    const falling = bottom - Math.ceil(position - ROUNDING_TOLERANCE)
    const brickCount = Math.max(rising, falling)
    if (brickCount < 1) continue

    for (let b = 0; b < brickCount; b++) {
      if (rising > 0) {
        bottom = top
        top = bottom + 1
      } else {
        top = bottom
        bottom = top - 1
      }
      const high = top * brickSize
      const low = bottom * brickSize
      bricks.push({
        timestamp: data[0].timestamp + bricks.length * BAR_SPACING_MS,
        open: rising > 0 ? low : high,
        high,
        low,
        close: rising > 0 ? high : low,
        volume: volume / brickCount
      })
    }
    volume = 0
  }

  return bricks
}

// ── Kagi ───────────────────────────────────────────────────────────────────

/**
 * Generate Kagi line segments from OHLC data.
 * Kagi draws vertical lines (yang = rising, yin = falling) that reverse
 * when price moves beyond a threshold. Each bar runs from one turning point to
 * the next; the last one is the line that is still being drawn.
 *
 * @param data         Source OHLC bars (sorted ascending)
 * @param reversalPct  Reversal threshold as percentage (e.g., 3 = 3%)
 * @returns            Array of synthetic bars representing line segments
 */
export function generateKagi(data: CandleData[], reversalPct = 3): CandleData[] {
  if (data.length === 0) return []

  const threshold = reversalPct / 100
  const segments: CandleData[] = []
  const addSegment = (from: number, to: number, volume: number): void => {
    segments.push({
      timestamp: data[0].timestamp + (segments.length + 1) * BAR_SPACING_MS,
      open: from,
      high: Math.max(from, to),
      low: Math.min(from, to),
      close: to,
      volume
    })
  }

  // The price range since the last turning point.
  let high = data[0].close
  let low = data[0].close
  let volume = data[0].volume ?? 0
  let direction: 1 | -1 | 0 = 0 // 0 until the price first moves beyond the threshold

  for (let i = 1; i < data.length; i++) {
    const { close } = data[i]
    const barVolume = data[i].volume ?? 0
    const turnsDown: boolean = direction !== -1 && close < high * (1 - threshold)
    const turnsUp: boolean = direction !== 1 && close > low * (1 + threshold)

    if (turnsDown || turnsUp) {
      if (direction !== 0) {
        addSegment(direction === 1 ? low : high, direction === 1 ? high : low, volume)
        volume = 0
      }
      direction = turnsDown ? -1 : 1
      if (turnsDown) low = close
      else high = close
    } else {
      if (direction !== -1) high = Math.max(high, close)
      if (direction !== 1) low = Math.min(low, close)
    }
    volume += barVolume
  }

  if (direction !== 0) addSegment(direction === 1 ? low : high, direction === 1 ? high : low, volume)
  return segments
}

// ── Tick Bars ──────────────────────────────────────────────────────────────

/**
 * Generate tick bars from raw OHLC data by simulating tick aggregation.
 * Groups bars into buckets of N "ticks" (where each source bar = 1 tick).
 *
 * @param data       Source OHLC bars
 * @param ticksPerBar Number of ticks per synthetic bar
 * @returns           Aggregated tick bars
 */
export function generateTickBars(data: CandleData[], ticksPerBar: number): CandleData[] {
  if (data.length === 0 || !(ticksPerBar > 0)) return []

  const result: CandleData[] = []
  let fakeTimestamp = data[0].timestamp

  for (let i = 0; i < data.length; i += ticksPerBar) {
    const bucket = data.slice(i, i + ticksPerBar)
    if (bucket.length === 0) break

    const open = bucket[0].open
    let high = -Infinity
    let low = Infinity
    let volume = 0
    let turnover = 0

    for (const bar of bucket) {
      if (bar.high > high) high = bar.high
      if (bar.low < low) low = bar.low
      volume += bar.volume ?? 0
      turnover += bar.turnover ?? 0
    }

    fakeTimestamp += 60_000

    result.push({
      timestamp: fakeTimestamp,
      open,
      high,
      low,
      close: bucket[bucket.length - 1].close,
      volume,
      turnover,
    })
  }

  return result
}

// ── Range Bars ─────────────────────────────────────────────────────────────

/**
 * Generate range bars from OHLC data.
 * Each bar covers a fixed price range. New bar forms when price moves beyond
 * the range boundary. Within a source bar the price is taken to go from the open
 * to the nearer end first: down and up in a rising bar, up and down in a falling
 * one. The last bar is the one that is still open.
 *
 * @param data       Source OHLC bars
 * @param rangeSize  Price range per bar
 * @returns           Range bars with artificial timestamps
 */
export function generateRangeBars(data: CandleData[], rangeSize: number): CandleData[] {
  if (data.length === 0 || !(rangeSize > 0)) return []

  const bars: CandleData[] = []
  const openBar = (price: number): CandleData => ({
    timestamp: data[0].timestamp + (bars.length + 1) * BAR_SPACING_MS,
    open: price,
    high: price,
    low: price,
    close: price,
    volume: 0,
    turnover: 0
  })
  let current = openBar(data[0].open)

  for (const bar of data) {
    const path = bar.close >= bar.open
      ? [bar.open, bar.low, bar.high, bar.close]
      : [bar.open, bar.high, bar.low, bar.close]
    let distance = Math.abs(path[0] - current.close)
    for (let i = 1; i < path.length; i++) distance += Math.abs(path[i] - path[i - 1])

    const moveTo = (price: number): void => {
      const share = distance > 0 ? Math.abs(price - current.close) / distance : 0
      current.high = Math.max(current.high, price)
      current.low = Math.min(current.low, price)
      current.close = price
      current.volume = (current.volume ?? 0) + (bar.volume ?? 0) * share
      current.turnover = (current.turnover ?? 0) + (bar.turnover ?? 0) * share
    }

    if (distance === 0) {
      current.volume = (current.volume ?? 0) + (bar.volume ?? 0)
      current.turnover = (current.turnover ?? 0) + (bar.turnover ?? 0)
    }
    for (const price of path) {
      while (price > current.low + rangeSize || price < current.high - rangeSize) {
        moveTo(price > current.close ? current.low + rangeSize : current.high - rangeSize)
        bars.push(current)
        current = openBar(current.close)
      }
      moveTo(price)
    }
  }

  bars.push(current)
  return bars
}

export default { generateRenko, generateKagi, generateTickBars, generateRangeBars }
