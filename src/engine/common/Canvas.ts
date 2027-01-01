// @ts-nocheck

import { getPixelRatio } from './utils/canvas'
import { createDom } from './utils/dom'
import { isValid } from './utils/typeChecks'
import { requestAnimationFrame, DEFAULT_REQUEST_ID } from './utils/compatible'

type DrawListener = () => void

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
  private _resizeObserver: ResizeObserver
  private _mediaQueryList: MediaQueryList

  private readonly _ctx: CanvasRenderingContext2D

  private readonly _listener: DrawListener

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
    this._nextPixelWidth = Math.round(this._element.clientWidth * pixelRatio)
    this._nextPixelHeight = Math.round(this._element.clientHeight * pixelRatio)
    this._resetPixelRatio()
    this._watchPixelRatio() // the query only matches the ratio it was made for
  }

  constructor (style: Partial<CSSStyleDeclaration>, listener: DrawListener) {
    this._listener = listener
    this._element = createDom('canvas', style)
    this._ctx = this._element.getContext('2d')!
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
    const width = this._element.clientWidth
    const height = this._element.clientHeight
    this._width = width
    this._height = height
    this._pixelWidth = this._nextPixelWidth
    this._pixelHeight = this._nextPixelHeight
    this._element.width = this._nextPixelWidth
    this._element.height = this._nextPixelHeight
    const horizontalPixelRatio = this._nextPixelWidth / width
    const verticalPixelRatio = this._nextPixelHeight / height
    this._ctx.scale(horizontalPixelRatio, verticalPixelRatio)
  }

  private _executeListener (): void {
    if (this._destroyed || this._requestAnimationId !== DEFAULT_REQUEST_ID) return
    this._requestAnimationId = requestAnimationFrame(() => {
      // First, so that a listener that throws costs one frame and not all later ones
      this._requestAnimationId = DEFAULT_REQUEST_ID
      this._ctx.clearRect(0, 0, this._width, this._height)
      // A flag rather than an argument: a resize may come in while a redraw is already scheduled
      if (this._resizePending) {
        this._resizePending = false
        this._resize()
      }
      this._listener()
    })
  }

  update (w: number, h: number): void {
    if (this._width !== w || this._height !== h) {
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
