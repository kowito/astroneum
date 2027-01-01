import { setupBlending } from './candleShaders'
import type { IndicatorLayerBackend } from './indicatorLayer'
import { type InstanceStaging, RECT_BYTES, RECT_COLOR_OFFSET, SEGMENT_BYTES, SEGMENT_COLOR_OFFSET } from './instancePacking'
import { createWebGLContext, releaseWebGLContext } from './webglContexts'

// ---------------------------------------------------------------------------
// Indicator bars and lines with WebGL2: one instanced draw call for each, six
// vertices per instance. The shaders are the GLSL twins of the ones in
// IndicatorWebGPULayer.ts; change them together.
// ---------------------------------------------------------------------------

const RECT_VERT_SRC = /* glsl */`#version 300 es
precision highp float;

layout(location = 0) in vec4 a_rect;   // x, y, width, height in CSS pixels
layout(location = 2) in vec4 a_color;

uniform vec2  u_resolution;            // physical pixels
uniform float u_pixelRatio;

out vec4 v_color;

void main() {
  // (0,0) (1,0) (0,1) (0,1) (1,0) (1,1)
  int i = gl_VertexID;
  vec2 corner = vec2(i == 1 || i >= 4 ? 1.0 : 0.0, i == 2 || i == 3 || i == 5 ? 1.0 : 0.0);
  vec2 pos = (a_rect.xy + corner * a_rect.zw) * u_pixelRatio;
  gl_Position = vec4(pos.x / u_resolution.x * 2.0 - 1.0, 1.0 - pos.y / u_resolution.y * 2.0, 0.0, 1.0);
  v_color = a_color;
}
`

const RECT_FRAG_SRC = /* glsl */`#version 300 es
precision mediump float;
in  vec4 v_color;
out vec4 fragColor;
void main() { fragColor = v_color; }
`

const LINE_VERT_SRC = /* glsl */`#version 300 es
precision highp float;

layout(location = 0) in vec4  a_points;     // x0, y0, x1, y1 in CSS pixels
layout(location = 1) in float a_halfWidth;  // CSS pixels
layout(location = 2) in vec4  a_color;

uniform vec2  u_resolution;
uniform float u_pixelRatio;

out vec4  v_color;
out float v_dist;        // distance from the centre line, physical pixels
out float v_halfWidth;   // physical pixels

void main() {
  int i = gl_VertexID;
  float t = (i == 1 || i == 2 || i == 4) ? 1.0 : 0.0;   // which end
  float n = (i == 2 || i == 4 || i == 5) ? 1.0 : -1.0;  // which side

  vec2 p0  = a_points.xy * u_pixelRatio;
  vec2 p1  = a_points.zw * u_pixelRatio;
  vec2 dir = p1 - p0;
  float len = length(dir);
  vec2 unitDir = len > 0.001 ? dir / len : vec2(1.0, 0.0);
  vec2 normal  = vec2(-unitDir.y, unitDir.x);

  // One more pixel on each side, for the edge that the fragment shader fades out.
  float halfWidth = a_halfWidth * u_pixelRatio;
  float extent = halfWidth + 1.0;
  vec2 pos = mix(p0, p1, t) + normal * (n * extent);

  gl_Position = vec4(pos.x / u_resolution.x * 2.0 - 1.0, 1.0 - pos.y / u_resolution.y * 2.0, 0.0, 1.0);
  v_color     = a_color;
  v_dist      = n * extent;
  v_halfWidth = halfWidth;
}
`

const LINE_FRAG_SRC = /* glsl */`#version 300 es
precision mediump float;
in  vec4  v_color;
in  float v_dist;
in  float v_halfWidth;
out vec4  fragColor;
void main() {
  // Alpha is the share of this pixel that the line covers, so that a 1px line
  // keeps its full colour at the centre, as it does on Canvas2D.
  float coverage = clamp(v_halfWidth + 0.5 - abs(v_dist), 0.0, 1.0);
  fragColor = vec4(v_color.rgb, v_color.a * coverage);
}
`

/** Offset of the line width in a segment; rects have nothing there. */
const SEGMENT_WIDTH_OFFSET = 16

function createProgram (gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const program = gl.createProgram()
  for (const [type, src] of [[gl.VERTEX_SHADER, vertSrc], [gl.FRAGMENT_SHADER, fragSrc]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader) // goes with the program
  }
  gl.linkProgram(program)
  if (!(gl.getProgramParameter(program, gl.LINK_STATUS) as boolean)) {
    throw new Error(`[IndicatorWebGLLayer] ${gl.getProgramInfoLog(program) ?? 'link error'}`)
  }
  return program
}

/** One kind of figure: its program, and its instance buffer on the GPU. */
class InstancedFigures {
  private readonly _program: WebGLProgram
  private readonly _resolution: WebGLUniformLocation | null
  private readonly _pixelRatio: WebGLUniformLocation | null
  private readonly _vao: WebGLVertexArrayObject
  private readonly _buffer: WebGLBuffer
  private _capacity = 0
  private _count = 0
  private _hash = -1

  constructor (private readonly _gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string, stride: number, colorOffset: number) {
    const gl = this._gl
    this._program = createProgram(gl, vertSrc, fragSrc)
    this._resolution = gl.getUniformLocation(this._program, 'u_resolution')
    this._pixelRatio = gl.getUniformLocation(this._program, 'u_pixelRatio')
    this._vao = gl.createVertexArray()
    this._buffer = gl.createBuffer()
    gl.bindVertexArray(this._vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffer)
    const attribute = (location: number, size: number, type: number, normalized: boolean, offset: number): void => {
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(location, size, type, normalized, stride, offset)
      gl.vertexAttribDivisor(location, 1)
    }
    attribute(0, 4, gl.FLOAT, false, 0)
    if (colorOffset > SEGMENT_WIDTH_OFFSET) attribute(1, 1, gl.FLOAT, false, SEGMENT_WIDTH_OFFSET)
    attribute(2, 4, gl.UNSIGNED_BYTE, true, colorOffset)
    gl.bindVertexArray(null)
  }

  draw (staging: InstanceStaging, pixelRatio: number): void {
    const gl = this._gl
    const { count, hash } = staging
    if (count === 0) return
    if (count !== this._count || hash !== this._hash) {
      this._count = count
      this._hash = hash
      gl.bindBuffer(gl.ARRAY_BUFFER, this._buffer)
      if (count > this._capacity) {
        this._capacity = staging.capacity
        gl.bufferData(gl.ARRAY_BUFFER, this._capacity * staging.bytesPerInstance, gl.DYNAMIC_DRAW)
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, staging.bytes())
    }
    gl.useProgram(this._program)
    gl.uniform2f(this._resolution, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform1f(this._pixelRatio, pixelRatio)
    gl.bindVertexArray(this._vao)
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count)
    gl.bindVertexArray(null)
  }
}

export class IndicatorWebGLLayer implements IndicatorLayerBackend {
  private readonly _gl: WebGL2RenderingContext
  private readonly _rects: InstancedFigures
  private readonly _lines: InstancedFigures

  /** @param onLost called when the browser takes the context away for good */
  constructor (private readonly _canvas: HTMLCanvasElement, private readonly _onLost: () => void) {
    const gl = createWebGLContext(this._canvas)
    if (gl === null) throw new Error('[IndicatorWebGLLayer] WebGL2 unavailable')
    this._gl = gl
    try {
      setupBlending(gl)
      this._rects = new InstancedFigures(gl, RECT_VERT_SRC, RECT_FRAG_SRC, RECT_BYTES, RECT_COLOR_OFFSET)
      this._lines = new InstancedFigures(gl, LINE_VERT_SRC, LINE_FRAG_SRC, SEGMENT_BYTES, SEGMENT_COLOR_OFFSET)
    } catch (error) {
      releaseWebGLContext(gl)
      throw error
    }
    this._canvas.addEventListener('webglcontextlost', this._onLost)
  }

  draw (rects: InstanceStaging, lines: InstanceStaging, pixelRatio: number): void {
    const gl = this._gl
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    this._rects.draw(rects, pixelRatio)
    this._lines.draw(lines, pixelRatio)
  }

  destroy (): void {
    // Releasing the context fires the event too, and this is no failure.
    this._canvas.removeEventListener('webglcontextlost', this._onLost)
    releaseWebGLContext(this._gl)
  }
}
