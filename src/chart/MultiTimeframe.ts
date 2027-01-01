import type { CandleData, Period } from '@/types'

/**
 * Build a higher-timeframe bar array from lower-TF data using OHLCV resampling.
 *
 * This is a client-side resampler — it aggregates lower-TF bars into higher-TF
 * bars without requiring a second datafeed subscription. The output can be fed
 * to any indicator calc function that expects CandleData[].
 *
 * @example
 * ```ts
 * // Resample 15m bars to 4H bars. Weeks start on Monday; months and years are calendar ones (UTC).
 * const h4Bars = resampleBars(bars15m, { multiplier: 4, timespan: 'hour', text: '4H' })
 * const ema4h = sma(h4Bars.map(b => b.close), 21)
 *
 * // Forward-fill to align with lower-TF bars
 * const aligned = forwardFill(ema4h, h4Bars, bars15m)
 * ```
 *
 * @param data   Source lower-timeframe bars (must be sorted ascending by timestamp)
 * @param period Target higher timeframe
 * @returns      Resampled bars
 */
export function resampleBars(data: CandleData[], period: Period): CandleData[] {
  if (data.length === 0) return []

  if (!(period.multiplier > 0)) return data

  const result: CandleData[] = []
  let bucketStart = periodStart(data[0].timestamp, period)
  let bucket: CandleData | null = null

  for (const bar of data) {
    const alignedTs = periodStart(bar.timestamp, period)

    if (alignedTs !== bucketStart || bucket === null) {
      // Flush previous bucket
      if (bucket !== null) result.push(bucket)

      // Start new bucket
      bucketStart = alignedTs
      bucket = {
        timestamp: bucketStart,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume ?? 0,
        turnover: bar.turnover ?? 0,
      }
    } else {
      // Merge into current bucket
      bucket.high = Math.max(bucket.high, bar.high)
      bucket.low = Math.min(bucket.low, bar.low)
      bucket.close = bar.close
      bucket.volume = (bucket.volume ?? 0) + (bar.volume ?? 0)
      bucket.turnover = (bucket.turnover ?? 0) + (bar.turnover ?? 0)
    }
  }

  // Flush last bucket
  if (bucket !== null) result.push(bucket)

  return result
}

/**
 * Forward-fill higher-TF indicator values to align with lower-TF bar array.
 * Each lower-TF bar gets the indicator value from the most recent higher-TF bar.
 *
 * @param htValues   Higher-TF indicator values (one per higher-TF bar)
 * @param htBars     Higher-TF bars (same length as htValues)
 * @param ltBars     Lower-TF bars to align to
 * @returns          Array of length ltBars.length, with forward-filled values;
 *                   NaN for bars before the first higher-TF bar
 */
export function forwardFill(
  htValues: number[],
  htBars: Pick<CandleData, 'timestamp'>[],
  ltBars: Pick<CandleData, 'timestamp'>[]
): number[] {
  if (htValues.length === 0 || htBars.length === 0 || ltBars.length === 0) {
    return new Array(ltBars.length).fill(NaN)
  }

  const result: number[] = new Array(ltBars.length)
  let htIdx = -1

  for (let ltIdx = 0; ltIdx < ltBars.length; ltIdx++) {
    // Advance HT index until we find the bucket containing this LT bar
    while (
      htIdx + 1 < htBars.length &&
      htBars[htIdx + 1].timestamp <= ltBars[ltIdx].timestamp
    ) {
      htIdx++
    }
    result[ltIdx] = htValues[htIdx] ?? NaN
  }

  return result
}

const DAY_MS = 86_400_000

const FIXED_PERIOD_MS: Partial<Record<Period['timespan'], number>> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: DAY_MS,
  week: 7 * DAY_MS
}

/** 1970-01-01 was a Thursday; weeks are counted from the Monday after it. */
const FIRST_MONDAY_MS = 4 * DAY_MS

/** The start of the period (UTC) that contains the timestamp. */
function periodStart(timestamp: number, { multiplier, timespan }: Period): number {
  const unit = FIXED_PERIOD_MS[timespan]
  if (unit !== undefined) {
    const origin = timespan === 'week' ? FIRST_MONDAY_MS : 0
    const length = unit * multiplier
    return Math.floor((timestamp - origin) / length) * length + origin
  }
  const year = new Date(timestamp).getUTCFullYear()
  if (timespan === 'year') return Date.UTC(Math.floor(year / multiplier) * multiplier, 0, 1)
  const month = year * 12 + new Date(timestamp).getUTCMonth()
  const firstMonth = Math.floor(month / multiplier) * multiplier
  return Date.UTC(Math.floor(firstMonth / 12), firstMonth % 12, 1)
}

/**
 * Convenience: create a higher-TF indicator factory.
 * Call `calc` on the full lower-TF dataset, then `getValue(i)` for each bar.
 *
 * @example
 * ```ts
 * const h4Sma = mtfIndicator(bars15m, { multiplier: 4, timespan: 'hour', text: '4H' }, (data) => sma(data, 21))
 * const h4SmaValues = bars15m.map((_, i) => h4Sma.getValue(i))
 * ```
 */
export function mtfIndicator<T>(
  data: CandleData[],
  higherPeriod: Period,
  indicatorFn: (data: CandleData[]) => T[]
): { getValue: (index: number) => T | null; result: T[] } {
  const htBars = resampleBars(data, higherPeriod)
  const htValues = indicatorFn(htBars)
  const htIndexes = new Map(htBars.map((bar, index) => [bar.timestamp, index]))

  return {
    result: htValues,
    getValue(index: number): T | null {
      if (index < 0 || index >= data.length) return null
      // Find the HT bucket this LT bar belongs to
      const htIndex = htIndexes.get(periodStart(data[index].timestamp, higherPeriod))
      return htIndex === undefined ? null : htValues[htIndex] ?? null
    },
  }
}

export default { resampleBars, forwardFill, mtfIndicator }
