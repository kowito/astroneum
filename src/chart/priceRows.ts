/** Shared helpers of the plugins that draw one row per price level. */

import type { Viewport } from '@/types'

/** The row of `count` equal rows above `low` that holds the price. The highest price belongs to the top row. */
export function priceRowIndex(price: number, low: number, step: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor((price - low) / step)))
}

/** Maps prices to y positions, and the height between two prices to pixels. */
export function createPriceScale(viewport: Viewport): { y: (price: number) => number; height: (prices: number) => number } | null {
  const range = viewport.priceMax - viewport.priceMin
  const height = viewport.resolution[1]
  if (!(range > 0)) return null
  return {
    y: price => height * (1 - (price - viewport.priceMin) / range),
    height: prices => prices / range * height
  }
}

/** A price label with enough decimals to tell neighbouring rows apart. */
export function formatRowPrice(price: number, step: number): string {
  const decimals = step > 0 ? Math.ceil(-Math.log10(step)) + 1 : 2
  return price.toFixed(Math.min(12, Math.max(2, decimals)))
}
