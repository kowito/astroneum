import type Bounding from '../common/Bounding'
import { UpdateLevel } from '../common/Updater'
import Canvas from '../common/Canvas'
import { getWebGPURenderer } from '../common/CandleWebGPURenderer'
import { drawVolumeBackdrop, getIndicatorLayer } from '../common/indicatorLayer'

import type DrawPane from '../pane/DrawPane'

import Widget from './Widget'

import { createDom } from '../common/utils/dom'
import { getPixelRatio } from '../common/utils/canvas'

export default abstract class DrawWidget<P extends DrawPane = DrawPane> extends Widget<P> {
  private readonly _mainCanvas: Canvas
  private readonly _overlayCanvas: Canvas

  // The size the container has. Reading it from the page would force a layout.
  private _containerWidth = -1
  private _containerHeight = -1

  constructor (rootContainer: HTMLElement, pane: P) {
    super(rootContainer, pane)
    const container = this.getContainer()

    this._mainCanvas = new Canvas({
      position: 'absolute',
      top: '0',
      left: '0',
      zIndex: '2',
      boxSizing: 'border-box'
    }, () => {
      this.updateMain(this._mainCanvas.getContext())
    }, this.getMainContent?.bind(this), pane.getChart())
    this._overlayCanvas = new Canvas({
      position: 'absolute',
      top: '0',
      left: '0',
      zIndex: '2',
      boxSizing: 'border-box'
    }, () => {
      this.updateOverlay(this._overlayCanvas.getContext())
    }, undefined, pane.getChart())
    container.appendChild(this._mainCanvas.getElement())
    container.appendChild(this._overlayCanvas.getElement())
  }

  override createContainer (): HTMLElement {
    return createDom('div', {
      margin: '0',
      padding: '0',
      position: 'absolute',
      top: '0',
      overflow: 'hidden',
      boxSizing: 'border-box',
      zIndex: '1',
      backgroundColor: 'inherit'
    })
  }

  /** Whether the container still has another size than the given one. */
  protected isResized ({ width, height }: Bounding): boolean {
    return width !== this._containerWidth || height !== this._containerHeight
  }

  override updateImp (container: HTMLElement, bounding: Bounding, level: UpdateLevel): void {
    const { width, height, left } = bounding
    container.style.left = `${left}px`

    let l = level
    if (this.isResized(bounding)) {
      this._containerWidth = width
      this._containerHeight = height
      container.style.width = `${width}px`
      container.style.height = `${height}px`
      l = UpdateLevel.Drawer
    }
    switch (l) {
      case UpdateLevel.Main: {
        this._mainCanvas.update(width, height)
        break
      }
      case UpdateLevel.Overlay: {
        this._overlayCanvas.update(width, height)
        break
      }
      case UpdateLevel.Drawer:
      case UpdateLevel.All: {
        this._mainCanvas.update(width, height)
        this._overlayCanvas.update(width, height)
        break
      }
      default: {
        break
      }
    }
  }

  destroy (): void {
    this._mainCanvas.destroy()
    this._overlayCanvas.destroy()
  }

  getImage (includeOverlay: boolean): HTMLCanvasElement {
    const { width, height } = this.getBounding()
    const canvas = createDom('canvas', {
      width: `${width}px`,
      height: `${height}px`,
      boxSizing: 'border-box'
    })
    const ctx = canvas.getContext('2d')!
    const pixelRatio = getPixelRatio(canvas)
    canvas.width = width * pixelRatio
    canvas.height = height * pixelRatio
    ctx.scale(pixelRatio, pixelRatio)

    // Candles and indicators are mostly drawn on GPU canvases that lie below the
    // 2D ones in this container, so every layer has to go into the picture.
    getWebGPURenderer(this)?.redraw()
    const overlayElement = this._overlayCanvas.getElement()
    const indicatorLayer = getIndicatorLayer(this)
    indicatorLayer?.redraw()
    Array.from(this.getContainer().querySelectorAll('canvas'))
      .filter(layer => layer.width > 0 && layer.height > 0 && (includeOverlay || layer !== overlayElement))
      .sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex))
      .forEach(layer => {
        if (layer === indicatorLayer?.canvas && indicatorLayer.volumeBackdrop) {
          drawVolumeBackdrop(ctx, width, height)
        }
        ctx.drawImage(layer, 0, 0, width, height)
      })
    return canvas
  }

  /** Describes what updateMain() draws, for a widget that often draws the same again. See Canvas. */
  protected getMainContent? (): string
  protected abstract updateMain (ctx: CanvasRenderingContext2D): void
  protected abstract updateOverlay (ctx: CanvasRenderingContext2D): void
}
