// ---------------------------------------------------------------------------
// CandleWorkerRenderer — OffscreenCanvas + Web Worker candle renderer.
//
// Architecture:
//   Main thread  — packing the bars and deciding what changed (CandleFrame)
//   Worker       — gl.bufferSubData + gl.drawArraysInstanced (GPU driver calls)
//
// Moving the GPU-command submission off the main thread means scroll/hover
// events are no longer blocked by the GL driver during candle draw calls,
// eliminating the ~1-2 ms main-thread stalls visible in worst-case profiles.
//
// Worker message protocol (main → worker). Messages are handled in order, so
// everything may be sent right after 'init', without waiting for an answer:
//   { type: 'init',    canvas: OffscreenCanvas }
//   { type: 'upload',  bytes: Uint8Array, count: number }
//   { type: 'draw',    barCount, priceFrom, priceRange, barHalfWidth,
//                      renderMode, ohlcHalfSize, panOffset,
//                      physW, physH, pixelRatio }
//   { type: 'destroy' }
//
// Worker → main:
//   { type: 'error', msg: string }  — the worker cannot draw (any more)
//
// Fallback: when OffscreenCanvas or Worker is unavailable or the worker fails
// (a Content-Security-Policy without blob: workers, a lost context), CandleBarView
// uses CandleWebGLRenderer (main-thread GL) instead.
// ---------------------------------------------------------------------------

import { isWebGLSupported } from './webglContexts'
import { BYTES_PER_BAR, VERTS_PER_BAR, VERT_SRC, FRAG_SRC } from './candleShaders'
import { type BarRenderData, CandleFrame, type CandleRenderer } from './candleFrame'
import { getPixelRatio } from './utils/canvas'

// ---------------------------------------------------------------------------
// Worker source — built once at module load, reused per renderer instance.
// JSON.stringify embeds the shader strings safely (handles newlines, quotes…).
// ---------------------------------------------------------------------------
function _buildWorkerSrc(): string {
  return /* js */`'use strict';
const BYTES_PER_BAR  = ${BYTES_PER_BAR};
const VERTS_PER_BAR  = ${VERTS_PER_BAR};
const VERT_SRC = ${JSON.stringify(VERT_SRC)};
const FRAG_SRC = ${JSON.stringify(FRAG_SRC)};

let gl, program, vao, vbo, capacity = 0;
let ready = false;
let uPriceFrom, uPriceRange, uResolution, uPixelRatio,
    uBarHalfWidth, uRenderMode, uOhlcHalfSize, uPanOffset;

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(s) || 'unknown';
    gl.deleteShader(s);
    throw new Error('shader compile error: ' + msg);
  }
  return s;
}

function init(canvas) {
  gl = canvas.getContext('webgl2', {
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
    alpha: true
  });
  if (!gl) throw new Error('WebGL2 unavailable in worker');
  canvas.addEventListener('webglcontextlost', function() {
    ready = false;
    self.postMessage({ type: 'error', msg: 'WebGL context lost' });
  });

  // See setupBlending() in candleShaders.ts.
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.SCISSOR_TEST);

  const vert = compile(gl.VERTEX_SHADER, VERT_SRC);
  const frag = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  program = gl.createProgram();
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('program link error: ' + (gl.getProgramInfoLog(program) || 'unknown'));
  }
  gl.useProgram(program);

  uPriceFrom    = gl.getUniformLocation(program, 'u_priceFrom');
  uPriceRange   = gl.getUniformLocation(program, 'u_priceRange');
  uResolution   = gl.getUniformLocation(program, 'u_resolution');
  uPixelRatio   = gl.getUniformLocation(program, 'u_pixelRatio');
  uBarHalfWidth = gl.getUniformLocation(program, 'u_barHalfWidth');
  uRenderMode   = gl.getUniformLocation(program, 'u_renderMode');
  uOhlcHalfSize = gl.getUniformLocation(program, 'u_ohlcHalfSize');
  uPanOffset    = gl.getUniformLocation(program, 'u_panOffset');

  vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);

  const stride = BYTES_PER_BAR;
  function bindF32(name, offset) {
    const loc = gl.getAttribLocation(program, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 1, gl.FLOAT, false, stride, offset);
    gl.vertexAttribDivisor(loc, 1);
  }
  function bindU8Color(name, offset) {
    const loc = gl.getAttribLocation(program, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 4, gl.UNSIGNED_BYTE, true, stride, offset);
    gl.vertexAttribDivisor(loc, 1);
  }
  bindF32      ('a_centerX',      0);
  bindF32      ('a_open',         4);
  bindF32      ('a_high',         8);
  bindF32      ('a_low',         12);
  bindF32      ('a_close',       16);
  bindU8Color  ('a_wickColor',   20);
  bindU8Color  ('a_bodyColor',   24);
  bindU8Color  ('a_borderColor', 28);
  gl.bindVertexArray(null);
  ready = true;
}

self.onmessage = function(e) {
  const msg = e.data;
  if (msg.type === 'init') {
    try { init(msg.canvas); }
    catch (err) { self.postMessage({ type: 'error', msg: String(err) }); }
    return;
  }
  if (msg.type === 'destroy') {
    const ext = gl && gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    self.close();
    return;
  }
  if (!ready) return;
  switch (msg.type) {
    case 'upload': {
      const { bytes, count } = msg;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      if (count > capacity) {
        capacity = Math.max(count, capacity * 2, 512);
        gl.bufferData(gl.ARRAY_BUFFER, capacity * BYTES_PER_BAR, gl.DYNAMIC_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, bytes);
      break;
    }

    case 'draw': {
      const {
        barCount, priceFrom, priceRange, barHalfWidth,
        renderMode, ohlcHalfSize, panOffset,
        physW, physH, pixelRatio
      } = msg;
      // Here and not in a message of its own: resizing clears the canvas, and
      // the browser could show the empty one before the next message arrives.
      const canvas = gl.canvas;
      if (canvas.width !== physW || canvas.height !== physH) {
        canvas.width  = physW;
        canvas.height = physH;
      }
      gl.viewport(0, 0, physW, physH);
      gl.scissor(0, 0, physW, physH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (barCount === 0) break;
      gl.useProgram(program);
      gl.uniform1f(uPriceFrom,    priceFrom);
      gl.uniform1f(uPriceRange,   priceRange);
      gl.uniform2f(uResolution,   physW, physH);
      gl.uniform1f(uPixelRatio,   pixelRatio);
      gl.uniform1f(uBarHalfWidth, barHalfWidth);
      gl.uniform1i(uRenderMode,   renderMode);
      gl.uniform1f(uOhlcHalfSize, ohlcHalfSize);
      gl.uniform1f(uPanOffset,    panOffset);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, VERTS_PER_BAR, barCount);
      gl.bindVertexArray(null);
      break;
    }
  }
};
`
}

let _workerSrcCache: string | null = null
function _getWorkerSrc(): string {
  if (_workerSrcCache === null) _workerSrcCache = _buildWorkerSrc()
  return _workerSrcCache
}

// ---------------------------------------------------------------------------
// CandleWorkerRenderer
//
// Mirrors the public API of CandleWebGLRenderer so CandleBarView can swap
// between the two without any call-site changes.
// ---------------------------------------------------------------------------
export class CandleWorkerRenderer implements CandleRenderer {
  private readonly _canvas: HTMLCanvasElement
  private readonly _worker: Worker
  private readonly _frame = new CandleFrame()

  // Physical pixel dimensions (updated in resize)
  private _physW = 0
  private _physH = 0
  private _pixelRatio = 1

  /** @param onFailure called once when the worker cannot draw (any more) */
  constructor(container: HTMLElement, onFailure: () => void) {
    // Create the placeholder canvas element (CSS styling only after transfer)
    const canvas = document.createElement('canvas')
    canvas.style.position = 'absolute'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.zIndex = '0'   // below the indicator GL layer (1) and the Canvas2D layers (2)
    canvas.style.pointerEvents = 'none'
    this._canvas = canvas

    // Spawn the worker from a Blob URL — safe for library bundles (no import path)
    const blob = new Blob([_getWorkerSrc()], { type: 'application/javascript' })
    const blobUrl = URL.createObjectURL(blob)
    try {
      this._worker = new Worker(blobUrl)
    } finally {
      URL.revokeObjectURL(blobUrl)   // fetched by now, or refused; safe to revoke
    }

    const fail = (message: string): void => {
      this._worker.onerror = null
      this._worker.onmessage = null
      // eslint-disable-next-line no-console
      console.warn(`[CandleWorkerRenderer] ${message}; drawing on the main thread instead`)
      onFailure()
    }
    // A worker blocked by a Content-Security-Policy reports it here, not above.
    this._worker.onerror = (ev) => { fail(ev.message || 'the worker could not be started') }
    this._worker.onmessage = (ev: MessageEvent<{ type: string; msg: string }>) => {
      if (ev.data.type === 'error') fail(ev.data.msg)
    }

    // Transfer canvas control to the worker (zero-copy — the OffscreenCanvas
    // is a Transferable, so no pixel data is copied across the thread boundary)
    const offscreen = canvas.transferControlToOffscreen()
    this._worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen])
    // Last, so that a constructor that throws leaves nothing in the page.
    container.appendChild(canvas)
  }

  setData(bars: BarRenderData[]): void {
    const frame = this._frame
    if (!frame.pack(bars) || frame.count === 0) return
    // The worker gets its own copy; this thread packs the next frame into the buffer.
    const bytes = frame.bytes().slice()
    this._worker.postMessage({ type: 'upload', bytes, count: frame.count }, [bytes.buffer])
  }

  resize(width: number, height: number): void {
    const pixelRatio = getPixelRatio(this._canvas)
    const physW = Math.round(width * pixelRatio)
    const physH = Math.round(height * pixelRatio)

    // Update CSS geometry (worker controls physical dimensions)
    this._canvas.style.width = `${width}px`
    this._canvas.style.height = `${height}px`

    if (physW === this._physW && physH === this._physH && pixelRatio === this._pixelRatio) return
    this._physW = physW
    this._physH = physH
    this._pixelRatio = pixelRatio
    this._frame.invalidate()
  }

  /** Posts the uniforms to the worker, which draws. Parameters as in CandleWebGLRenderer. */
  draw(priceFrom: number, priceRange: number, barHalfWidth: number, renderMode = 0, ohlcHalfSize = 0): void {
    const frame = this._frame
    if (!frame.shouldDraw(priceFrom, priceRange, barHalfWidth, renderMode, ohlcHalfSize)) return
    this._worker.postMessage({
      type: 'draw',
      barCount: frame.count,
      priceFrom: priceFrom - frame.originPrice,
      priceRange,
      barHalfWidth,
      renderMode,
      ohlcHalfSize,
      panOffset: frame.originX,
      physW: this._physW,
      physH: this._physH,
      pixelRatio: this._pixelRatio
    })
  }

  destroy(): void {
    this._worker.onerror = null
    this._worker.onmessage = null
    // The worker releases its GL context and closes itself.
    this._worker.postMessage({ type: 'destroy' })
    this._canvas.remove()
  }

  static isSupported(): boolean {
    return (
      isWebGLSupported() &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof Worker !== 'undefined'
    )
  }
}

// ---------------------------------------------------------------------------
// WeakMap cache — one CandleWorkerRenderer per widget instance
// ---------------------------------------------------------------------------
const _workerCache = new WeakMap<object, CandleWorkerRenderer>()
/** Widgets whose worker failed; they stay with the main-thread renderer. */
const _failedWidgets = new WeakSet<object>()

/** @param onFailure called after the renderer has been removed because its worker failed */
export function getOrCreateWorkerRenderer(
  widgetKey: object,
  container: HTMLElement,
  onFailure: () => void
): CandleWorkerRenderer | null {
  if (!CandleWorkerRenderer.isSupported() || _failedWidgets.has(widgetKey)) return null
  let r = _workerCache.get(widgetKey)
  if (r === undefined) {
    try {
      r = new CandleWorkerRenderer(container, () => {
        _failedWidgets.add(widgetKey)
        destroyWorkerRenderer(widgetKey)
        onFailure()
      })
      _workerCache.set(widgetKey, r)
    } catch {
      _failedWidgets.add(widgetKey)
      return null
    }
  }
  return r
}

export function destroyWorkerRenderer(widgetKey: object): void {
  const r = _workerCache.get(widgetKey)
  if (r !== undefined) {
    r.destroy()
    _workerCache.delete(widgetKey)
  }
}
