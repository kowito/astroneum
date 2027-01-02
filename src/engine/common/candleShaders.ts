// ---------------------------------------------------------------------------
// Shared constants, shader sources and colour helpers for the candle GL renderer.
//
// Imported by:
//   • CandleWebGLRenderer  — main-thread WebGL2 path
//   • CandleWorkerRenderer — OffscreenCanvas + Web Worker path
//
// Keeping both renderers byte-identical ensures a seamless capability switch
// without visual differences. CandleWebGPURenderer has the same shader in WGSL:
// change both together. The geometry follows the Canvas2D path in CandleBarView.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Memory layout — packed per-instance VBO  (32 bytes / bar)
//
//  Byte  0– 3  Float32    centerX     (screen X in CSS pixels)
//  Byte  4– 7  Float32    open
//  Byte  8–11  Float32    high
//  Byte 12–15  Float32    low
//  Byte 16–19  Float32    close
//  Byte 20–23  UByte×4    wickColor   (R G B A, normalised → 0..1 in shader)
//  Byte 24–27  UByte×4    bodyColor
//  Byte 28–31  UByte×4    borderColor
// ---------------------------------------------------------------------------
export const BYTES_PER_BAR = 32
export const COLOR_BYTE_OFF = 20    // byte offset of first colour field per bar
export const VERTS_PER_BAR = 18    // (wick 0–5) + (body-outer 6–11) + (body-inner 12–17)

// ---------------------------------------------------------------------------
// Vertex shader
//
// 18 vertices per instance, three quads that are drawn on top of each other:
//   0 – 5  → wick    (1 CSS px wide, full high–low range)
//   6 – 11 → border  (the whole body; the fragment shader cuts out the inside)
//  12 – 17 → body    (inset by the 1 CSS px border)
// In OHLC mode they are the bar, the open stub and the close stub.
// ---------------------------------------------------------------------------
export const VERT_SRC = /* glsl */`#version 300 es
precision highp float;

// Per-instance attributes (divisor = 1)
in float a_centerX;
in float a_open;
in float a_high;
in float a_low;
in float a_close;
in vec4  a_wickColor;
in vec4  a_bodyColor;
in vec4  a_borderColor;

uniform float u_priceFrom;    // realFrom of the visible Y range
uniform float u_priceRange;   // realRange of the visible Y range
uniform vec2  u_resolution;   // canvas physical pixel dimensions
uniform float u_pixelRatio;   // CSS px → physical px
uniform float u_barHalfWidth; // halfGapBar: body width left and right of the wick, in CSS pixels
// Render mode: 0 = candle (solid/stroke), 1 = ohlc
uniform int   u_renderMode;
// Half of ohlcSize in CSS pixels — only used when u_renderMode == 1
uniform float u_ohlcHalfSize;
// Pan-offset optimisation: CSS pixel delta added to every bar's a_centerX so
// pure-pan frames skip bufferSubData and update only this uniform (O(1)).
uniform float u_panOffset;

flat out vec4 v_color;
// Left, top, right and bottom of the area that this quad leaves free.
flat out vec4 v_hole;

// Unit-quad positions shared by all three sub-quads
vec2 unitQuad(int id) {
  if (id == 0) return vec2(0.0, 0.0);
  if (id == 1) return vec2(1.0, 0.0);
  if (id == 2) return vec2(0.0, 1.0);
  if (id == 3) return vec2(0.0, 1.0);
  if (id == 4) return vec2(1.0, 0.0);
              return vec2(1.0, 1.0);
}

// GPU price → physical screen-Y pixel
float priceToPhysY(float price) {
  float rate = (price - u_priceFrom) / u_priceRange;
  return (1.0 - rate) * u_resolution.y;
}

void main() {
  int quad  = gl_VertexID / 6;
  vec2 unit = unitQuad(gl_VertexID % 6);

  float highY  = priceToPhysY(a_high);
  float lowY   = priceToPhysY(a_low);
  float openY  = priceToPhysY(a_open);
  float closeY = priceToPhysY(a_close);
  float top    = min(highY, lowY);    // a reversed axis has the low on top
  float bottom = max(highY, lowY);

  float pr = u_pixelRatio;
  float x  = (a_centerX + u_panOffset) * pr;  // left edge of the wick
  float hw = u_barHalfWidth * pr;

  vec4 rect;                 // left, top, right, bottom
  vec4 hole  = vec4(0.0);
  vec4 color = a_bodyColor;

  if (u_renderMode == 1) {
    // ── OHLC mode ──────────────────────────────────────────────────────────
    float size = u_ohlcHalfSize * 2.0 * pr;
    float half_ = floor(u_ohlcHalfSize) * pr;
    if (quad == 0) {
      rect = vec4(x - half_, top, x - half_ + size, bottom);
    } else if (quad == 1) {
      float y = min(openY, bottom - size);
      rect = vec4(x - hw, y, max(x - half_, x - hw), y + size);
    } else {
      float y = min(closeY, bottom - size);
      rect = vec4(x + half_, y, max(x + hw, x + half_), y + size);
    }
  } else {
    // ── Candle mode (solid / stroke) ───────────────────────────────────────
    vec4 body = vec4(x - hw, min(openY, closeY), x + hw + pr, max(openY, closeY));
    body.w = max(body.w, body.y + pr);
    vec4 inner = vec4(body.xy + pr, body.zw - pr);
    bool hasInner = inner.z > inner.x && inner.w > inner.y;
    bool hollow   = a_bodyColor.a == 0.0;

    if (quad == 0) {
      rect  = vec4(x, top, x + pr, bottom);
      color = a_wickColor;
      if (hollow) hole = body;
    } else if (quad == 1) {
      rect = body;
      // A body too small for a border is filled with one colour.
      if (hasInner || hollow) color = a_borderColor;
      if (hasInner) hole = inner;
    } else {
      rect = hasInner ? inner : vec4(0.0);
    }
  }

  v_color = color;
  v_hole  = hole;
  float screenX = mix(rect.x, rect.z, unit.x);
  float screenY = mix(rect.y, rect.w, unit.y);

  // Physical pixel → NDC (executes for both OHLC and Candle modes)
  gl_Position = vec4(
    screenX / u_resolution.x * 2.0 - 1.0,
    1.0 - screenY / u_resolution.y * 2.0,
    0.0, 1.0
  );
}
`

export const FRAG_SRC = /* glsl */`#version 300 es
precision highp float;
uniform vec2 u_resolution;
flat in vec4 v_color;
flat in vec4 v_hole;
out vec4 fragColor;
void main() {
  // gl_FragCoord counts from the bottom, the vertex shader from the top.
  vec2 pos = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
  if (all(greaterThanEqual(pos, v_hole.xy)) && all(lessThan(pos, v_hole.zw))) discard;
  fragColor = v_color;
}
`

/**
 * Blending for a canvas with premultiplied alpha and shaders that output plain
 * alpha. With the same factors for both, the alpha channel would be squared and
 * translucent colours come out too pale on the page.
 */
export function setupBlending(gl: WebGL2RenderingContext): void {
  gl.enable(gl.BLEND)
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
}

// ---------------------------------------------------------------------------
// Colour helpers — shared between main-thread and worker data-preparation paths
// ---------------------------------------------------------------------------

type Rgba = [number, number, number, number]

function hexToRgba(hex: string): Rgba | null {
  const match = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(hex)
  if (match === null) return null
  let digits = match[1]
  if (digits.length < 6) {
    digits = Array.from(digits, digit => digit + digit).join('')
  }
  const channel = (index: number): number => parseInt(digits.slice(index * 2, index * 2 + 2), 16) / 255
  return [channel(0), channel(1), channel(2), digits.length === 8 ? channel(3) : 1]
}

const RGB_REGEXP = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+([\d.]+%?))?\s*\)$/i

function rgbToRgba(color: string): Rgba | null {
  const match = RGB_REGEXP.exec(color)
  if (match === null) return null
  const number = (text: string | undefined, max: number): number => {
    if (text === undefined) return 1
    const value = text.endsWith('%') ? parseFloat(text) / 100 : parseFloat(text) / max
    return Math.min(Math.max(value, 0), 1)
  }
  return [number(match[1], 255), number(match[2], 255), number(match[3], 255), number(match[4], 1)]
}

let _probeCtx: CanvasRenderingContext2D | null | undefined

/** Lets the browser resolve names, hsl(), oklch() and so on by painting a pixel. */
function paintToRgba(color: string): Rgba | null {
  if (_probeCtx === undefined) {
    _probeCtx = null
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = 1
      canvas.height = 1
      _probeCtx = canvas.getContext('2d', { willReadFrequently: true })
    }
  }
  if (_probeCtx === null) return null
  _probeCtx.clearRect(0, 0, 1, 1)
  // An unknown colour is ignored by the context, so nothing is painted for it.
  _probeCtx.fillStyle = 'rgba(0,0,0,0)'
  _probeCtx.fillStyle = color
  _probeCtx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = _probeCtx.getImageData(0, 0, 1, 1).data
  return [r / 255, g / 255, b / 255, a / 255]
}

/** Parse any CSS colour string to [r,g,b,a] in [0..1] */
export function parseColor(color: string): Rgba {
  const text = color.trim()
  if (text === '' || text.toLowerCase() === 'transparent') return [0, 0, 0, 0]
  return hexToRgba(text) ?? rgbToRgba(text) ?? paintToRgba(text) ?? [0, 0, 0, 1]
}

/** The opposite of parseColor(): `rgba(1, 2, 3, 0.5)`. */
export function colorToCss([r, g, b, a]: Rgba): string {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${Math.round(a * 1000) / 1000})`
}

/** Cached colour parse — avoids repeated regex when the same colour is used across bars. */
export function getOrCreateColor(
  color: string,
  cache: Map<string, readonly [number, number, number, number]>
): readonly [number, number, number, number] {
  let c = cache.get(color)
  if (c === undefined) {
    c = parseColor(color)
    cache.set(color, c)
  }
  return c
}

/** Pack normalised RGBA into Uint8Array at given byte offset. Inlined at call sites. */
export function packColor(
  rgba: readonly [number, number, number, number],
  u8: Uint8Array,
  byteOffset: number
): void {
  u8[byteOffset] = (rgba[0] * 255 + 0.5) | 0
  u8[byteOffset + 1] = (rgba[1] * 255 + 0.5) | 0
  u8[byteOffset + 2] = (rgba[2] * 255 + 0.5) | 0
  u8[byteOffset + 3] = (rgba[3] * 255 + 0.5) | 0
}
