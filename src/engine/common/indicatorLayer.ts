// ---------------------------------------------------------------------------
// The GPU layer of one pane: a canvas between the candles and the Canvas2D
// layers, with the bars and the lines of its indicators.
//
// IndicatorView packs both into instance buffers (see instancePacking.ts) and
// hands them over once per frame. A layer uploads and draws only when they, or
// its size, have changed.
//
// WebGPU is used first. It has no limit on canvases, while a page gets only a
// few WebGL contexts. Without either, IndicatorView draws with Canvas2D.
// ---------------------------------------------------------------------------

import type { InstanceStaging } from './instancePacking'
import { getPixelRatio } from './utils/canvas'
import { hasFreeWebGLContext, isWebGLSupported } from './webglContexts'
import { hasWebGPU } from './webgpuDevice'
import { IndicatorWebGLLayer } from './IndicatorWebGLLayer'
import { IndicatorWebGPULayer } from './IndicatorWebGPULayer'

/** The backdrop behind volume bars: position from the bottom and colour. */
const VOLUME_BACKDROP_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0, 'rgba(46, 116, 255, 0.24)'],
  [0.45, 'rgba(46, 116, 255, 0.08)'],
  [1, 'rgba(46, 116, 255, 0)']
]

const VOLUME_BACKDROP_CSS = `linear-gradient(to top, ${VOLUME_BACKDROP_STOPS.map(([offset, color]) => `${color} ${offset * 100}%`).join(', ')})`

export function drawVolumeBackdrop (ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const gradient = ctx.createLinearGradient(0, height, 0, 0)
  VOLUME_BACKDROP_STOPS.forEach(([offset, color]) => { gradient.addColorStop(offset, color) })
  ctx.save()
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}

/** What WebGPU and WebGL2 do differently. */
export interface IndicatorLayerBackend {
  /** Draws the rects and then the lines on a cleared canvas. */
  draw: (rects: InstanceStaging, lines: InstanceStaging, pixelRatio: number) => void
  destroy: () => void
}

export function createLayerCanvas (): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  // z-index 1: above the candles (0), below the Canvas2D layers (2)
  canvas.style.cssText = 'position:absolute;top:0;left:0;z-index:1;pointer-events:none;'
  return canvas
}

export class IndicatorLayer {
  private _volumeBackdrop = false
  private _width = -1
  private _height = -1
  private _drawn = ''
  private _last: [InstanceStaging, InstanceStaging] | null = null

  constructor (readonly canvas: HTMLCanvasElement, private readonly _backend: IndicatorLayerBackend) {}

  /** Whether the backdrop behind volume bars is painted under this canvas. */
  get volumeBackdrop (): boolean { return this._volumeBackdrop }

  setVolumeBackdrop (visible: boolean): void {
    if (this._volumeBackdrop === visible) return
    this._volumeBackdrop = visible
    this.canvas.style.background = visible ? VOLUME_BACKDROP_CSS : ''
  }

  draw (rects: InstanceStaging, lines: InstanceStaging, width: number, height: number): void {
    const { canvas } = this
    const pixelRatio = getPixelRatio(canvas)
    if (width !== this._width || height !== this._height) {
      this._width = width
      this._height = height
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
    }
    const w = Math.round(Math.max(width, 0) * pixelRatio)
    const h = Math.round(Math.max(height, 0) * pixelRatio)
    const frame = `${w} ${h} ${pixelRatio} ${rects.count} ${rects.hash} ${lines.count} ${lines.hash}`
    if (frame === this._drawn) return
    this._drawn = frame
    this._last = [rects, lines]
    // Assigning a size allocates a new canvas, even when it is the old size.
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    // A pane without any height has nothing to draw to.
    if (w > 0 && h > 0) this._backend.draw(rects, lines, pixelRatio)
  }

  /**
   * Draws the last frame again. A WebGPU canvas can only be read back in the
   * same task that drew it, so an export calls this right before copying it.
   */
  redraw (): void {
    if (this._last !== null && this.canvas.width > 0 && this.canvas.height > 0) {
      this._backend.draw(...this._last, getPixelRatio(this.canvas))
    }
  }

  destroy (): void {
    this._backend.destroy()
    this.canvas.remove()
  }
}

// ── One layer per pane widget ────────────────────────────────────────────────

const _layers = new WeakMap<object, IndicatorLayer>()
/** Widgets whose WebGPU layer is being created, each with a token for that attempt. */
const _pending = new WeakMap<object, symbol>()
const _noWebGPU = new WeakSet<object>()
const _noWebGL = new WeakSet<object>()

/** Whether this pane has a GPU layer, or may still get one. */
export function canUseIndicatorLayer (widget: object): boolean {
  return _layers.has(widget) || (hasWebGPU() && !_noWebGPU.has(widget)) || (isWebGLSupported() && !_noWebGL.has(widget))
}

export function getIndicatorLayer (widget: object): IndicatorLayer | null {
  return _layers.get(widget) ?? null
}

/**
 * The layer of a pane, created when it has none. Null while WebGPU is being set
 * up and when the pane gets no context: this frame is drawn with Canvas2D.
 * @param onChange called when the layer is ready, or has been taken away
 */
export function requestIndicatorLayer (widget: object, container: HTMLElement, onChange: () => void): IndicatorLayer | null {
  const layer = _layers.get(widget)
  if (layer !== undefined) return layer

  const add = (canvas: HTMLCanvasElement, backend: IndicatorLayerBackend): IndicatorLayer => {
    const added = new IndicatorLayer(canvas, backend)
    _layers.set(widget, added)
    container.appendChild(canvas)
    return added
  }
  const giveUp = (backends: WeakSet<object>) => (): void => {
    backends.add(widget)
    destroyIndicatorLayer(widget)
    onChange()
  }

  if (hasWebGPU() && !_noWebGPU.has(widget)) {
    if (_pending.has(widget)) return null
    const token = Symbol('pending')
    const fail = giveUp(_noWebGPU)
    const canvas = createLayerCanvas()
    _pending.set(widget, token)
    IndicatorWebGPULayer.create(canvas, fail).then(backend => {
      if (_pending.get(widget) !== token) {
        backend.destroy() // the pane is gone
        return
      }
      _pending.delete(widget)
      add(canvas, backend)
      onChange()
    }).catch(() => {
      if (_pending.get(widget) === token) fail()
    })
    return null
  }

  if (isWebGLSupported() && !_noWebGL.has(widget) && hasFreeWebGLContext()) {
    const canvas = createLayerCanvas()
    try {
      return add(canvas, new IndicatorWebGLLayer(canvas, giveUp(_noWebGL)))
    } catch {
      _noWebGL.add(widget)
    }
  }
  return null
}

export function destroyIndicatorLayer (widget: object): void {
  _pending.delete(widget)
  _layers.get(widget)?.destroy()
  _layers.delete(widget)
}
