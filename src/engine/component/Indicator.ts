import type Nullable from '../common/Nullable'
import type DeepPartial from '../common/DeepPartial'
import type ExcludePickPartial from '../common/ExcludePickPartial'
import type { CandleData, NeighborData } from '../common/Data'
import type Bounding from '../common/Bounding'
import type BarSpace from '../common/BarSpace'
import type Crosshair from '../common/Crosshair'
import type { IndicatorStyle, IndicatorPolygonStyle, SmoothLineStyle, RectStyle, TextStyle, TooltipFeatureStyle, LineStyle, LineType, PolygonType, TooltipLegend } from '../common/Styles'
import { isNumber, isValid, merge, isBoolean, isString, clone, isFunction } from '../common/utils/typeChecks'
import type { DataLoader, DataLoadType } from '../common/DataLoader'
import type { SymbolInfo } from '../common/SymbolInfo'
import type { Period } from '../common/Period'

import type { XAxis } from './XAxis'
import type { YAxis } from './YAxis'

import { formatValue } from '../common/utils/format'

import type { ArcAttrs } from '../extension/figure/arc'
import type { RectAttrs } from '../extension/figure/rect'
import type { TextAttrs } from '../extension/figure/text'
import type { Chart } from '../Chart'

export type IndicatorSeries = 'normal' | 'price' | 'volume'

export type IndicatorFigureStyle = Partial<Omit<SmoothLineStyle, 'style'>> & Partial<Omit<RectStyle, 'style'>> & Partial<Omit<TextStyle, 'style'>> & { style?: LineType | PolygonType } & Record<string, unknown>

export type IndicatorFigureAttrs = Partial<ArcAttrs> & Partial<LineStyle> & Partial<RectAttrs> & Partial<TextAttrs> & Record<string, unknown>

export interface IndicatorFigureAttrsCallbackParams<D> {
  data: NeighborData<Nullable<D>>
  coordinate: NeighborData<Record<keyof D, number> & { x: number }>
  bounding: Bounding
  barSpace: BarSpace
  xAxis: XAxis
  yAxis: YAxis
}

export interface IndicatorFigureStylesCallbackParams<D> {
  data: NeighborData<Nullable<D>>
  indicator: Indicator<D>
  defaultStyles?: IndicatorStyle
}

/** `null` leaves the shape to the chart. */
export type IndicatorFigureAttrsCallback<D> = (params: IndicatorFigureAttrsCallbackParams<D>) => Nullable<IndicatorFigureAttrs>
export type IndicatorFigureStylesCallback<D> = (params: IndicatorFigureStylesCallbackParams<D>) => IndicatorFigureStyle

export interface IndicatorFigure<D = unknown> {
  key: string
  title?: string
  type?: string
  baseValue?: number
  attrs?: IndicatorFigureAttrsCallback<D>
  styles?: IndicatorFigureStylesCallback<D>
}

export type IndicatorRegenerateFiguresCallback<D, C> = (calcParams: C[]) => Array<IndicatorFigure<D>>

export interface IndicatorTooltipData {
  name: string
  calcParamsText: string
  features: TooltipFeatureStyle[]
  legends: TooltipLegend[]
}

export interface IndicatorCreateTooltipDataSourceParams<D> {
  chart: Chart
  indicator: Indicator<D>
  bounding: Bounding
  crosshair: Crosshair
  xAxis: XAxis
  yAxis: YAxis
}

export type IndicatorCreateTooltipDataSourceCallback<D> = (params: IndicatorCreateTooltipDataSourceParams<D>) => Partial<IndicatorTooltipData>

export type IndicatorEventTarget = 'feature'

export interface IndicatorDrawParams<D, C, E> {
  ctx: CanvasRenderingContext2D
  chart: Chart
  indicator: Indicator<D, C, E>
  bounding: Bounding
  xAxis: XAxis
  yAxis: YAxis
}

export type IndicatorDrawCallback<D, C, E> = (params: IndicatorDrawParams<D, C, E>) => boolean

/** The chart an indicator is calculated for. */
export interface IndicatorCalcContext {
  symbol: Nullable<SymbolInfo>
  period: Nullable<Period>
  requestBars?: DataLoader['requestBars']
  requestSymbol?: DataLoader['requestSymbol']
  /** How the bars of the chart are made, when the loader says so. */
  barStyle?: 'candle' | 'heikin_ashi'
  /** How many bars a script should calculate at least. */
  scriptBars?: number
  /** First and last bar in view. */
  visibleBars?: () => Nullable<{ from: number, to: number }>
  /** Colors of the chart, as CSS gives them. */
  colors?: () => { background: string, text: string }
  /** Calculate this indicator again, for one that got more data after it gave its result. */
  recalculate?: (indicator: Indicator) => void
}

export type IndicatorCalcCallback<D, C, E> = (dataList: CandleData[], indicator: Indicator<D, C, E>, context?: IndicatorCalcContext) => Promise<D[]> | D[]

export type IndicatorShouldUpdateCallback<D, C, E> = (prev: Indicator<D, C, E>, current: Indicator<D, C, E>) => (boolean | { calc: boolean, draw: boolean })

export type IndicatorDataState = 'loading' | 'error' | 'ready'

export interface IndicatorOnDataStateChangeParams<D> {
  state: IndicatorDataState
  type: DataLoadType

  indicator: Indicator<D>
}

export interface Indicator<D = unknown, C = unknown, E = unknown> {
  /**
   * Unique id
   */
  id: string

  /**
   * Pane id
   */
  paneId: string

  /**
   * Indicator name
   */
  name: string

  /**
   * Short name, for display
   */
  shortName: string

  /**
   * Precision
   */
  precision: number

  /**
   * Calculation parameters
   */
  calcParams: C[]

  /**
   * Whether ohlc column is required
   */
  shouldOhlc: boolean

  /**
   * Whether large data values need to be formatted, starting from 1000, for example, whether 100000 needs to be formatted with 100K
   */
  shouldFormatBigNumber: boolean

  /**
   * Whether the indicator is visible
   */
  visible: boolean

  /**
   * Z index
   */
  zLevel: number

  /**
   * Extend data
   */
  extendData: E

  /**
   * Indicator series
   */
  series: IndicatorSeries

  /**
   * Figure configuration information
   */
  figures: Array<IndicatorFigure<D>>

  /**
   * Specified minimum value
   */
  minValue: Nullable<number>

  /**
   * Specified maximum value
   */
  maxValue: Nullable<number>

  /**
   * Style configuration
   */
  styles: Nullable<DeepPartial<IndicatorStyle>>

  /**
   *  Should update, should calc or draw
   */
  shouldUpdate: Nullable<IndicatorShouldUpdateCallback<D, C, E>>

  /**
   * Indicator calculation
   */
  calc: IndicatorCalcCallback<D, C, E>

  /**
   * Regenerate figure configuration
   */
  regenerateFigures: Nullable<IndicatorRegenerateFiguresCallback<D, C>>

  /**
   * Create custom tooltip text
   */
  createTooltipDataSource: Nullable<IndicatorCreateTooltipDataSourceCallback<D>>

  /**
   * Custom draw
   */
  draw: Nullable<IndicatorDrawCallback<D, C, E>>

  /**
   * Draw on the candles too, for an indicator in another pane
   */
  drawOnCandles: Nullable<IndicatorDrawCallback<D, C, E>>

  /**
   * Draw behind the candles, for an indicator on the price pane. It is drawn before `draw`
   */
  drawBehindCandles: Nullable<IndicatorDrawCallback<D, C, E>>

  /**
   * Whether it has to be calculated again when other bars come into view
   */
  followsVisibleRange: boolean

  /**
   * Calculation result
   */
  result: D[]
}

export type IndicatorTemplate<D = unknown, C = unknown, E = unknown> = ExcludePickPartial<Omit<Indicator<D, C, E>, 'result' | 'paneId'>, 'name' | 'calc'>

export type IndicatorCreate<D = unknown, C = unknown, E = unknown> = ExcludePickPartial<Omit<Indicator<D, C, E>, 'result'>, 'name'>

export type IndicatorOverride<D = unknown, C = unknown, E = unknown> = Partial<Omit<Indicator<D, C, E>, 'result'>>

export type IndicatorFilter = Partial<Pick<Indicator, 'id' | 'paneId' | 'name'>>

export type IndicatorConstructor<D = unknown, C = unknown, E = unknown> = new () => IndicatorImp<D, C, E>

export type EachFigureCallback<D> = (figure: IndicatorFigure<D>, figureStyles: IndicatorFigureStyle, index: number) => void

export interface FigureDefaults<D = unknown> {
  figure: IndicatorFigure<D>
  /** The styles of the figure, before its own `styles` callback. */
  styles: IndicatorFigureStyle
  /** Position among the figures of the same type. */
  index: number
}

/** The figures of an indicator that have a type, with their styles that are the same for every bar. */
export function getFigureDefaults<D = unknown> (indicator: Indicator<D>, defaultStyles: IndicatorStyle): Array<FigureDefaults<D>> {
  const list: Array<FigureDefaults<D>> = []
  const { figures, styles } = indicator

  const circleStyles = formatValue(styles, 'circles', defaultStyles.circles) as IndicatorPolygonStyle[]
  const circleStyleCount = circleStyles.length

  const barStyles = formatValue(styles, 'bars', defaultStyles.bars) as IndicatorPolygonStyle[]
  const barStyleCount = barStyles.length

  const lineStyles = formatValue(styles, 'lines', defaultStyles.lines) as SmoothLineStyle[]
  const lineStyleCount = lineStyles.length

  let circleCount = 0
  let barCount = 0
  let lineCount = 0

  let defaultFigureStyles: IndicatorFigureStyle = {}
  let figureIndex = 0
  figures.forEach(figure => {
    switch (figure.type) {
      case 'circle': {
        figureIndex = circleCount
        const circle = circleStyles[circleCount % circleStyleCount]
        defaultFigureStyles = { ...circle, color: circle.noChangeColor }
        circleCount++
        break
      }
      case 'bar': {
        figureIndex = barCount
        const bar = barStyles[barCount % barStyleCount]
        defaultFigureStyles = { ...bar, color: bar.noChangeColor }
        barCount++
        break
      }
      case 'line': {
        figureIndex = lineCount
        defaultFigureStyles = lineStyles[lineCount % lineStyleCount] as IndicatorFigureStyle
        lineCount++
        break
      }
      default: { break }
    }
    if (isValid(figure.type)) {
      list.push({ figure, styles: defaultFigureStyles, index: figureIndex })
    }
  })
  return list
}

/** The styles of a figure at one bar. */
export function getFigureStyles<D = unknown> (
  { figure, styles }: FigureDefaults<D>,
  indicator: Indicator<D>,
  dataIndex: number,
  defaultStyles: IndicatorStyle
): IndicatorFigureStyle {
  const { result } = indicator
  const own = figure.styles?.({
    data: {
      prev: result[dataIndex - 1],
      current: result[dataIndex],
      next: result[dataIndex + 1]
    },
    indicator,
    defaultStyles
  })
  // This runs for every visible bar, so merge only when the figure has styles of its own.
  return isValid(own) ? { ...styles, ...own } : styles
}

export function eachFigures<D = unknown> (
  indicator: Indicator<D>,
  dataIndex: number,
  defaultStyles: IndicatorStyle,
  eachFigureCallback: EachFigureCallback<D>
): void {
  for (const defaults of getFigureDefaults(indicator, defaultStyles)) {
    eachFigureCallback(defaults.figure, getFigureStyles(defaults, indicator, dataIndex, defaultStyles), defaults.index)
  }
}

export default class IndicatorImp<D = unknown, C = unknown, E = unknown> implements Indicator<D, C, E> {
  id!: string
  paneId!: string
  name!: string
  shortName!: string
  precision = 4
  calcParams: C[] = []
  shouldOhlc = false
  shouldFormatBigNumber = false
  visible = true
  zLevel = 0
  extendData!: E
  series: IndicatorSeries = 'normal'
  figures: Array<IndicatorFigure<D>> = []
  minValue: Nullable<number> = null
  maxValue: Nullable<number> = null
  styles: Nullable<Partial<IndicatorStyle>> = null
  shouldUpdate: IndicatorShouldUpdateCallback<D, C, E> = (prev, current) => {
    const calc = JSON.stringify(prev.calcParams) !== JSON.stringify(current.calcParams) ||
      prev.figures !== current.figures ||
      prev.calc !== current.calc
    const draw = calc ||
      prev.shortName !== current.shortName ||
      prev.series !== current.series ||
      prev.minValue !== current.minValue ||
      prev.maxValue !== current.maxValue ||
      prev.precision !== current.precision ||
      prev.shouldOhlc !== current.shouldOhlc ||
      prev.shouldFormatBigNumber !== current.shouldFormatBigNumber ||
      prev.visible !== current.visible ||
      prev.zLevel !== current.zLevel ||
      prev.extendData !== current.extendData ||
      prev.regenerateFigures !== current.regenerateFigures ||
      prev.createTooltipDataSource !== current.createTooltipDataSource ||
      prev.draw !== current.draw

    return { calc, draw }
  }

  calc: IndicatorCalcCallback<D, C, E> = () => []
  regenerateFigures: Nullable<IndicatorRegenerateFiguresCallback<D, C>> = null
  createTooltipDataSource: Nullable<IndicatorCreateTooltipDataSourceCallback<D>> = null
  draw: Nullable<IndicatorDrawCallback<D, C, E>> = null
  drawOnCandles: Nullable<IndicatorDrawCallback<D, C, E>> = null
  drawBehindCandles: Nullable<IndicatorDrawCallback<D, C, E>> = null
  followsVisibleRange = false

  result: D[] = []

  private _prevIndicator!: Indicator<D, C, E>
  private _lockSeriesPrecision = false
  private _calcCount = 0
  /** Number of the `calc` call whose result is shown. */
  private _shownCalc = 0

  constructor (indicator: IndicatorTemplate<D, C, E>) {
    this.override(indicator)
    this._lockSeriesPrecision = false
  }

  override (indicator: Partial<Indicator<D, C, E>>): void {
    // Without the previous snapshot, or every override would keep all earlier ones alive.
    const { result, _prevIndicator, ...currentOthers } = this
    this._prevIndicator = { ...clone(currentOthers), result }
    const {
      id,
      name,
      shortName,
      precision,
      styles,
      figures,
      calcParams,
      ...others
    } = indicator
    if (!isString(this.id) && isString(id)) {
      this.id = id
    }
    if (!isString(this.name)) {
      this.name = name ?? ''
    }
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition  -- ignore
    this.shortName = shortName ?? this.shortName ?? this.name
    if (isNumber(precision)) {
      this.precision = precision
      this._lockSeriesPrecision = true
    }

    if (isValid(styles)) {
      this.styles ??= {}
      merge(this.styles, styles)
    }
    merge(this, others)
    if (isValid(calcParams)) {
      this.calcParams = calcParams
      if (isFunction(this.regenerateFigures)) {
        this.figures = this.regenerateFigures(this.calcParams)
      }
    }
    this.figures = figures ?? this.figures
  }

  setSeriesPrecision (precision: number): void {
    if (!this._lockSeriesPrecision) {
      this.precision = precision
    }
  }

  shouldUpdateImp (): ({ calc: boolean, draw: boolean, sort: boolean }) {
    const sort = this._prevIndicator.zLevel !== this.zLevel
    const result = this.shouldUpdate(this._prevIndicator, this)
    if (isBoolean(result)) {
      return { calc: result, draw: result, sort }
    }
    return { ...result, sort }
  }

  async calcImp (dataList: CandleData[], _updateMode: 'full' | 'tail' = 'full', context?: IndicatorCalcContext): Promise<boolean> {
    // Always with all the bars: an EMA that starts inside the series differs from
    // one that starts at its beginning. The built-in indicators remember where they
    // were and calculate only the bars that are new, see stepByStep.ts.
    const call = ++this._calcCount
    try {
      const result = await this.calc(dataList, this, context)
      // An async calc can finish after one that started later.
      if (call < this._shownCalc) return false
      this._shownCalc = call
      this.result = result
      return true
    } catch (e) {
      return false
    }
  }

  static extend<D = unknown, C = unknown, E = unknown> (template: IndicatorTemplate<D, C, E>): IndicatorConstructor<D, C, E> {
    class Custom extends IndicatorImp<D, C, E> {
      constructor () {
        super(template)
      }
    }
    return Custom
  }
}
