import { getPixelRatio } from './utils/canvas'
import { WebGLCanvas } from './WebGLCanvas'
import { BYTES_PER_BAR, VERTS_PER_BAR, VERT_SRC, FRAG_SRC, setupBlending } from './candleShaders'
import { type BarRenderData, CandleFrame, type CandleRenderer } from './candleFrame'

// ---------------------------------------------------------------------------
// Main-thread WebGL2 candle renderer: used when neither WebGPU nor a worker
// with OffscreenCanvas is available. All visible bars are one instanced draw
// call; CandleFrame decides when the buffer and the canvas need an update.
// Shaders and memory layout are shared with CandleWorkerRenderer.
// ---------------------------------------------------------------------------

/**
 * Minimal local type for EXT_disjoint_timer_query_webgl2. Unlike its WebGL1
 * counterpart it only provides constants; the queries are methods of the context.
 */
interface GPUTimerEXT {
  readonly TIME_ELAPSED_EXT: GLenum
  readonly GPU_DISJOINT_EXT: GLenum
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type)!
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(shader) ?? 'unknown'
    gl.deleteShader(shader)
    throw new Error(`[CandleWebGLRenderer] shader compile error: ${msg}`)
  }
  return shader
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
  const prog = gl.createProgram()!
  gl.attachShader(prog, vert)
  gl.attachShader(prog, frag)
  gl.linkProgram(prog)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`[CandleWebGLRenderer] program link error: ${gl.getProgramInfoLog(prog) ?? 'unknown'}`)
  }
  return prog
}

export class CandleWebGLRenderer implements CandleRenderer {
  private readonly _gl: WebGL2RenderingContext
  private readonly _canvas: HTMLCanvasElement
  private readonly _program: WebGLProgram
  private readonly _vao: WebGLVertexArrayObject
  private readonly _vbo: WebGLBuffer

  private readonly _uPriceFrom: WebGLUniformLocation
  private readonly _uPriceRange: WebGLUniformLocation
  private readonly _uResolution: WebGLUniformLocation
  private readonly _uPixelRatio: WebGLUniformLocation
  private readonly _uBarHalfWidth: WebGLUniformLocation
  private readonly _uRenderMode: WebGLUniformLocation
  private readonly _uOhlcHalfSize: WebGLUniformLocation
  private readonly _uPanOffset: WebGLUniformLocation

  private readonly _frame = new CandleFrame()
  /** Size of the GPU buffer in bars. */
  private _capacity = 0

  //  Dev-mode GPU frame-time profiling via EXT_disjoint_timer_query_webgl2.
  //  Warns to console when GPU frame exceeds the 4 ms budget (60 fps = 16 ms total).
  private _timerExt: GPUTimerEXT | null = null
  private _timerQuery: WebGLQuery | null = null
  // Guard: true only after the first gl.beginQuery() has been called.  Without
  // this, the first frame would try gl.getQueryParameter() on an unused query
  // object which causes an INVALID_OPERATION WebGL error.
  private _timerQueryActive = false

  /** @param onLost called when the browser takes the context away for good */
  constructor(container: HTMLElement, onLost: () => void) {
    const canvas = document.createElement('canvas')
    canvas.style.position = 'absolute'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.zIndex = '0'   // below the indicator GL layer (1) and the Canvas2D layers (2)
    canvas.style.pointerEvents = 'none'
    this._canvas = canvas

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true, // read back by getConvertPictureUrl
      powerPreference: 'high-performance',
      alpha: true
    })
    if (gl === null) throw new Error('[CandleWebGLRenderer] WebGL2 unavailable')
    this._gl = gl

    setupBlending(gl)
    gl.disable(gl.DEPTH_TEST)     // 2D only — no depth reads/writes
    gl.enable(gl.SCISSOR_TEST)    // reject fragments outside the pane canvas

    this._program = createProgram(gl)
    gl.useProgram(this._program)

    // Cache uniform locations
    this._uPriceFrom = gl.getUniformLocation(this._program, 'u_priceFrom')!
    this._uPriceRange = gl.getUniformLocation(this._program, 'u_priceRange')!
    this._uResolution = gl.getUniformLocation(this._program, 'u_resolution')!
    this._uPixelRatio = gl.getUniformLocation(this._program, 'u_pixelRatio')!
    this._uRenderMode = gl.getUniformLocation(this._program, 'u_renderMode')!
    this._uOhlcHalfSize = gl.getUniformLocation(this._program, 'u_ohlcHalfSize')!
    this._uBarHalfWidth = gl.getUniformLocation(this._program, 'u_barHalfWidth')!
    this._uPanOffset = gl.getUniformLocation(this._program, 'u_panOffset')!

    this._vao = gl.createVertexArray()!
    gl.bindVertexArray(this._vao)
    this._vbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo)
    this._setupAttribs(gl)
    gl.bindVertexArray(null)

    // Dev-mode GPU timer — zero overhead in production builds
    if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
      const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as GPUTimerEXT | null
      if (timerExt !== null) {
        this._timerExt = timerExt
        this._timerQuery = gl.createQuery()
      }
    }

    canvas.addEventListener('webglcontextlost', onLost)
    this._onLost = onLost
    // Last, so that a constructor that throws leaves nothing in the page.
    container.appendChild(canvas)
  }

  private readonly _onLost: () => void

  private _setupAttribs(gl: WebGL2RenderingContext): void {
    const bind = (name: string, size: number, type: number, normalized: boolean, offset: number): void => {
      const loc = gl.getAttribLocation(this._program, name)
      if (loc < 0) return
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, size, type, normalized, BYTES_PER_BAR, offset)
      gl.vertexAttribDivisor(loc, 1)
    }
    bind('a_centerX', 1, gl.FLOAT, false, 0)
    bind('a_open', 1, gl.FLOAT, false, 4)
    bind('a_high', 1, gl.FLOAT, false, 8)
    bind('a_low', 1, gl.FLOAT, false, 12)
    bind('a_close', 1, gl.FLOAT, false, 16)
    // normalized=true: GPU divides UNSIGNED_BYTE [0..255] by 255 → [0..1]
    bind('a_wickColor', 4, gl.UNSIGNED_BYTE, true, 20)
    bind('a_bodyColor', 4, gl.UNSIGNED_BYTE, true, 24)
    bind('a_borderColor', 4, gl.UNSIGNED_BYTE, true, 28)
  }

  resize(width: number, height: number): void {
    const pixelRatio = getPixelRatio(this._canvas)
    const newCanvasWidth = Math.round(width * pixelRatio)
    const newCanvasHeight = Math.round(height * pixelRatio)
    this._canvas.style.width = `${width}px`
    this._canvas.style.height = `${height}px`
    // Assigning canvas.width/height clears the canvas even for the same value.
    if (this._canvas.width === newCanvasWidth && this._canvas.height === newCanvasHeight) return
    this._canvas.width = newCanvasWidth
    this._canvas.height = newCanvasHeight
    this._frame.invalidate()
  }

  setData(bars: BarRenderData[]): void {
    const frame = this._frame
    if (!frame.pack(bars) || frame.count === 0) return
    const gl = this._gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo)
    if (frame.count > this._capacity) {
      this._capacity = Math.max(frame.count, this._capacity * 2, 512)
      gl.bufferData(gl.ARRAY_BUFFER, this._capacity * BYTES_PER_BAR, gl.DYNAMIC_DRAW)
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, frame.bytes())
  }

  /**
   * Draw one frame.
   * @param priceFrom    value at the bottom of the pane, as the axis plots it
   * @param priceRange   value at the top minus the one at the bottom (negative on a reversed axis)
   * @param barHalfWidth body width left and right of the wick in CSS pixels
   * @param renderMode   0 = candle (solid/stroke), 1 = ohlc
   * @param ohlcHalfSize half of ohlcSize in CSS pixels (only used when renderMode=1)
   */
  draw(priceFrom: number, priceRange: number, barHalfWidth: number, renderMode = 0, ohlcHalfSize = 0): void {
    const frame = this._frame
    if (!frame.shouldDraw(priceFrom, priceRange, barHalfWidth, renderMode, ohlcHalfSize)) return

    const gl = this._gl
    const canvasWidthPx = this._canvas.width   // physical pixels
    const canvasHeightPx = this._canvas.height

    // Dev-mode GPU timer: read previous frame's result (non-blocking),
    // then begin timing the current frame.
    if (this._timerExt !== null && this._timerQuery !== null) {
      if (this._timerQueryActive) {
        const disjoint = gl.getParameter(this._timerExt.GPU_DISJOINT_EXT) as boolean
        if (!disjoint) {
          const ready = gl.getQueryParameter(this._timerQuery, gl.QUERY_RESULT_AVAILABLE) as boolean
          if (ready) {
            const ns = gl.getQueryParameter(this._timerQuery, gl.QUERY_RESULT) as number
            const ms = ns / 1_000_000
            if (ms > 4) {
              console.warn(`[CandleWebGLRenderer] GPU frame ${ms.toFixed(2)} ms (budget: 4 ms @ 60 fps)`)
            }
          }
        }
      }
      gl.beginQuery(this._timerExt.TIME_ELAPSED_EXT, this._timerQuery)
      this._timerQueryActive = true
    }

    gl.viewport(0, 0, canvasWidthPx, canvasHeightPx)
    gl.scissor(0, 0, canvasWidthPx, canvasHeightPx)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    if (frame.count > 0) {
      gl.useProgram(this._program)
      gl.uniform1f(this._uPriceFrom, priceFrom - frame.originPrice)
      gl.uniform1f(this._uPriceRange, priceRange)
      gl.uniform2f(this._uResolution, canvasWidthPx, canvasHeightPx)
      gl.uniform1f(this._uPixelRatio, getPixelRatio(this._canvas))
      gl.uniform1f(this._uBarHalfWidth, barHalfWidth)
      gl.uniform1i(this._uRenderMode, renderMode)
      gl.uniform1f(this._uOhlcHalfSize, ohlcHalfSize)
      gl.uniform1f(this._uPanOffset, frame.originX)
      gl.bindVertexArray(this._vao)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, VERTS_PER_BAR, frame.count)
      gl.bindVertexArray(null)
    }

    if (this._timerExt !== null && this._timerQuery !== null && this._timerQueryActive) {
      gl.endQuery(this._timerExt.TIME_ELAPSED_EXT)
    }
  }

  destroy(): void {
    const gl = this._gl
    // loseContext() below fires the event too, and this is no failure.
    this._canvas.removeEventListener('webglcontextlost', this._onLost)
    if (this._timerQuery !== null) gl.deleteQuery(this._timerQuery)
    gl.deleteVertexArray(this._vao)
    gl.deleteBuffer(this._vbo)
    gl.deleteProgram(this._program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    this._canvas.remove()
  }

  static isSupported(): boolean {
    return WebGLCanvas.isSupported()
  }
}

// ---------------------------------------------------------------------------
// WeakMap cache: DrawWidget instance → CandleWebGLRenderer
// Avoids re-creating the GL context on every drawImp call and prevents
// leaking the renderer across widget instances.
// ---------------------------------------------------------------------------
const _rendererCache = new WeakMap<object, CandleWebGLRenderer>()
// Widgets for which it did not work out. Trying again on every frame would
// create a context each time and push other charts over the browser's limit.
const _failedWidgets = new WeakSet<object>()

/** @param onLost called after the renderer has been removed because its context was lost */
export function getOrCreateRenderer(
  widgetKey: object,
  container: HTMLElement,
  onLost: () => void
): CandleWebGLRenderer | null {
  if (!WebGLCanvas.isSupported() || _failedWidgets.has(widgetKey)) return null
  let r = _rendererCache.get(widgetKey)
  if (r === undefined) {
    try {
      r = new CandleWebGLRenderer(container, () => {
        _failedWidgets.add(widgetKey)
        destroyRenderer(widgetKey)
        onLost()
      })
      _rendererCache.set(widgetKey, r)
    } catch {
      _failedWidgets.add(widgetKey)
      return null
    }
  }
  return r
}

export function destroyRenderer(widgetKey: object): void {
  const r = _rendererCache.get(widgetKey)
  if (r !== undefined) {
    r.destroy()
    _rendererCache.delete(widgetKey)
  }
}
