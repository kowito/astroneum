import type { IndicatorLayerBackend } from './indicatorLayer'
import { type InstanceStaging, RECT_BYTES, RECT_COLOR_OFFSET, SEGMENT_BYTES, SEGMENT_COLOR_OFFSET } from './instancePacking'
import { ALPHA_BLEND, getSharedGPUDevice, oncePerDevice } from './webgpuDevice'

// ---------------------------------------------------------------------------
// Indicator bars and lines with WebGPU: one instanced draw call for each, six
// vertices per instance, both in one render pass. The shaders are the WGSL
// twins of the ones in IndicatorWebGLLayer.ts; change them together.
// ---------------------------------------------------------------------------

const WGSL_SRC = /* wgsl */`
struct Uniforms {
  resolution : vec2<f32>,   // physical pixels
  pixelRatio : f32,
}

@group(0) @binding(0) var<uniform> u : Uniforms;

fn toClip(p: vec2<f32>) -> vec4<f32> {
  return vec4(p.x / u.resolution.x * 2.0 - 1.0, 1.0 - p.y / u.resolution.y * 2.0, 0.0, 1.0);
}

struct RectOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0)       color : vec4<f32>,
}

// rect: x, y, width, height in CSS pixels
@vertex
fn rect_vertex(@builtin(vertex_index) i: u32, @location(0) rect: vec4<f32>, @location(2) color: vec4<f32>) -> RectOut {
  // (0,0) (1,0) (0,1) (0,1) (1,0) (1,1)
  let corner = vec2(
    select(0.0, 1.0, i == 1u || i >= 4u),
    select(0.0, 1.0, i == 2u || i == 3u || i == 5u)
  );
  return RectOut(toClip((rect.xy + corner * rect.zw) * u.pixelRatio), color);
}

@fragment
fn rect_fragment(in: RectOut) -> @location(0) vec4<f32> {
  return in.color;
}

struct LineOut {
  @builtin(position) pos       : vec4<f32>,
  @location(0)       color     : vec4<f32>,
  @location(1)       dist      : f32,   // from the centre line, physical pixels
  @location(2)       halfWidth : f32,   // physical pixels
}

// points: x0, y0, x1, y1 in CSS pixels
@vertex
fn line_vertex(
  @builtin(vertex_index) i: u32,
  @location(0) points: vec4<f32>,
  @location(1) cssHalfWidth: f32,
  @location(2) color: vec4<f32>
) -> LineOut {
  let t = select(0.0, 1.0, i == 1u || i == 2u || i == 4u);    // which end
  let n = select(-1.0, 1.0, i == 2u || i == 4u || i == 5u);   // which side

  let p0  = points.xy * u.pixelRatio;
  let p1  = points.zw * u.pixelRatio;
  let dir = p1 - p0;
  let len = length(dir);
  let unitDir = select(vec2(1.0, 0.0), dir / max(len, 0.001), len > 0.001);
  let normal  = vec2(-unitDir.y, unitDir.x);

  // One more pixel on each side, for the edge that the fragment shader fades out.
  let halfWidth = cssHalfWidth * u.pixelRatio;
  let extent = halfWidth + 1.0;
  let pos = mix(p0, p1, t) + normal * (n * extent);
  return LineOut(toClip(pos), color, n * extent, halfWidth);
}

@fragment
fn line_fragment(in: LineOut) -> @location(0) vec4<f32> {
  // Alpha is the share of this pixel that the line covers, so that a 1px line
  // keeps its full colour at the centre, as it does on Canvas2D.
  let coverage = clamp(in.halfWidth + 0.5 - abs(in.dist), 0.0, 1.0);
  return vec4(in.color.rgb, in.color.a * coverage);
}
`

interface Pipelines {
  rects: GPURenderPipeline
  lines: GPURenderPipeline
  uniforms: GPUBindGroupLayout
}

async function createPipelines (device: GPUDevice, format: GPUTextureFormat): Promise<Pipelines> {
  const module = device.createShaderModule({ code: WGSL_SRC })
  const uniforms = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }]
  })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [uniforms] })
  // The async variant rejects when the shader or the pipeline is not accepted;
  // the synchronous one returns an unusable pipeline that draws nothing.
  const create = async (figure: 'rect' | 'line', arrayStride: number, attributes: GPUVertexAttribute[]): Promise<GPURenderPipeline> =>
    await device.createRenderPipelineAsync({
      layout,
      vertex: {
        module,
        entryPoint: `${figure}_vertex`,
        buffers: [{ arrayStride, stepMode: 'instance', attributes }]
      },
      fragment: { module, entryPoint: `${figure}_fragment`, targets: [{ format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list' }
    })
  const [rects, lines] = await Promise.all([
    create('rect', RECT_BYTES, [
      { shaderLocation: 0, offset: 0, format: 'float32x4' },
      { shaderLocation: 2, offset: RECT_COLOR_OFFSET, format: 'unorm8x4' }
    ]),
    create('line', SEGMENT_BYTES, [
      { shaderLocation: 0, offset: 0, format: 'float32x4' },
      { shaderLocation: 1, offset: 16, format: 'float32' },
      { shaderLocation: 2, offset: SEGMENT_COLOR_OFFSET, format: 'unorm8x4' }
    ])
  ])
  return { rects, lines, uniforms }
}

/** One kind of figure: its instance buffer on the GPU, and what it holds. */
class InstanceBuffer {
  private _buffer: GPUBuffer | null = null
  private _capacity = 0
  private _count = 0
  private _hash = -1

  constructor (private readonly _device: GPUDevice) {}

  upload (staging: InstanceStaging): void {
    const { count, hash } = staging
    if (count === 0 || (count === this._count && hash === this._hash)) return
    this._count = count
    this._hash = hash
    if (this._buffer === null || count > this._capacity) {
      this._buffer?.destroy()
      this._capacity = staging.capacity
      this._buffer = this._device.createBuffer({
        size: this._capacity * staging.bytesPerInstance,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
      })
    }
    this._device.queue.writeBuffer(this._buffer, 0, staging.buffer, 0, count * staging.bytesPerInstance)
  }

  draw (pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, count: number): void {
    if (this._buffer === null || count === 0) return
    pass.setPipeline(pipeline)
    pass.setVertexBuffer(0, this._buffer)
    pass.draw(6, count)
  }

  destroy (): void {
    this._buffer?.destroy()
    this._buffer = null
  }
}

export class IndicatorWebGPULayer implements IndicatorLayerBackend {
  private readonly _rects: InstanceBuffer
  private readonly _lines: InstanceBuffer
  private readonly _uniforms: GPUBuffer
  private readonly _bindGroup: GPUBindGroup
  private readonly _uniformData = new Float32Array(4)
  private _destroyed = false

  private constructor (
    private readonly _canvas: HTMLCanvasElement,
    private readonly _context: GPUCanvasContext,
    private readonly _device: GPUDevice,
    private readonly _pipelines: Pipelines
  ) {
    this._rects = new InstanceBuffer(this._device)
    this._lines = new InstanceBuffer(this._device)
    this._uniforms = this._device.createBuffer({
      size: this._uniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })
    this._bindGroup = this._device.createBindGroup({
      layout: this._pipelines.uniforms,
      entries: [{ binding: 0, resource: { buffer: this._uniforms } }]
    })
  }

  /** @param onLost called when the browser takes the device away */
  static async create (canvas: HTMLCanvasElement, onLost: () => void): Promise<IndicatorWebGPULayer> {
    const device = await getSharedGPUDevice()
    const format = navigator.gpu.getPreferredCanvasFormat()
    const pipelines = await oncePerDevice(device, 'indicators', async () => await createPipelines(device, format))
    const context = canvas.getContext('webgpu')
    if (context === null) throw new Error('[IndicatorWebGPULayer] No WebGPU canvas context')
    context.configure({ device, format, alphaMode: 'premultiplied' })
    const layer = new IndicatorWebGPULayer(canvas, context, device, pipelines)
    void device.lost.then(() => {
      if (!layer._destroyed) onLost()
    })
    return layer
  }

  draw (rects: InstanceStaging, lines: InstanceStaging, pixelRatio: number): void {
    const device = this._device
    this._rects.upload(rects)
    this._lines.upload(lines)
    const uniforms = this._uniformData
    if (uniforms[0] !== this._canvas.width || uniforms[1] !== this._canvas.height || uniforms[2] !== pixelRatio) {
      uniforms.set([this._canvas.width, this._canvas.height, pixelRatio])
      device.queue.writeBuffer(this._uniforms, 0, uniforms)
    }
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this._context.getCurrentTexture().createView(),
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        storeOp: 'store'
      }]
    })
    pass.setBindGroup(0, this._bindGroup)
    this._rects.draw(pass, this._pipelines.rects, rects.count)
    this._lines.draw(pass, this._pipelines.lines, lines.count)
    pass.end()
    device.queue.submit([encoder.finish()])
  }

  destroy (): void {
    this._destroyed = true
    this._rects.destroy()
    this._lines.destroy()
    this._uniforms.destroy()
  }
}
