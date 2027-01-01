// ---------------------------------------------------------------------------
// The bars of one candle frame, packed for the GPU, and the decision whether
// anything has to be uploaded or drawn again. All three candle renderers
// (WebGPU, worker, main-thread WebGL2) use it. Free of GPU calls, so it can be
// unit-tested.
// ---------------------------------------------------------------------------

import { BYTES_PER_BAR, COLOR_BYTE_OFF, getOrCreateColor, packColor } from './candleShaders'

export interface BarRenderData {
  centerX: number
  /** Prices as the axis plots them: percentages or logarithms on those axes. */
  open: number
  high: number
  low: number
  close: number
  wickColor: string
  bodyColor: string
  borderColor: string
}

/** What the three candle renderers have in common. */
export interface CandleRenderer {
  resize: (width: number, height: number) => void
  setData: (bars: BarRenderData[]) => void
  draw: (priceFrom: number, priceRange: number, barHalfWidth: number, renderMode?: number, ohlcHalfSize?: number) => void
  destroy: () => void
}

const WORDS_PER_BAR = BYTES_PER_BAR / 4
const INITIAL_CAPACITY = 512

interface Staging {
  capacity: number
  u8: Uint8Array<ArrayBuffer>
  f32: Float32Array
  u32: Uint32Array
}

function createStaging (capacity: number): Staging {
  const buffer = new ArrayBuffer(capacity * BYTES_PER_BAR)
  return { capacity, u8: new Uint8Array(buffer), f32: new Float32Array(buffer), u32: new Uint32Array(buffer) }
}

export class CandleFrame {
  // The bars on the GPU, and the buffer that the next frame is packed into.
  private _current = createStaging(INITIAL_CAPACITY)
  private _next = createStaging(INITIAL_CAPACITY)
  private readonly _colors = new Map<string, readonly [number, number, number, number]>()

  private _count = 0
  private _originX = 0
  private _originPrice = 0
  private _dirty = true
  private _drawnParams: readonly number[] = []

  get count (): number { return this._count }

  /** X of the first bar. The packed bars are relative to it, so a pan moves only this. */
  get originX (): number { return this._originX }

  /**
   * Price that the packed prices are relative to. A float32 has about seven
   * digits, which is too coarse for a narrow range around a high price.
   */
  get originPrice (): number { return this._originPrice }

  /** The packed bars, as a view (no copy). */
  bytes (): Uint8Array<ArrayBuffer> {
    return this._current.u8.subarray(0, this._count * BYTES_PER_BAR)
  }

  /**
   * Packs the bars of this frame. Returns true when they differ from the ones on
   * the GPU. Every bar is compared: a live tick can move only a wick, a theme
   * only the colour of rising bars, and panning by whole bars through a flat
   * market leaves the first and last bar looking the same.
   */
  pack (bars: BarRenderData[]): boolean {
    const count = bars.length
    const originX = count > 0 ? bars[0].centerX : 0
    const originPrice = count > 0 && Number.isFinite(bars[0].open) ? bars[0].open : 0
    if (this._next.capacity < count) {
      this._next = createStaging(Math.max(count, this._next.capacity * 2))
    }
    const { u8, f32, u32 } = this._next
    for (let i = 0; i < count; i++) {
      const bar = bars[i]
      const word = i * WORDS_PER_BAR
      const byte = i * BYTES_PER_BAR + COLOR_BYTE_OFF
      f32[word] = bar.centerX - originX
      f32[word + 1] = bar.open - originPrice
      f32[word + 2] = bar.high - originPrice
      f32[word + 3] = bar.low - originPrice
      f32[word + 4] = bar.close - originPrice
      packColor(getOrCreateColor(bar.wickColor, this._colors), u8, byte)
      packColor(getOrCreateColor(bar.bodyColor, this._colors), u8, byte + 4)
      packColor(getOrCreateColor(bar.borderColor, this._colors), u8, byte + 8)
    }

    if (originX !== this._originX || originPrice !== this._originPrice) {
      this._originX = originX
      this._originPrice = originPrice
      this._dirty = true
    }
    let changed = count !== this._count
    const current = this._current.u32
    for (let i = 0, words = count * WORDS_PER_BAR; !changed && i < words; i++) {
      changed = u32[i] !== current[i]
    }
    if (changed) {
      const previous = this._current
      this._current = this._next
      this._next = previous
      this._count = count
      this._dirty = true
    }
    return changed
  }

  /** The canvas lost its content, e.g. after a resize. */
  invalidate (): void {
    this._dirty = true
  }

  /** False when the canvas already shows these bars with these parameters. */
  shouldDraw (...params: number[]): boolean {
    const drawn = this._drawnParams
    if (!this._dirty && params.length === drawn.length && params.every((value, index) => value === drawn[index])) {
      return false
    }
    this._dirty = false
    this._drawnParams = params
    return true
  }
}
