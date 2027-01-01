import { getPixelRatio } from './utils/canvas'
import { WebGLCanvas } from './WebGLCanvas'
import { setupBlending } from './candleShaders'

export class IndicatorPluginWebGLRenderer {
  private readonly _canvas: HTMLCanvasElement
  private readonly _gl: WebGL2RenderingContext
  private readonly _vboCache = new Map<string, WebGLBuffer>()

  /** @param onLost called when the browser takes the context away for good */
  constructor (container: HTMLElement, private readonly _onLost: () => void) {
    const canvas = document.createElement('canvas')
    canvas.style.position = 'absolute'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.zIndex = '1'
    canvas.style.pointerEvents = 'none'
    this._canvas = canvas

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true, // read back by getConvertPictureUrl
      powerPreference: 'high-performance',
      alpha: true
    })
    if (gl === null) throw new Error('[IndicatorPluginWebGLRenderer] WebGL2 unavailable')
    this._gl = gl

    setupBlending(gl)
    gl.disable(gl.DEPTH_TEST)     // 2D rendering only — no depth reads/writes
    gl.enable(gl.SCISSOR_TEST)    // reject fragments outside the pane canvas

    canvas.addEventListener('webglcontextlost', this._onLost)
    container.appendChild(canvas)
  }

  getContext (): WebGL2RenderingContext {
    return this._gl
  }

  getOrCreateVbo (key: string): WebGLBuffer {
    let vbo = this._vboCache.get(key)
    if (vbo === undefined) {
      vbo = this._gl.createBuffer() ?? undefined
      if (vbo === undefined) {
        throw new Error('[IndicatorPluginWebGLRenderer] Failed to create buffer')
      }
      this._vboCache.set(key, vbo)
    }
    return vbo
  }

  /** Frees the buffers of indicators that are not drawn any more. */
  retainVbos (keys: ReadonlySet<string>): void {
    this._vboCache.forEach((vbo, key) => {
      if (!keys.has(key)) {
        this._gl.deleteBuffer(vbo)
        this._vboCache.delete(key)
      }
    })
  }

  resize (width: number, height: number): void {
    const pixelRatio = getPixelRatio(this._canvas)
    const newCanvasWidth = Math.round(width * pixelRatio)
    const newCanvasHeight = Math.round(height * pixelRatio)
    this._canvas.style.width = `${width}px`
    this._canvas.style.height = `${height}px`
    if (this._canvas.width === newCanvasWidth && this._canvas.height === newCanvasHeight) return
    this._canvas.width = newCanvasWidth
    this._canvas.height = newCanvasHeight
  }

  beginFrame (): void {
    const gl = this._gl
    const w  = this._canvas.width
    const h  = this._canvas.height
    gl.viewport(0, 0, w, h)
    gl.scissor(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  destroy (): void {
    // loseContext() below fires the event too, and this is no failure.
    this._canvas.removeEventListener('webglcontextlost', this._onLost)
    this._vboCache.forEach(vbo => {
      this._gl.deleteBuffer(vbo)
    })
    this._vboCache.clear()

    this._gl.getExtension('WEBGL_lose_context')?.loseContext()
    this._canvas.remove()
  }
}

const _pluginRendererCache = new WeakMap<object, IndicatorPluginWebGLRenderer>()
/** Widgets that got no context or lost it; their plugins draw with render2D. */
const _failedWidgets = new WeakSet<object>()

export function getIndicatorPluginRenderer (widgetKey: object): IndicatorPluginWebGLRenderer | null {
  return _pluginRendererCache.get(widgetKey) ?? null
}

/** @param onLost called after the renderer has been removed because its context was lost */
export function getOrCreateIndicatorPluginRenderer (
  widgetKey: object,
  container: HTMLElement,
  onLost: () => void
): IndicatorPluginWebGLRenderer | null {
  if (!WebGLCanvas.isSupported() || _failedWidgets.has(widgetKey)) return null
  let renderer = _pluginRendererCache.get(widgetKey)
  if (renderer === undefined) {
    try {
      renderer = new IndicatorPluginWebGLRenderer(container, () => {
        _failedWidgets.add(widgetKey)
        destroyIndicatorPluginRenderer(widgetKey)
        onLost()
      })
      _pluginRendererCache.set(widgetKey, renderer)
    } catch {
      _failedWidgets.add(widgetKey)
      return null
    }
  }
  return renderer
}

export function destroyIndicatorPluginRenderer (widgetKey: object): void {
  const renderer = _pluginRendererCache.get(widgetKey)
  if (renderer !== undefined) {
    renderer.destroy()
    _pluginRendererCache.delete(widgetKey)
  }
}
