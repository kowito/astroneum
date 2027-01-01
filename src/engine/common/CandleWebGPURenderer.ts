/**
 * CandleWebGPURenderer — WebGPU candle renderer.
 *
 * Architecture
 * ────────────
 * Mirrors the full CandleWebGLRenderer feature set in the WebGPU API:
 *   • Same 32-byte packed per-instance buffer layout (5 × f32 + 3 × u8×4)
 *   • Same 18-vertex shader expanding OHLC + Candle quads, in WGSL. Change it
 *     together with the GLSL one in candleShaders.ts
 *   • Same CandleFrame deciding what has to be uploaded and drawn
 *   • GPUQueue.writeBuffer replaces gl.bufferSubData
 *   • Single instanced draw call (drawPrimitives triangles×18 × barCount)
 *
 * Fallback order (CandleBarView):
 *   CandleWebGPURenderer → CandleWorkerRenderer → CandleWebGLRenderer → Canvas2D
 */

import { getPixelRatio } from './utils/canvas'
import { BYTES_PER_BAR, VERTS_PER_BAR } from './candleShaders'
import { type BarRenderData, CandleFrame, type CandleRenderer } from './candleFrame'
import { ALPHA_BLEND, getSharedGPUDevice, hasWebGPU, oncePerDevice } from './webgpuDevice'

// ── WGSL shader source (one module, two entry points) ──────────────────────

const WGSL_SRC = /* wgsl */`
struct Uniforms {
  priceFrom    : f32,
  priceRange   : f32,
  resolutionX  : f32,
  resolutionY  : f32,
  pixelRatio   : f32,
  barHalfWidth : f32,
  renderMode   : u32,  // 0 = candle, 1 = ohlc
  ohlcHalfSize : f32,
  panOffset    : f32,
}

@group(0) @binding(0) var<uniform> u : Uniforms;

struct InstanceIn {
  @location(0) centerX     : f32,
  @location(1) open        : f32,
  @location(2) high        : f32,
  @location(3) low         : f32,
  @location(4) close       : f32,
  @location(5) wickColor   : vec4<f32>,  // normalised [0,1]
  @location(6) bodyColor   : vec4<f32>,
  @location(7) borderColor : vec4<f32>,
}

struct VertOut {
  @builtin(position)              pos   : vec4<f32>,
  @location(0) @interpolate(flat) color : vec4<f32>,
  // Left, top, right and bottom of the area that this quad leaves free.
  @location(1) @interpolate(flat) hole  : vec4<f32>,
}

// Unit-quad vertex for a 2-triangle (6-vert) quad.
fn unitQuad(id: u32) -> vec2<f32> {
  switch id {
    case 0u: { return vec2(0.0, 0.0); }
    case 1u: { return vec2(1.0, 0.0); }
    case 2u: { return vec2(0.0, 1.0); }
    case 3u: { return vec2(0.0, 1.0); }
    case 4u: { return vec2(1.0, 0.0); }
    default: { return vec2(1.0, 1.0); }
  }
}

fn priceToPhysY(price: f32) -> f32 {
  let rate = (price - u.priceFrom) / u.priceRange;
  return (1.0 - rate) * u.resolutionY;
}

fn physToNdc(x: f32, y: f32) -> vec4<f32> {
  return vec4(
    x / u.resolutionX * 2.0 - 1.0,
    1.0 - y / u.resolutionY * 2.0,
    0.0, 1.0
  );
}

@vertex
fn vs_main(inst: InstanceIn, @builtin(vertex_index) vid: u32) -> VertOut {
  let quad = vid / 6u;
  let unit = unitQuad(vid % 6u);

  let highY  = priceToPhysY(inst.high);
  let lowY   = priceToPhysY(inst.low);
  let openY  = priceToPhysY(inst.open);
  let closeY = priceToPhysY(inst.close);
  let top    = min(highY, lowY);    // a reversed axis has the low on top
  let bottom = max(highY, lowY);

  let pr = u.pixelRatio;
  let x  = (inst.centerX + u.panOffset) * pr;  // left edge of the wick
  let hw = u.barHalfWidth * pr;

  var rect  = vec4<f32>(0.0);       // left, top, right, bottom
  var hole  = vec4<f32>(0.0);
  var color = inst.bodyColor;

  if u.renderMode == 1u {
    // OHLC mode
    let size      = u.ohlcHalfSize * 2.0 * pr;
    let halfFloor = floor(u.ohlcHalfSize) * pr;
    if quad == 0u {
      rect = vec4(x - halfFloor, top, x - halfFloor + size, bottom);
    } else if quad == 1u {
      let y = min(openY, bottom - size);
      rect = vec4(x - hw, y, max(x - halfFloor, x - hw), y + size);
    } else {
      let y = min(closeY, bottom - size);
      rect = vec4(x + halfFloor, y, max(x + hw, x + halfFloor), y + size);
    }
  } else {
    // Candle mode (solid / stroke)
    let bodyTop    = min(openY, closeY);
    let bodyBottom = max(max(openY, closeY), bodyTop + pr);
    let body       = vec4(x - hw, bodyTop, x + hw + pr, bodyBottom);
    let inner      = vec4(body.xy + pr, body.zw - pr);
    let hasInner   = inner.z > inner.x && inner.w > inner.y;
    let hollow     = inst.bodyColor.a == 0.0;

    if quad == 0u {
      rect  = vec4(x, top, x + pr, bottom);
      color = inst.wickColor;
      if hollow { hole = body; }
    } else if quad == 1u {
      rect = body;
      // A body too small for a border is filled with one colour.
      if hasInner || hollow { color = inst.borderColor; }
      if hasInner { hole = inner; }
    } else if hasInner {
      rect = inner;
    }
  }

  return VertOut(physToNdc(mix(rect.x, rect.z, unit.x), mix(rect.y, rect.w, unit.y)), color, hole);
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let pos = in.pos.xy;
  if all(pos >= in.hole.xy) && all(pos < in.hole.zw) { discard; }
  return in.color;
}
`

// ── Per-widget factory (same pattern as CandleWebGLRenderer) ─────────────────
const _renderers = new WeakMap<object, CandleWebGPURenderer>()
/** Widgets whose renderer is being created, each with a token for that attempt. */
const _pending = new WeakMap<object, symbol>()
/** Widgets that stay with the WebGL renderers: no adapter, or the device was lost. */
const _failedWidgets = new WeakSet<object>()

export function getWebGPURenderer(key: object): CandleWebGPURenderer | null {
  return _renderers.get(key) ?? null
}

/**
 * Starts creating the WebGPU renderer of a widget, unless that is under way.
 * @param onChange called when the renderer is ready, or not available (any more)
 * @returns whether the renderer may still come; false means use another one
 */
export function requestWebGPURenderer(
  key: object,
  container: HTMLElement,
  onChange: () => void
): boolean {
  if (_failedWidgets.has(key) || !hasWebGPU()) return false
  if (_pending.has(key)) return true
  const token = Symbol('pending')
  _pending.set(key, token)
  const fail = (): void => {
    _failedWidgets.add(key)
    destroyWebGPURenderer(key)
    onChange()
  }
  CandleWebGPURenderer.create(container, fail).then(renderer => {
    if (_pending.get(key) !== token) {
      renderer.destroy() // the widget is gone or no longer draws candles
      return
    }
    _pending.delete(key)
    _renderers.set(key, renderer)
    onChange()
  }).catch(() => {
    if (_pending.get(key) === token) fail()
  })
  return true
}

export function destroyWebGPURenderer(key: object): void {
  _pending.delete(key)
  const r = _renderers.get(key)
  if (r !== undefined) {
    r.destroy()
    _renderers.delete(key)
  }
}

// ── Renderer ──────────────────────────────────────────────────────────────────

/**
 * Uniform buffer layout (9 × f32 + 1 × u32 = 40 bytes, padded to 48).
 *
 *  offset  0: priceFrom   (f32)
 *  offset  4: priceRange  (f32)
 *  offset  8: resolutionX (f32)
 *  offset 12: resolutionY (f32)
 *  offset 16: pixelRatio  (f32)
 *  offset 20: barHalfWidth(f32)
 *  offset 24: renderMode  (u32)
 *  offset 28: ohlcHalfSize(f32)
 *  offset 32: panOffset   (f32)
 *  offset 36: (padding)
 */
const UBO_SIZE = 48

// The async variant rejects when the shader or the pipeline is not accepted;
// the synchronous one returns an unusable pipeline that draws nothing.
async function createPipeline(device: GPUDevice, format: GPUTextureFormat): Promise<GPURenderPipeline> {
  const module = device.createShaderModule({ code: WGSL_SRC })
  return await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'vs_main',
      // Same packed 32-byte stride as the WebGL path
      buffers: [{
        arrayStride: BYTES_PER_BAR,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32' },   // centerX
          { shaderLocation: 1, offset: 4, format: 'float32' },   // open
          { shaderLocation: 2, offset: 8, format: 'float32' },   // high
          { shaderLocation: 3, offset: 12, format: 'float32' },  // low
          { shaderLocation: 4, offset: 16, format: 'float32' },  // close
          { shaderLocation: 5, offset: 20, format: 'unorm8x4' }, // wickColor
          { shaderLocation: 6, offset: 24, format: 'unorm8x4' }, // bodyColor
          { shaderLocation: 7, offset: 28, format: 'unorm8x4' }  // borderColor
        ]
      }]
    },
    fragment: { module, entryPoint: 'fs_main', targets: [{ format, blend: ALPHA_BLEND }] },
    primitive: { topology: 'triangle-list' }
  })
}

export class CandleWebGPURenderer implements CandleRenderer {
  private readonly _canvas: HTMLCanvasElement
  private readonly _context: GPUCanvasContext
  private readonly _device: GPUDevice
  private readonly _format: GPUTextureFormat
  private readonly _pipeline: GPURenderPipeline
  private readonly _uniformBuffer: GPUBuffer
  private readonly _uniformBindGroup: GPUBindGroup

  // Per-frame vertex/instance buffers — grow as needed (never shrink).
  private _instanceBuffer: GPUBuffer | null = null
  private _instanceCapacity = 0

  private readonly _frame = new CandleFrame()

  // Pre-allocated uniform data — avoids a new Float32Array every draw() call.
  private readonly _uniformData = new Float32Array(UBO_SIZE / 4)
  private readonly _uniformU32 = new Uint32Array(this._uniformData.buffer)

  private _lastDraw: [number, number, number, number, number] | null = null
  private _destroyed = false

  // P2-A: Render bundle — pre-recorded GPU command sequence, valid for one
  // instance buffer. Replays at ~0.1 ms vs ~0.8 ms for a full render-pass encode.
  private _renderBundle: GPURenderBundle | null = null

  // P2-C: Indirect draw buffer — GPU reads instance count, eliminating a
  // device.queue.writeBuffer call for the draw args per frame.
  private readonly _indirectBuffer: GPUBuffer

  // Private constructor — use `CandleWebGPURenderer.create()`.
  private constructor(
    canvas: HTMLCanvasElement,
    context: GPUCanvasContext,
    device: GPUDevice,
    format: GPUTextureFormat,
    pipeline: GPURenderPipeline,
    uniformBuffer: GPUBuffer,
    uniformBindGroup: GPUBindGroup
  ) {
    this._canvas = canvas
    this._context = context
    this._device = device
    this._format = format
    this._pipeline = pipeline
    this._uniformBuffer = uniformBuffer
    this._uniformBindGroup = uniformBindGroup

    // P2-C: create indirect draw buffer (4 × u32: vertexCount, instanceCount, firstVertex, firstInstance)
    this._indirectBuffer = device.createBuffer({
      size: 16,   // 4 × u32
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
    })
  }

  /**
   * Async factory — requests adapter + device, compiles pipeline.
   * @param onLost called when the browser takes the device away
   */
  static async create(container: HTMLElement, onLost: () => void): Promise<CandleWebGPURenderer> {
    const device = await getSharedGPUDevice()
    const format = navigator.gpu.getPreferredCanvasFormat()
    const pipeline = await oncePerDevice(device, 'candles', async () => await createPipeline(device, format))

    const canvas = document.createElement('canvas')
    // z-index 0: below the indicator GL layer (1) and the Canvas2D layers (2). This
    // canvas is created asynchronously, often after the indicator layer, so DOM
    // order alone would put candles over the indicator lines.
    canvas.style.cssText = 'position:absolute;top:0;left:0;z-index:0;pointer-events:none;'

    const gpuCtx = canvas.getContext('webgpu') as GPUCanvasContext | null
    if (gpuCtx === null) throw new Error('[CandleWebGPURenderer] Cannot get WebGPU canvas context')

    gpuCtx.configure({
      device,
      format,
      alphaMode: 'premultiplied'
    })

    // Uniform buffer
    const uniformBuffer = device.createBuffer({
      size: UBO_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })

    const uniformBindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }]
    })

    const renderer = new CandleWebGPURenderer(canvas, gpuCtx, device, format, pipeline, uniformBuffer, uniformBindGroup)
    void device.lost.then(() => {
      if (!renderer._destroyed) onLost()
    })
    // Last, so that a failed attempt leaves nothing in the page.
    container.appendChild(canvas)
    return renderer
  }

  // ── Resize ────────────────────────────────────────────────────────────────

  resize(width: number, height: number): void {
    const pr = getPixelRatio(this._canvas)
    const pw = Math.round(width * pr)
    const ph = Math.round(height * pr)
    this._canvas.style.width = `${width}px`
    this._canvas.style.height = `${height}px`
    if (this._canvas.width === pw && this._canvas.height === ph) return
    this._canvas.width = pw
    this._canvas.height = ph
    this._frame.invalidate()
  }

  // ── Data upload ───────────────────────────────────────────────────────────

  setData(bars: BarRenderData[]): void {
    const frame = this._frame
    if (!frame.pack(bars)) return
    const { queue } = this._device
    if (frame.count > 0) {
      if (this._instanceBuffer === null || frame.count > this._instanceCapacity) {
        this._instanceCapacity = Math.max(frame.count, this._instanceCapacity * 2, 512)
        this._instanceBuffer?.destroy()
        this._instanceBuffer = this._device.createBuffer({
          size: this._instanceCapacity * BYTES_PER_BAR,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
        })
        this._renderBundle = null // recorded with the old buffer
      }
      queue.writeBuffer(this._instanceBuffer, 0, frame.bytes())
    }
    // P2-C: the draw arguments (vertexCount, instanceCount, 0, 0)
    queue.writeBuffer(this._indirectBuffer, 0, new Uint32Array([VERTS_PER_BAR, frame.count, 0, 0]))
  }

  // ── Render ────────────────────────────────────────────────────────────────

  /** Draws one frame. Parameters as in CandleWebGLRenderer. */
  draw(priceFrom: number, priceRange: number, barHalfWidth: number, renderMode = 0, ohlcHalfSize = 0): void {
    // A pane without any height has no texture to draw to.
    if (this._canvas.width === 0 || this._canvas.height === 0) return
    const frame = this._frame
    if (!frame.shouldDraw(priceFrom, priceRange, barHalfWidth, renderMode, ohlcHalfSize)) return
    this._lastDraw = [priceFrom, priceRange, barHalfWidth, renderMode, ohlcHalfSize]

    // Write uniform buffer (layout matching the WGSL struct)
    this._uniformData[0] = priceFrom - frame.originPrice
    this._uniformData[1] = priceRange
    this._uniformData[2] = this._canvas.width
    this._uniformData[3] = this._canvas.height
    this._uniformData[4] = getPixelRatio(this._canvas)
    this._uniformData[5] = barHalfWidth
    this._uniformU32[6] = renderMode
    this._uniformData[7] = ohlcHalfSize
    this._uniformData[8] = frame.originX
    this._device.queue.writeBuffer(this._uniformBuffer, 0, this._uniformData)

    // P2-A: the bundle records the pipeline, the buffers and the indirect draw;
    // what is in the buffers may change without recording it again.
    if (this._renderBundle === null && this._instanceBuffer !== null) {
      const bundleEncoder = this._device.createRenderBundleEncoder({ colorFormats: [this._format] })
      bundleEncoder.setPipeline(this._pipeline)
      bundleEncoder.setBindGroup(0, this._uniformBindGroup)
      bundleEncoder.setVertexBuffer(0, this._instanceBuffer)
      bundleEncoder.drawIndirect(this._indirectBuffer, 0)
      this._renderBundle = bundleEncoder.finish()
    }

    const commandEncoder = this._device.createCommandEncoder()

    const renderPass = commandEncoder.beginRenderPass({
      colorAttachments: [{
        view: this._context.getCurrentTexture().createView(),
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        storeOp: 'store'
      }]
    })

    // Without bars the pass only clears the canvas.
    if (this._renderBundle !== null && frame.count > 0) {
      renderPass.executeBundles([this._renderBundle])
    }
    renderPass.end()

    this._device.queue.submit([commandEncoder.finish()])

  }

  /**
   * Draws the last frame again. A WebGPU canvas can only be read back in the
   * same task that drew it, so an export calls this right before copying it.
   */
  redraw(): void {
    if (this._lastDraw === null) return
    this._frame.invalidate()
    this.draw(...this._lastDraw)
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  destroy(): void {
    this._destroyed = true
    this._instanceBuffer?.destroy()
    this._uniformBuffer.destroy()
    this._indirectBuffer.destroy()
    this._canvas.remove()
  }
}
