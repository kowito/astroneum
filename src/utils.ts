import type { Price, Volume, Timestamp } from './types'
import type { CandleData } from './engine/common/Data'

// ---------------------------------------------------------------------------
// Financial primitive brand helpers
// Use ONLY at system ingress boundaries (e.g., datafeed response parsing).
// Never sprinkle throughout domain logic — the brand is a promise about origin.
// ---------------------------------------------------------------------------

/** Cast a raw number to the Price brand. Use only when the number is known to be a price. */
export function asPrice(n: number): Price { return n as Price }

/** Cast a raw number to the Volume brand. Use only when the number is known to be a volume. */
export function asVolume(n: number): Volume { return n as Volume }

/** Cast a raw number to the Timestamp brand (milliseconds). Use only at data ingress. */
export function asTimestamp(n: number): Timestamp { return n as Timestamp }

// ---------------------------------------------------------------------------
// Frame-coalescing scheduler
// Satisfies the 16ms frame budget: under burst load, only the LAST value
// is delivered to `fn`, and only once per animation frame — O(1) per tick.
// ---------------------------------------------------------------------------

/**
 * Returns a dispatcher that schedules `fn` on the next animation frame,
 * coalescing rapid calls so only the last value is delivered.
 *
 * @example
 * const dispatch = rafCoalesce((tick: CandleData) => chart.update(tick))
 * ws.onmessage = e => dispatch(parse(e.data))  // safe to call 100×/s
 */
export function rafCoalesce<T>(fn: (value: T) => void): (value: T) => void {
  let pending: { value: T } | null = null
  let rafId: number | null = null
  return (value: T): void => {
    pending = { value }
    if (rafId !== null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      const due = pending
      pending = null // before fn: a value dispatched from inside it belongs to the next frame
      if (due !== null) fn(due.value)
    })
  }
}

// ---------------------------------------------------------------------------
// Deep object utilities
// ---------------------------------------------------------------------------

/**
 * OHLCV-aware frame-coalescing scheduler for financial tick streams.
 *
 * Unlike `rafCoalesce` (which drops intermediate values), `rafMergeTick`
 * merges multiple ticks that arrive within a single animation frame into
 * one financially accurate OHLCV bar:
 *
 *   open   = first tick's open  (bar opening price)
 *   high   = max across all ticks (price extreme)
 *   low    = min across all ticks (price extreme)
 *   close  = last tick's close  (current price)
 *   volume, turnover = sum of all ticks
 *
 * This is the correct coalescer for financial charting:
 * - Never loses high/low extremes (important for candle accuracy)
 * - Never loses volume (critical for volume indicators)
 * - Delivers one merged tick per bar and rAF frame — O(1) render cost
 *
 * Ticks are merged per bar: when a tick opens a new bar, the previous bar is
 * delivered at once, so its final values are not folded into the new one.
 *
 * @example
 * const dispatch = rafMergeTick((merged) => chart.updateData(merged))
 * ws.onmessage = e => dispatch(parseTick(e.data))  // safe to call 500×/s
 */
export function rafMergeTick(fn: (tick: CandleData) => void): (tick: CandleData) => void {
  let pending: CandleData | null = null
  let rafId: number | null = null
  const flush = (): void => {
    const due = pending
    pending = null // before fn: a tick dispatched from inside it belongs to the next frame
    if (due !== null) fn(due)
  }
  return (tick: CandleData): void => {
    if (pending !== null && pending.timestamp !== tick.timestamp) flush()
    if (pending === null) {
      // First tick in this frame — snapshot it directly
      pending = {
        timestamp: tick.timestamp,
        open: tick.open,
        high: tick.high,
        low: tick.low,
        close: tick.close,
        volume: tick.volume,
        turnover: tick.turnover
      }
    } else {
      // Subsequent tick in same frame — merge OHLCV
      const newHigh = pending.high > tick.high
        ? pending.high
        : tick.high
      const newLow = pending.low > tick.low
        ? tick.low
        : pending.low
      // Volume and turnover: merge by summing. The `+` operator desugars branded
      // Volume to number; asVolume() re-brands at the egress boundary. This is the
      // only place where Volume arithmetic is permitted outside the engine core.
      const sum = (a: number | undefined, b: number | undefined): number | undefined =>
        (a !== undefined && b !== undefined) ? asVolume(a + b) : (b ?? a)

      pending = {
        timestamp: pending.timestamp, // keep bar open timestamp
        open: pending.open,      // keep first open
        high: newHigh,
        low: newLow,
        close: tick.close,        // use last close
        volume: sum(pending.volume, tick.volume),
        turnover: sum(pending.turnover, tick.turnover)
      }
    }
    if (rafId !== null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      flush()
    })
  }
}

export function deepSet(obj: object, path: string, value: unknown): void {
  const keys = path.split('.')
  let current: Record<string, unknown> = obj as Record<string, unknown>
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]
    if (!(key in current) || typeof current[key] !== 'object' || current[key] === null) {
      current[key] = {}
    }
    current = current[key] as Record<string, unknown>
  }
  current[keys[keys.length - 1]] = value
}

/** Compares plain objects, arrays and primitives by content; anything else by identity. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const prototype: unknown = Object.getPrototypeOf(a)
  if (prototype !== Object.getPrototypeOf(b) || (prototype !== Object.prototype && prototype !== Array.prototype)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) &&
    deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

export function deepClone<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map(item => deepClone(item)) as unknown as T
  const clone = {} as Record<string, unknown>
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      clone[key] = deepClone((obj as Record<string, unknown>)[key])
    }
  }
  return clone as T
}
