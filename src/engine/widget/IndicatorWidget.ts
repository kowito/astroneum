import type DrawPane from '../pane/DrawPane'

import { WidgetNameConstants } from './types'
import DrawWidget from './DrawWidget'

import type Bounding from '../common/Bounding'
import Canvas from '../common/Canvas'
import { UpdateLevel } from '../common/Updater'
import type { YAxis } from '../component/YAxis'

import GridView from '../view/GridView'
import { destroyCandleRenderers } from '../view/CandleBarView'
import IndicatorView from '../view/IndicatorView'
import CrosshairLineView from '../view/CrosshairLineView'
import IndicatorTooltipView from '../view/IndicatorTooltipView'
import OverlayView from '../view/OverlayView'
import { destroyIndicatorPluginRenderer } from '../common/IndicatorPluginWebGLRenderer'
import { destroyIndicatorLayer } from '../common/indicatorLayer'

export default class IndicatorWidget extends DrawWidget<DrawPane<YAxis>> {
  private readonly _gridView = new GridView(this)
  private readonly _indicatorView = new IndicatorView(this)
  private readonly _crosshairLineView = new CrosshairLineView(this)
  private readonly _tooltipView = this.createTooltipView()
  private readonly _overlayView = new OverlayView(this)
  /** Under the GPU layers. On the main canvas the grid would cross the candles. */
  private readonly _gridCanvas: Canvas
  /** Between the grid and the candles. Made when an indicator first draws there. */
  private _backgroundCanvas: Canvas | null = null

  constructor (rootContainer: HTMLElement, pane: DrawPane<YAxis>) {
    super(rootContainer, pane)
    this._gridCanvas = new Canvas({
      position: 'absolute',
      top: '0',
      left: '0',
      zIndex: '0',
      boxSizing: 'border-box'
    }, () => {
      if (this._isContentVisible()) this._gridView.draw(this._gridCanvas.getContext())
    }, () => this._isContentVisible() ? this._gridView.getContent() : '', pane.getChart())
    this.getContainer().appendChild(this._gridCanvas.getElement())
    this.addChild(this._tooltipView)
    this.addChild(this._overlayView)
  }

  getName (): string {
    return WidgetNameConstants.MAIN
  }

  override updateImp (container: HTMLElement, bounding: Bounding, level: UpdateLevel): void {
    const { width, height } = bounding
    const resized = this.isResized(bounding)
    super.updateImp(container, bounding, level)
    if (resized || level === UpdateLevel.Main || level === UpdateLevel.Drawer || level === UpdateLevel.All) {
      this._gridCanvas.update(width, height)
      if (this._backgroundCanvas === null && this._indicatorView.hasBackground()) this._backgroundCanvas = this._createBackgroundCanvas()
      this._backgroundCanvas?.update(width, height)
    }
  }

  private _createBackgroundCanvas (): Canvas {
    const canvas = new Canvas({
      position: 'absolute',
      top: '0',
      left: '0',
      zIndex: '0',
      boxSizing: 'border-box',
      pointerEvents: 'none'
    }, () => {
      if (this._isContentVisible()) this._indicatorView.drawBackground(canvas.getContext())
    }, undefined, this.getPane().getChart())
    this._gridCanvas.getElement().after(canvas.getElement())
    return canvas
  }

  private _isContentVisible (): boolean {
    return this.getPane().getOptions().state !== 'minimize'
  }

  protected updateMain (ctx: CanvasRenderingContext2D): void {
    if (this._isContentVisible()) {
      this.updateMainContent(ctx)
      this._indicatorView.draw(ctx)
    } else {
      // Nobody clears these canvases while the pane is minimized.
      this._destroyGpuLayers()
    }
  }

  private _destroyGpuLayers (): void {
    destroyCandleRenderers(this)
    destroyIndicatorPluginRenderer(this)
    destroyIndicatorLayer(this)
  }

  protected createTooltipView (): IndicatorTooltipView {
    return new IndicatorTooltipView(this)
  }

  protected updateMainContent (_ctx: CanvasRenderingContext2D): void {
    // to do it
  }

  protected updateOverlayContent (_ctx: CanvasRenderingContext2D): void {
    // to do it
  }

  override updateOverlay (ctx: CanvasRenderingContext2D): void {
    if (this._isContentVisible()) {
      this._overlayView.draw(ctx)
      this._crosshairLineView.draw(ctx)
      this.updateOverlayContent(ctx)
    }
    this._tooltipView.draw(ctx)
  }

  override destroy (): void {
    this._gridCanvas.destroy()
    this._backgroundCanvas?.destroy()
    this._destroyGpuLayers()
    super.destroy()
  }
}
