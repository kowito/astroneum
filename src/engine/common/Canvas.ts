import type Nullable from './Nullable'
import { getPixelRatio } from './utils/canvas'
import { createDom } from './utils/dom'
import { isValid } from './utils/typeChecks'
import { requestAnimationFrame, DEFAULT_REQUEST_ID } from './utils/compatible'

type DrawListener = () => void

/** The methods of a 2D context that put something on the canvas. */
const DRAW_METHODS = ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage', 'putImageData'] as const

async function isSupportedDevicePixelContentBox (): Promise<boolean> {
  return await new Promise((resolve: (val: boolean) => void) => {
    const ro = new ResizeObserver((entries: ResizeObserverEntry[]) => {
      resolve(entries.every(entry => 'devicePixelContentBoxSize' in entry))
      ro.disconnect()
    })
    ro.observe(document.body, { box: 'device-pixel-content-box' })
  }).catch(() => false)
}

export default class Canvas {
  private readonly _element: HTMLCanvasElement
  private _resizeObserver: Nullable<ResizeObserver> = null
  private _mediaQueryList: Nullable<MediaQueryList> = null

  private readonly _ctx: CanvasRenderingContext2D

  private readonly _listener: DrawListener

  private readonly _getContent?: () => string
  /** What `getContent` returned for the picture on the canvas. */
  private _content: Nullable<string> = null
  /** Whether nothing has been drawn since the canvas was cleared. */
  private _blank = true

  private _supportedDevicePixelContentBox = false

  private _width = 0
  private _height = 0

  private _pixelWidth = 0
  private _pixelHeight = 0

  private _nextPixelWidth = 0
  private _nextPixelHeight = 0

  private _requestAnimationId = DEFAULT_REQUEST_ID
  private _resizePending = false
  private _destroyed = false

  private readonly _mediaQueryListener: () => void = () => {
    const pixelRatio = getPixelRatio(this._element)
    this._nextPixelWidth = Math.round(this._width * pixelRatio)
    this._nextPixelHeight = Math.round(this._height * pixelRatio)
    this._resetPixelRatio()
    this._watchPixelRatio() // the query only matches the ratio it was made for
  }

  /**
   * @param getContent describes everything that the listener draws. While the
   * description stays the same, so does the canvas: a live price redraws a pane many
   * times a second, and each canvas that is touched goes through the GPU again.
   */
  constructor (style: Partial<CSSStyleDeclaration>, listener: DrawListener, getContent?: () => string) {
    this._listener = listener
    this._getContent = getContent
    this._element = createDom('canvas', style)
    this._ctx = this._element.getContext('2d')!
    this._trackDrawing()
    // The browser can take the picture away, for example when the GPU process restarts.
    this._element.addEventListener('contextrestored', () => { this._resetPixelRatio() })
    isSupportedDevicePixelContentBox().then(result => {
      if (this._destroyed) return
      this._supportedDevicePixelContentBox = result
      if (result) {
        this._resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
          const entry = entries.find((entry: ResizeObserverEntry) => entry.target === this._element)
          const size = entry?.devicePixelContentBoxSize[0]
          if (isValid(size)) {
            this._nextPixelWidth = size.inlineSize
            this._nextPixelHeight = size.blockSize
            if (this._pixelWidth !== this._nextPixelWidth || this._pixelHeight !== this._nextPixelHeight) {
              this._resetPixelRatio()
            }
          }
        })
        this._resizeObserver.observe(this._element, { box: 'device-pixel-content-box' })
      } else {
        this._watchPixelRatio()
      }
    }).catch((_: unknown) => false)
  }

  private _trackDrawing (): void {
    const ctx = this._ctx as unknown as Record<string, (...args: unknown[]) => unknown>
    DRAW_METHODS.forEach(name => {
      const draw = ctx[name]
      ctx[name] = (...args) => {
        this._blank = false
        return draw.apply(ctx, args)
      }
    })
  }

  private _watchPixelRatio (): void {
    if (isValid(this._mediaQueryList)) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- ignore
      this._mediaQueryList.removeListener(this._mediaQueryListener)
    }
    this._mediaQueryList = window.matchMedia(`(resolution: ${getPixelRatio(this._element)}dppx)`)
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- ignore
    this._mediaQueryList.addListener(this._mediaQueryListener)
  }

  private _resetPixelRatio (): void {
    this._resizePending = true
    this._executeListener()
  }

  private _resize (): void {
    this._pixelWidth = this._nextPixelWidth
    this._pixelHeight = this._nextPixelHeight
    // Assigning a size allocates a new canvas, even when it is the old size.
    if (this._element.width !== this._pixelWidth) this._element.width = this._pixelWidth
    if (this._element.height !== this._pixelHeight) this._element.height = this._pixelHeight
    if (this._width > 0 && this._height > 0) {
      this._ctx.setTransform(this._pixelWidth / this._width, 0, 0, this._pixelHeight / this._height, 0, 0)
    }
  }

  private _executeListener (): void {
    if (this._destroyed || this._requestAnimationId !== DEFAULT_REQUEST_ID) return
    this._requestAnimationId = requestAnimationFrame(() => {
      // First, so that a listener that throws costs one frame and not all later ones
      this._requestAnimationId = DEFAULT_REQUEST_ID
      // A flag rather than an argument: a resize may come in while a redraw is already scheduled
      if (this._resizePending) {
        this._resizePending = false
        this._content = null
        this._resize()
      }
      const content = this._getContent?.() ?? null
      if (content !== null && content === this._content) return
      if (!this._blank) {
        this._ctx.clearRect(0, 0, this._width, this._height)
        this._blank = true
      }
      this._listener()
      this._content = content
    })
  }

  update (width: number, height: number): void {
    const w = Math.max(width, 0)
    const h = Math.max(height, 0)
    if (this._width !== w || this._height !== h) {
      // The size asked for. What the page makes of it can be rounded, and would
      // then count as a change every time.
      this._width = w
      this._height = h
      this._element.style.width = `${w}px`
      this._element.style.height = `${h}px`
      if (!this._supportedDevicePixelContentBox) {
        const pixelRatio = getPixelRatio(this._element)
        this._nextPixelWidth = Math.round(w * pixelRatio)
        this._nextPixelHeight = Math.round(h * pixelRatio)
      }
      // The ResizeObserver stays silent when the new CSS size rounds to the same device pixels
      this._resetPixelRatio()
    } else {
      this._executeListener()
    }
  }

  getElement (): HTMLCanvasElement {
    return this._element
  }

  getContext (): CanvasRenderingContext2D {
    return this._ctx
  }

  destroy (): void {
    this._destroyed = true
    if (this._requestAnimationId !== DEFAULT_REQUEST_ID) {
      cancelAnimationFrame(this._requestAnimationId)
    }
    if (isValid(this._resizeObserver)) {
      this._resizeObserver.unobserve(this._element)
    }
    if (isValid(this._mediaQueryList)) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- ignore
      this._mediaQueryList.removeListener(this._mediaQueryListener)
    }
  }
}
