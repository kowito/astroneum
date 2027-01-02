import type Nullable from '../common/Nullable'
import type { CandleColorCompareRule, IndicatorStyle, SmoothLineStyle } from '../common/Styles'
import { formatValue } from '../common/utils/format'
import { logWarn } from '../common/utils/logger'
import { createPluginViewport, type PluginViewport } from '../common/utils/pluginViewport'
import { isFunction, isNumber, isValid } from '../common/utils/typeChecks'
import type Coordinate from '../common/Coordinate'
import { UpdateLevel } from '../common/Updater'
import { INDICATOR_PLUGIN_RUNTIME_KEY } from '../../constants'

import { getFigureDefaults, getFigureStyles, type Indicator, type IndicatorFigureAttrs } from '../component/Indicator'
import { canUseIndicatorLayer, drawVolumeBackdrop, getIndicatorLayer, requestIndicatorLayer } from '../common/indicatorLayer'
import { getIndicatorPluginRenderer, getOrCreateIndicatorPluginRenderer } from '../common/IndicatorPluginWebGLRenderer'
import {
  InstanceStaging, isGpuLineEligible, isGpuRectEligible, packRect, packSegment, type Rgba,
  RECT_BYTES, RECT_FLOATS, RECT_COLOR_OFFSET, SEGMENT_BYTES, SEGMENT_FLOATS, SEGMENT_COLOR_OFFSET
} from '../common/instancePacking'
import { getOrCreateColor } from '../common/candleShaders'

import type { RectAttrs } from '../extension/figure/rect'

import CandleBarView, { type CandleBarOptions } from './CandleBarView'

type IndicatorPluginRuntimeData = {
  output?: unknown[]
  renderGL?: ((
    gl: WebGL2RenderingContext,
    output: unknown[],
    viewport: {
      priceMin: number
      priceMax: number
      timeMin: number
      timeMax: number
      resolution: [number, number]
    },
    vbo: WebGLBuffer
  ) => void) | null
}

function getPluginRuntimeData (indicator: { extendData?: unknown }): IndicatorPluginRuntimeData | null {
  if (indicator.extendData === null || typeof indicator.extendData !== 'object') {
    return null
  }
  const runtimeData = (indicator.extendData as Record<string, unknown>)[INDICATOR_PLUGIN_RUNTIME_KEY]
  if (runtimeData === null || typeof runtimeData !== 'object') {
    return null
  }
  return runtimeData as IndicatorPluginRuntimeData
}

/** Canvas2D stand-in for a pane without a GPU layer. */
function drawStagingWithCanvas (ctx: CanvasRenderingContext2D, rects: InstanceStaging, lines: InstanceStaging): void {
  const rgba = (u8: Uint8Array, b: number): string => `rgba(${u8[b]},${u8[b + 1]},${u8[b + 2]},${u8[b + 3] / 255})`
  ctx.save()
  ctx.setLineDash([])
  for (let i = 0; i < rects.count; i++) {
    const f = i * RECT_FLOATS
    ctx.fillStyle = rgba(rects.u8, i * RECT_BYTES + RECT_COLOR_OFFSET)
    ctx.fillRect(rects.f32[f], rects.f32[f + 1], rects.f32[f + 2], rects.f32[f + 3])
  }
  // The segments of all lines are packed bar by bar. One path for all segments
  // that look the same joins them up again, and costs one stroke per line.
  const paths = new Map<string, { path: Path2D, color: string, width: number, x: number, y: number }>()
  for (let i = 0; i < lines.count; i++) {
    const f = i * SEGMENT_FLOATS
    const [x0, y0, x1, y1, halfWidth] = lines.f32.subarray(f, f + SEGMENT_FLOATS)
    const color = rgba(lines.u8, i * SEGMENT_BYTES + SEGMENT_COLOR_OFFSET)
    const key = `${color} ${halfWidth}`
    let line = paths.get(key)
    if (line === undefined) {
      line = { path: new Path2D(), color, width: halfWidth * 2, x: NaN, y: NaN }
      paths.set(key, line)
    }
    if (line.x !== x0 || line.y !== y0) line.path.moveTo(x0, y0)
    line.path.lineTo(x1, y1)
    line.x = x1
    line.y = y1
  }
  paths.forEach(({ path, color, width }) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.stroke(path)
  })
  ctx.restore()
}

export default class IndicatorView extends CandleBarView {
  // Per-frame GPU instance data. Packed here (no GL needed) and uploaded at the
  // end of drawImp, so a pane only gets a GL context once it has GPU work.
  private readonly _lineStaging = new InstanceStaging(SEGMENT_BYTES, 1024)
  private readonly _rectStaging = new InstanceStaging(RECT_BYTES, 512)
  private readonly _colorCache = new Map<string, Rgba>()

  private readonly _redraw = (): void => {
    const pane = this.getWidget().getPane()
    pane.getChart().updatePane(UpdateLevel.Main, pane.getId())
  }

  override getCandleBarOptions (): Nullable<CandleBarOptions> {
    const pane = this.getWidget().getPane()
    const yAxis = pane.getAxisComponent()
    if (!yAxis.isInCandle()) {
      const chartStore = pane.getChart().getChartStore()
      const indicators = chartStore.getIndicatorsByPaneId(pane.getId())
      for (const indicator of indicators) {
        if (indicator.shouldOhlc && indicator.visible) {
          const indicatorStyles = indicator.styles
          const defaultStyles = chartStore.getStyles().indicator
          const compareRule = formatValue(indicatorStyles, 'ohlc.compareRule', defaultStyles.ohlc.compareRule) as CandleColorCompareRule
          const upColor = formatValue(indicatorStyles, 'ohlc.upColor', defaultStyles.ohlc.upColor) as string
          const downColor = formatValue(indicatorStyles, 'ohlc.downColor', defaultStyles.ohlc.downColor) as string
          const noChangeColor = formatValue(indicatorStyles, 'ohlc.noChangeColor', defaultStyles.ohlc.noChangeColor) as string
          return {
            type: 'ohlc',
            styles: {
              compareRule,
              upColor,
              downColor,
              noChangeColor,
              upBorderColor: upColor,
              downBorderColor: downColor,
              noChangeBorderColor: noChangeColor,
              upWickColor: upColor,
              downWickColor: downColor,
              noChangeWickColor: noChangeColor
            }
          }
        }
      }
    }
    return null
  }

  /** Whether something in this pane is drawn behind the candles. */
  hasBackground (): boolean {
    return this._backgroundIndicators().length > 0
  }

  private _backgroundIndicators (): Indicator[] {
    const pane = this.getWidget().getPane()
    if (!pane.getAxisComponent().isInCandle()) return []
    return pane.getChart().getChartStore().getIndicatorsByPaneId(pane.getId()).filter(indicator => indicator.visible && isFunction(indicator.drawBehindCandles))
  }

  /** Draws what indicators have behind the candles, on a canvas that lies under them. */
  drawBackground (ctx: CanvasRenderingContext2D): void {
    const widget = this.getWidget()
    const pane = widget.getPane()
    const chart = pane.getChart()
    const params = { ctx, chart, bounding: widget.getBounding(), xAxis: chart.getXAxisPane().getAxisComponent(), yAxis: pane.getAxisComponent() }
    for (const indicator of this._backgroundIndicators()) {
      ctx.save()
      ctx.setLineDash([])
      indicator.drawBehindCandles!({ ...params, indicator })
      ctx.restore()
    }
  }

  override drawImp (ctx: CanvasRenderingContext2D): void {
    super.drawImp(ctx)
    const widget = this.getWidget()
    const pane = widget.getPane()
    const chart = pane.getChart()
    const bounding = widget.getBounding()
    const xAxis = chart.getXAxisPane().getAxisComponent()
    const yAxis = pane.getAxisComponent()
    const chartStore = chart.getChartStore()
    const indicators = chartStore.getIndicatorsByPaneId(pane.getId())
    const defaultStyles = chartStore.getStyles().indicator

    // A subtle backdrop behind volume bars. The bars are drawn on the GPU layer,
    // which sits under this Canvas2D layer, so once that layer exists the
    // backdrop becomes its CSS background instead of a fill that would cover them.
    const hasVolumeIndicator = indicators.some(indicator => indicator.visible && indicator.series === 'volume')
    const backdropLayer = getIndicatorLayer(widget)
    if (backdropLayer !== null) {
      backdropLayer.setVolumeBackdrop(hasVolumeIndicator)
    } else if (hasVolumeIndicator) {
      drawVolumeBackdrop(ctx, bounding.width, bounding.height)
    }

    // Plain figures of every indicator are packed into two instance buffers, one
    // for bars and one for lines, that the GPU layer draws after the Canvas2D pass.
    const gpu = canUseIndicatorLayer(widget)
    const lineStaging = this._lineStaging
    const rectStaging = this._rectStaging
    lineStaging.reset()
    rectStaging.reset()
    // Accumulate plugin-driven WebGL draws that bypass the built-in figure pipeline.
    const pluginGpuDraws: Array<{
      indicatorId: string
      indicator: Indicator
      output: unknown[]
      runtimeData: IndicatorPluginRuntimeData
      renderGL: (
        gl: WebGL2RenderingContext,
        output: unknown[],
        viewport: PluginViewport,
        vbo: WebGLBuffer
      ) => void
    }> = []

    let pluginRenderer: ReturnType<typeof getOrCreateIndicatorPluginRenderer> | undefined

    ctx.save()
    indicators.forEach(indicator => {
      if (indicator.visible) {
        if (indicator.zLevel < 0) {
          ctx.globalCompositeOperation = 'destination-over'
        } else {
          ctx.globalCompositeOperation = 'source-over'
        }
        let isCover = false

        const pluginRuntimeData = getPluginRuntimeData(indicator)
        const pluginRenderGL = pluginRuntimeData?.renderGL
        if (pluginRuntimeData !== null && isFunction(pluginRenderGL) && indicator.zLevel >= 0) {
          if (pluginRenderer === undefined) {
            pluginRenderer = getOrCreateIndicatorPluginRenderer(widget, widget.getContainer(), this._redraw)
          }
          if (pluginRenderer !== null) {
            pluginGpuDraws.push({
              indicatorId: indicator.id,
              indicator,
              output: Array.isArray(pluginRuntimeData.output) ? pluginRuntimeData.output : [],
              runtimeData: pluginRuntimeData,
              renderGL: pluginRenderGL
            })
            isCover = true
          }
        }

        if (!isCover && indicator.draw !== null) {
          ctx.save()
          ctx.setLineDash([]) // figures drawn before may have left their dashes
          isCover = indicator.draw({
            ctx,
            chart,
            indicator,
            bounding,
            xAxis,
            yAxis
          })
          ctx.restore()
        }
        if (!isCover) {
          // 'destination-over' has no counterpart on a canvas of its own.
          this._drawFigures(ctx, indicator, defaultStyles, gpu && indicator.zLevel >= 0)
        }
      }
    })
    if (yAxis.isInCandle()) {
      // What indicators in other panes have to show on the candles.
      chartStore.getIndicatorsByFilter({}).forEach(indicator => {
        if (!indicator.visible || indicator.paneId === pane.getId() || !isFunction(indicator.drawOnCandles)) return
        ctx.save()
        ctx.globalCompositeOperation = 'source-over'
        ctx.setLineDash([])
        indicator.drawOnCandles({ ctx, chart, indicator, bounding, xAxis, yAxis })
        ctx.restore()
      })
    }
    ctx.restore()

    const activePluginRenderer = pluginRenderer === undefined
      ? getIndicatorPluginRenderer(widget)
      : pluginRenderer
    if (activePluginRenderer !== null) {
      const { width, height } = bounding
      activePluginRenderer.resize(width, height)
      // Always clear the plugin layer every frame to avoid stale WebGL content.
      activePluginRenderer.beginFrame()
      activePluginRenderer.retainVbos(new Set(indicators.map(indicator => indicator.id)))

      if (pluginGpuDraws.length > 0) {
        const gl = activePluginRenderer.getContext()
        const viewport = createPluginViewport(chart, xAxis, yAxis, bounding)
        pluginGpuDraws.forEach(({ indicatorId, indicator, output, runtimeData, renderGL }) => {
          try {
            const vbo = activePluginRenderer.getOrCreateVbo(indicatorId)
            renderGL(gl, output, viewport, vbo)
          } catch (error) {
            runtimeData.renderGL = null
            const errorMessage = error instanceof Error ? error.message : String(error)
            logWarn(
              'IndicatorView.drawImp',
              'indicator.renderGL',
              `plugin \`${indicatorId}\` renderGL failed (${errorMessage}). Falling back to render2D when available.`
            )

            const fallbackDraw = indicator.draw
            if (isFunction(fallbackDraw)) {
              ctx.save()
              ctx.globalCompositeOperation = 'source-over'
              ctx.setLineDash([])
              try {
                fallbackDraw({
                  ctx,
                  chart,
                  indicator,
                  bounding,
                  xAxis,
                  yAxis
                })
              } catch (fallbackError) {
                const fallbackErrorMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
                logWarn(
                  'IndicatorView.drawImp',
                  'indicator.draw',
                  `plugin \`${indicatorId}\` render2D fallback failed (${fallbackErrorMessage}).`
                )
              } finally {
                ctx.restore()
              }
            }
          }
        })
      }
    }

    if (rectStaging.count > 0 || lineStaging.count > 0) {
      requestIndicatorLayer(widget, widget.getContainer(), this._redraw)
    }
    const layer = getIndicatorLayer(widget)
    if (layer !== null) {
      // Empty buffers after a frame with data are a change too: the layer must clear.
      layer.draw(rectStaging, lineStaging, bounding.width, bounding.height)
      // Made in this frame, so the backdrop was drawn on top of it.
      if (backdropLayer === null && hasVolumeIndicator) this._redraw()
    } else {
      drawStagingWithCanvas(ctx, rectStaging, lineStaging)
    }
  }

  /** Draws the figures of an indicator, or packs them for the GPU layer if `gpu` is set. */
  private _drawFigures (ctx: CanvasRenderingContext2D, indicator: Indicator, defaultStyles: IndicatorStyle, gpu: boolean): void {
    const widget = this.getWidget()
    const pane = widget.getPane()
    const bounding = widget.getBounding()
    const chartStore = pane.getChart().getChartStore()
    const xAxis = pane.getChart().getXAxisPane().getAxisComponent()
    const yAxis = pane.getAxisComponent()
    const barSpace = chartStore.getBarSpace()
    const { halfGapBar } = barSpace
    const toY = yAxis.createPixelConverter()
    const rangeFrom = yAxis.getRange().from

    const result = indicator.result as Array<Nullable<Record<string, unknown>>>
    const figures = getFigureDefaults(indicator, defaultStyles)
    // Only figures with an `attrs` callback need an object with the coordinates of all of them.
    const needsCoordinates = figures.some(({ figure }) => isValid(figure.attrs))
    const getCoordinate = (x: number, data: Nullable<Record<string, unknown>>): Record<string, number> & { x: number } => {
      const coordinate: Record<string, number> & { x: number } = { x }
      for (const { key } of indicator.figures) {
        const value = data?.[key]
        if (isNumber(value)) coordinate[key] = toY(value)
      }
      return coordinate
    }
    type Neighbours = Record<'prev' | 'current' | 'next', ReturnType<typeof getCoordinate>>
    let coordinate = null as Nullable<Neighbours>
    let lastIndex = NaN
    // The lines that the GPU does not draw, by figure
    const lines: Array<Array<{ coordinates: Coordinate[], styles: SmoothLineStyle }>> = []

    for (const { dataIndex, x } of chartStore.getVisibleRangeDataList()) {
      const current = result[dataIndex] ?? null
      if (current === null) continue
      const prev = result[dataIndex - 1] ?? null
      const next = result[dataIndex + 1] ?? null
      const nextX = xAxis.convertToPixel(dataIndex + 1)
      if (needsCoordinates) {
        // The bar before this one worked out two of the three.
        const known: Nullable<Neighbours> = lastIndex === dataIndex - 1 ? coordinate : null
        coordinate = {
          prev: known?.current ?? getCoordinate(xAxis.convertToPixel(dataIndex - 1), prev),
          current: known?.next ?? getCoordinate(x, current),
          next: getCoordinate(nextX, next)
        }
        lastIndex = dataIndex
      }

      for (const defaults of figures) {
        const { figure, index } = defaults
        const value = current[figure.key]
        if (!isValid(value)) continue
        const figureStyles = getFigureStyles(defaults, indicator, dataIndex, defaultStyles)
        const type = figure.type!
        let attrs: Nullable<IndicatorFigureAttrs> = coordinate === null
          ? null
          : figure.attrs?.({ data: { prev, current, next }, coordinate, bounding, barSpace, xAxis, yAxis }) ?? null

        if (attrs === null) {
          if (!isNumber(value)) continue
          const y = toY(value)
          switch (type) {
            case 'circle': {
              attrs = { x, y, r: Math.max(1, halfGapBar) }
              break
            }
            case 'rect':
            case 'bar': {
              const baseValue = figure.baseValue ?? rangeFrom
              const baseY = toY(baseValue)
              const height = Math.abs(baseY - y)
              attrs = {
                x: x - halfGapBar,
                y: Math.min(y, baseY),
                width: Math.max(1, halfGapBar * 2),
                height: baseValue === value ? height : Math.max(1, height)
              }
              break
            }
            case 'line': {
              const lineStyles = figureStyles as unknown as SmoothLineStyle
              const nextValue = next?.[figure.key]
              if (lineStyles.show === false || !isNumber(nextValue)) break
              const nextY = toY(nextValue)
              if (!isNumber(y) || !isNumber(nextY)) break
              if (gpu && isGpuLineEligible(lineStyles)) {
                // Shorter than half a pixel in both directions draws nothing.
                if (Math.abs(nextX - x) >= 0.5 || Math.abs(nextY - y) >= 0.5) {
                  packSegment(this._lineStaging, x, y, nextX, nextY, (lineStyles.size ?? 1) / 2, getOrCreateColor(lineStyles.color, this._colorCache))
                }
              } else {
                lines[index] ??= []
                lines[index].push({ coordinates: [{ x, y }, { x: nextX, y: nextY }], styles: lineStyles })
              }
              break
            }
            default: { break }
          }
        }
        if (attrs === null || type === 'line') continue

        if (gpu && (type === 'rect' || type === 'bar') && !Array.isArray(attrs) && isGpuRectEligible(figureStyles)) {
          const rect = attrs as RectAttrs
          // Thinner than half a pixel draws nothing at any zoom.
          if (rect.width >= 0.5 && rect.height >= 0.5) {
            packRect(this._rectStaging, rect.x, rect.y, rect.width, rect.height, getOrCreateColor(figureStyles.color, this._colorCache))
          }
        } else {
          this.createFigure({
            name: type === 'bar' ? 'rect' : type,
            attrs,
            styles: figureStyles
          })?.draw(ctx)
        }
      }
    }

    // Segments that join and look the same become one line.
    lines.forEach(segments => {
      const merged: typeof segments = []
      for (const { coordinates: [from, to], styles } of segments) {
        const line = merged[merged.length - 1]
        const end = line?.coordinates[line.coordinates.length - 1]
        if (
          end?.x === from.x &&
          end.y === from.y &&
          line.styles.style === styles.style &&
          line.styles.color === styles.color &&
          line.styles.size === styles.size &&
          line.styles.smooth === styles.smooth &&
          line.styles.dashedValue?.[0] === styles.dashedValue?.[0] &&
          line.styles.dashedValue?.[1] === styles.dashedValue?.[1]
        ) {
          line.coordinates.push(to)
        } else {
          merged.push({ coordinates: [from, to], styles })
        }
      }
      merged.forEach(({ coordinates, styles }) => {
        this.createFigure({ name: 'line', attrs: { coordinates }, styles })?.draw(ctx)
      })
    })
  }
}
