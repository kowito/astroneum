// ---------------------------------------------------------------------------
// Chrome keeps 16 WebGL contexts per page alive. One more, and the oldest is
// taken away from whoever has it: another chart, or the host page. So the
// charts count theirs and stop before that; a pane that gets none draws with
// Canvas2D.
// ---------------------------------------------------------------------------

const MAX_CONTEXTS = 12

const _live = new Set<WebGL2RenderingContext>()

/** Whether a renderer can get a context now. */
export function hasFreeWebGLContext (): boolean {
  return _live.size < MAX_CONTEXTS
}

/** Null without WebGL2, and when the charts of the page have enough contexts already. */
export function createWebGLContext (canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  if (!hasFreeWebGLContext()) return null
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true, // read back by getConvertPictureUrl
    powerPreference: 'high-performance',
    alpha: true
  })
  if (gl !== null) {
    _live.add(gl)
    canvas.addEventListener('webglcontextlost', () => { _live.delete(gl) })
  }
  return gl
}

export function releaseWebGLContext (gl: WebGL2RenderingContext): void {
  _live.delete(gl)
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

let _supported: boolean | null = null

export function isWebGLSupported (): boolean {
  if (_supported === null) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2')
      _supported = gl !== null
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    } catch {
      _supported = false
    }
  }
  return _supported
}
