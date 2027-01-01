import type Nullable from '../common/Nullable'
import type { VisibleRangeData } from '../common/Data'
import type BarSpace from '../common/BarSpace'
import type { MouseTouchEvent } from '../common/EventHandler'
import { UpdateLevel } from '../common/Updater'
import { isValid } from '../common/utils/typeChecks'
import { isCandleLineType, type CandleType, type CandleLineType, type CandleBarColor, type RectStyle } from '../common/Styles'

import type { FigureCreate } from '../component/Figure'
import type { RectAttrs } from '../extension/figure/rect'

import ChildrenView from './ChildrenView'

import { PaneIdConstants } from '../pane/types'
import type { BarRenderData, CandleRenderer } from '../common/candleFrame'
import { getOrCreateRenderer, destroyRenderer } from '../common/CandleWebGLRenderer'
import { getOrCreateWorkerRenderer, destroyWorkerRenderer } from '../common/CandleWorkerRenderer'
import { getWebGPURenderer, requestWebGPURenderer, destroyWebGPURenderer } from '../common/CandleWebGPURenderer'

import type DrawWidget from '../widget/DrawWidget'
import type DrawPane from '../pane/DrawPane'
import type { YAxis } from '../component/YAxis'

// ---------------------------------------------------------------------------
// Object pool for BarRenderData, so a frame with thousands of visible bars
// allocates nothing once warm. Each _drawWithGpu call resets the cursor and
// hands out the same objects again. The pool grows on demand: every view
// (indicator panes included) owns one, so pre-allocating would cost tens of
// megabytes per chart for bars most panes never draw.
// ---------------------------------------------------------------------------
class BarPool {
  private readonly _pool: BarRenderData[] = []
  private _cursor = 0

  reset (): void { this._cursor = 0 }

  alloc (): BarRenderData {
    let slot = this._pool[this._cursor]
    if (slot === undefined) {
      slot = { centerX: 0, open: 0, high: 0, low: 0, close: 0, wickColor: '', bodyColor: '', borderColor: '' }
      this._pool.push(slot)
    }
    this._cursor++
    return slot
  }
}

export interface CandleBarOptions {
  type: Exclude<CandleType, CandleLineType>
  styles: CandleBarColor
}

/** Thickness of an OHLC bar in CSS pixels. */
function getOhlcSize (gapBar: number): number {
  const size = Math.min(Math.max(Math.round(gapBar * 0.2), 1), 8)
  return size > 2 && size % 2 === 1 ? size - 1 : size
}

function isHollowBar (type: CandleBarOptions['type'], open: number, close: number): boolean {
  return type === 'candle_stroke' ||
    (type === 'candle_up_stroke' && close > open) ||
    (type === 'candle_down_stroke' && open > close)
}

/** Removes the GPU canvases that the candles of a widget were drawn on. */
export function destroyCandleRenderers (widget: object): void {
  destroyWebGPURenderer(widget)
  destroyWorkerRenderer(widget)
  destroyRenderer(widget)
}

export default class CandleBarView extends ChildrenView {
  // P1-D: Per-view bar pool — reset on each draw, zero heap allocation on hot path.
  private readonly _barPool = new BarPool()

  constructor (widget: DrawWidget<DrawPane<YAxis>>) {
    super(widget)
    // On the view and not on the bars: the GPU paths create no figures for them.
    this.registerEvent('mouseClickEvent', this._onBarClick)
  }

  private readonly _onBarClick = (event: MouseTouchEvent): boolean => {
    const pane = this.getWidget().getPane()
    const options = this.getCandleBarOptions()
    if (pane.getId() !== PaneIdConstants.CANDLE || options === null || isCandleLineType(options.type)) return false
    const chartStore = pane.getChart().getChartStore()
    const dataIndex = chartStore.coordinateToDataIndex(event.x)
    const data = chartStore.getVisibleRangeDataList().find(item => item.dataIndex === dataIndex)
    if (
      data !== undefined &&
      this._createBar(data, chartStore.getBarSpace(), options).some(rect => this.createFigure(rect)?.checkEventOn(event) ?? false)
    ) {
      chartStore.executeAction('onCandleBarClick', data)
    }
    return false
  }

  // ---------------------------------------------------------------------------
  // GPU render path
  // Priority: WebGPU → Worker(OffscreenCanvas) → WebGL2 → Canvas2D
  // ---------------------------------------------------------------------------

  /** The renderer for this frame, or null to draw with Canvas2D. */
  private _getGpuRenderer (): CandleRenderer | null {
    const widget = this.getWidget()
    const container = widget.getContainer()
    const gpuRenderer = getWebGPURenderer(widget)
    if (gpuRenderer !== null) return gpuRenderer
    const redraw = (): void => {
      const pane = widget.getPane()
      pane.getChart().updatePane(UpdateLevel.Main, pane.getId())
    }
    // While the WebGPU renderer is being set up, Canvas2D draws the candles: a
    // WebGL context and a worker for those few frames would cost more.
    if (requestWebGPURenderer(widget, container, redraw)) return null
    return getOrCreateWorkerRenderer(widget, container, redraw) ?? getOrCreateRenderer(widget, container, redraw)
  }

  private _drawWithGpu (candleBarOptions: CandleBarOptions): boolean {
    const renderer = this._getGpuRenderer()
    if (renderer === null) return false

    const { type, styles } = candleBarOptions
    const widget = this.getWidget()
    const pane = widget.getPane()
    const chartStore = pane.getChart().getChartStore()
    const barSpace = chartStore.getBarSpace()
    const yAxis = pane.getAxisComponent()
    const range = yAxis.getRange()
    // A percentage or logarithmic axis does not plot the price itself.
    const toReal = (value: number): number => yAxis.valueToRealValue(value, { range })

    const pool = this._barPool
    pool.reset()
    const bars: BarRenderData[] = []
    for (const { x, data: { current, prev } } of chartStore.getVisibleRangeDataList()) {
      if (!isValid(current)) continue
      const { open, high, low, close } = current
      const comparePrice = styles.compareRule === 'current_open' ? open : (prev?.close ?? close)
      // P1-D: Allocate from pool instead of creating a new object
      const bar = pool.alloc()
      if (close > comparePrice) {
        bar.wickColor = styles.upWickColor
        bar.bodyColor = styles.upColor
        bar.borderColor = styles.upBorderColor
      } else if (close < comparePrice) {
        bar.wickColor = styles.downWickColor
        bar.bodyColor = styles.downColor
        bar.borderColor = styles.downBorderColor
      } else {
        bar.wickColor = styles.noChangeWickColor
        bar.bodyColor = styles.noChangeColor
        bar.borderColor = styles.noChangeBorderColor
      }
      if (isHollowBar(type, open, close)) bar.bodyColor = 'transparent'
      bar.centerX = x
      bar.open = toReal(open)
      bar.high = toReal(high)
      bar.low = toReal(low)
      bar.close = toReal(close)
      bars.push(bar)
    }

    const { width, height } = widget.getBounding()
    renderer.resize(width, height)
    renderer.setData(bars)
    // Phase 4.3 — pass Y-axis range as uniforms (O(1) on pan/zoom)
    const { realFrom, realTo } = yAxis.getDisplayRange()
    const [bottom, top] = yAxis.reverse ? [realTo, realFrom] : [realFrom, realTo]
    const isOhlc = type === 'ohlc'
    renderer.draw(bottom, top - bottom, barSpace.halfGapBar, isOhlc ? 1 : 0, isOhlc ? getOhlcSize(barSpace.gapBar) / 2 : 0)
    return true
  }

  override drawImp (ctx: CanvasRenderingContext2D): void {
    const candleBarOptions = this.getCandleBarOptions()
    if (candleBarOptions === null) {
      // On the candle pane the renderers belong to the candles, not to this view.
      if (this.getWidget().getPane().getId() !== PaneIdConstants.CANDLE) {
        destroyCandleRenderers(this.getWidget())
      }
      return
    }
    if (this._drawWithGpu(candleBarOptions)) return
    this.eachChildren((visibleData, barSpace) => {
      this._createBar(visibleData, barSpace, candleBarOptions).forEach(rect => {
        this.createFigure(rect)?.draw(ctx)
      })
    })
  }

  /** The rectangles that make up one bar. */
  private _createBar (
    visibleData: VisibleRangeData,
    barSpace: BarSpace,
    { type, styles }: CandleBarOptions
  ): Array<FigureCreate<RectAttrs | RectAttrs[], Partial<RectStyle>>> {
    const { x, data: { current, prev } } = visibleData
    if (!isValid(current)) return []
    const yAxis = this.getWidget().getPane().getAxisComponent()
    const { open, high, low, close } = current
    const comparePrice = styles.compareRule === 'current_open' ? open : (prev?.close ?? close)
    const colors: string[] = []
    if (close > comparePrice) {
      colors[0] = styles.upColor
      colors[1] = styles.upBorderColor
      colors[2] = styles.upWickColor
    } else if (close < comparePrice) {
      colors[0] = styles.downColor
      colors[1] = styles.downBorderColor
      colors[2] = styles.downWickColor
    } else {
      colors[0] = styles.noChangeColor
      colors[1] = styles.noChangeBorderColor
      colors[2] = styles.noChangeWickColor
    }
    const openY = yAxis.convertToPixel(open)
    const closeY = yAxis.convertToPixel(close)
    const priceY = [
      openY, closeY,
      yAxis.convertToPixel(high),
      yAxis.convertToPixel(low)
    ]
    priceY.sort((a, b) => a - b)

    if (type === 'ohlc') {
      const ohlcSize = getOhlcSize(barSpace.gapBar)
      const halfOhlcSize = Math.floor(ohlcSize / 2)
      return [
        {
          name: 'rect',
          attrs: [
            {
              x: x - halfOhlcSize,
              y: priceY[0],
              width: ohlcSize,
              height: priceY[3] - priceY[0]
            },
            {
              x: x - barSpace.halfGapBar,
              y: openY + ohlcSize > priceY[3] ? priceY[3] - ohlcSize : openY,
              width: barSpace.halfGapBar - halfOhlcSize,
              height: ohlcSize
            },
            {
              x: x + halfOhlcSize,
              y: closeY + ohlcSize > priceY[3] ? priceY[3] - ohlcSize : closeY,
              width: barSpace.halfGapBar - halfOhlcSize,
              height: ohlcSize
            }
          ],
          styles: { color: colors[0] }
        }
      ]
    }
    const correction = barSpace.gapBar % 2 === 0 ? 1 : 0
    return isHollowBar(type, open, close)
      ? this._createStrokeBar(x, priceY, barSpace, colors, correction)
      : this._createSolidBar(x, priceY, barSpace, colors, correction)
  }

  protected getCandleBarOptions (): Nullable<CandleBarOptions> {
    const candleStyles = this.getWidget().getPane().getChart().getStyles().candle
    return {
      type: candleStyles.type as Exclude<CandleType, CandleLineType>,
      styles: candleStyles.bar
    }
  }

  private _createSolidBar (x: number, priceY: number[], barSpace: BarSpace, colors: string[], correction: number): Array<FigureCreate<RectAttrs | RectAttrs[], Partial<RectStyle>>> {
    return [
      {
        name: 'rect',
        attrs: {
          x,
          y: priceY[0],
          width: 1,
          height: priceY[3] - priceY[0]
        },
        styles: { color: colors[2] }
      },
      {
        name: 'rect',
        attrs: {
          x: x - barSpace.halfGapBar,
          y: priceY[1],
          width: barSpace.gapBar + correction,
          height: Math.max(1, priceY[2] - priceY[1])
        },
        styles: {
          style: 'stroke_fill',
          color: colors[0],
          borderColor: colors[1]
        }
      }
    ]
  }

  private _createStrokeBar (x: number, priceY: number[], barSpace: BarSpace, colors: string[], correction: number): Array<FigureCreate<RectAttrs | RectAttrs[], Partial<RectStyle>>> {
    return [
      {
        name: 'rect',
        attrs: [
          {
            x,
            y: priceY[0],
            width: 1,
            height: priceY[1] - priceY[0]
          },
          {
            x,
            y: priceY[2],
            width: 1,
            height: priceY[3] - priceY[2]
          }
        ],
        styles: { color: colors[2] }
      },
      {
        name: 'rect',
        attrs: {
          x: x - barSpace.halfGapBar,
          y: priceY[1],
          width: barSpace.gapBar + correction,
          height: Math.max(1, priceY[2] - priceY[1])
        },
        styles: {
          style: 'stroke',
          borderColor: colors[1]
        }
      }
    ]
  }
}
