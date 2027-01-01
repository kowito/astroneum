import { getPixelRatio } from './utils/canvas'
import { WebGLCanvas } from './WebGLCanvas'
import { setupBlending } from './candleShaders'

// ---------------------------------------------------------------------------
// SharedIndicatorGLCanvas — one WebGL2 context per indicator pane widget,
// shared across IndicatorLineWebGLRenderer and IndicatorRectWebGLRenderer.
//
// Browser limit: ~16 WebGL contexts per page.  Before this change each pane
// created up to 4 separate contexts (candle + line + rect + plugin).  With
// a shared context, indicator sub-panes need only 1 context (line + rect
// share) rather than 2, and the main candle pane drops from 3 to 2.
//
// Dirty-frame protocol
// ────────────────────
// 1. View calls setData() on each renderer  →  may increment _vboVersion.
// 2. View calls sharedCanvas.resize()       →  may increment _sizeVersion.
// 3. View checks anyDirty = lineR.isDirty() || rectR.isDirty()
// 4. If anyDirty:  sharedCanvas.beginFrame() then each renderer.draw().
//    If not dirty: skip — canvas retains last-frame content.
//
// beginFrame() clears the canvas ONCE per frame, sets viewport + scissor, and
// saves the caller from having to repeat that across renderers.
// ---------------------------------------------------------------------------

/** The backdrop behind volume bars: position from the bottom and colour. */
const VOLUME_BACKDROP_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0, 'rgba(46, 116, 255, 0.24)'],
  [0.45, 'rgba(46, 116, 255, 0.08)'],
  [1, 'rgba(46, 116, 255, 0)']
]

const VOLUME_BACKDROP_CSS = `linear-gradient(to top, ${VOLUME_BACKDROP_STOPS.map(([offset, color]) => `${color} ${offset * 100}%`).join(', ')})`

export function drawVolumeBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const gradient = ctx.createLinearGradient(0, height, 0, 0)
  VOLUME_BACKDROP_STOPS.forEach(([offset, color]) => { gradient.addColorStop(offset, color) })
  ctx.save()
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}

export class SharedIndicatorGLCanvas {
  private readonly _canvas: HTMLCanvasElement
  private readonly _gl: WebGL2RenderingContext
  private _volumeBackdrop = false

  // Incremented whenever the canvas dimensions change. Renderers that cache
  // _lastSizeVersion use this to detect stale draws after a resize.
  private _sizeVersion = 0

  /** @param onLost called when the browser takes the context away for good */
  constructor(container: HTMLElement, private readonly _onLost: () => void) {
    const canvas = document.createElement('canvas')
    canvas.style.position = 'absolute'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.zIndex = '1'   // above the candle GL canvas (0), below the Canvas2D layers (2)
    canvas.style.pointerEvents = 'none'
    this._canvas = canvas

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true, // read back by getConvertPictureUrl
      powerPreference: 'high-performance',
      alpha: true
    })
    if (gl === null) throw new Error('[SharedIndicatorGLCanvas] WebGL2 unavailable')
    this._gl = gl

    // Global state — set once, shared by all renderers on this context.
    setupBlending(gl)
    gl.disable(gl.DEPTH_TEST)     // 2D rendering only — no depth reads/writes
    gl.enable(gl.SCISSOR_TEST)    // reject fragments outside the pane canvas

    canvas.addEventListener('webglcontextlost', this._onLost)
    container.appendChild(canvas)
  }

  get gl(): WebGL2RenderingContext { return this._gl }
  get canvas(): HTMLCanvasElement { return this._canvas }

  /** Whether the backdrop behind volume bars is painted under this canvas. */
  get volumeBackdrop(): boolean { return this._volumeBackdrop }

  setVolumeBackdrop(visible: boolean): void {
    if (this._volumeBackdrop === visible) return
    this._volumeBackdrop = visible
    this._canvas.style.background = visible ? VOLUME_BACKDROP_CSS : ''
  }

  /** Increments whenever the canvas is resized; renderers use this to detect stale state. */
  get sizeVersion(): number { return this._sizeVersion }

  /**
   * Resize the shared canvas (idempotent — no-op when dimensions are unchanged).
   * Increments sizeVersion so that all renderers' isDirty() returns true after a resize,
   * ensuring they redraw even when their VBO data is unchanged.
   */
  resize(width: number, height: number): void {
    const pixelRatio = getPixelRatio(this._canvas)
    const w = Math.round(width * pixelRatio)
    const h = Math.round(height * pixelRatio)
    this._canvas.style.width = `${width}px`
    this._canvas.style.height = `${height}px`
    if (this._canvas.width === w && this._canvas.height === h) return
    this._canvas.width = w
    this._canvas.height = h
    this._sizeVersion++
  }

  /**
   * Begin a new render frame: set viewport + scissor, clear the canvas.
   * Call exactly ONCE per dirty frame, before any renderer's draw() runs.
   */
  beginFrame(): void {
    const gl = this._gl
    const w = this._canvas.width
    const h = this._canvas.height
    gl.viewport(0, 0, w, h)
    gl.scissor(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  destroy(): void {
    // loseContext() fires the event too, and this is no failure.
    this._canvas.removeEventListener('webglcontextlost', this._onLost)
    this._gl.getExtension('WEBGL_lose_context')?.loseContext()
    this._canvas.remove()
  }
}

// ---------------------------------------------------------------------------
// Module-level WeakMap — one SharedIndicatorGLCanvas per pane widget.
// ---------------------------------------------------------------------------

const _cache = new WeakMap<object, SharedIndicatorGLCanvas>()
/** Widgets that got no context or lost it; they draw with Canvas2D. */
const _failedWidgets = new WeakSet<object>()

export function getSharedIndicatorGLCanvas(widgetKey: object): SharedIndicatorGLCanvas | null {
  return _cache.get(widgetKey) ?? null
}

/** @param onLost called when the context is lost; the caller removes the canvas and its renderers */
export function getOrCreateSharedIndicatorGLCanvas(
  widgetKey: object,
  container: HTMLElement,
  onLost: () => void
): SharedIndicatorGLCanvas | null {
  if (!WebGLCanvas.isSupported() || _failedWidgets.has(widgetKey)) return null
  let c = _cache.get(widgetKey)
  if (c === undefined) {
    try {
      c = new SharedIndicatorGLCanvas(container, () => {
        _failedWidgets.add(widgetKey)
        onLost()
      })
      _cache.set(widgetKey, c)
    } catch {
      _failedWidgets.add(widgetKey)
      return null
    }
  }
  return c
}

export function destroySharedIndicatorGLCanvas(widgetKey: object): void {
  const c = _cache.get(widgetKey)
  if (c !== undefined) {
    c.destroy()
    _cache.delete(widgetKey)
  }
}
