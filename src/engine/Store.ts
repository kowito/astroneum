// @ts-nocheck

import type Nullable from './common/Nullable'
import type PickPartial from './common/PickPartial'
import type DeepPartial from './common/DeepPartial'
import type PickRequired from './common/PickRequired'
import type { CandleData, VisibleRangeData } from './common/Data'
import type VisibleRange from './common/VisibleRange'
import type Coordinate from './common/Coordinate'
import { getDefaultVisibleRange } from './common/VisibleRange'
import TaskScheduler from './common/TaskScheduler'
import type Crosshair from './common/Crosshair'
import type BarSpace from './common/BarSpace'
import type { Period } from './common/Period'
import { SymbolDefaultPrecisionConstants, type SymbolInfo } from './common/SymbolInfo'

import Action from './common/Action'
import type { ActionType, ActionCallback } from './common/Action'
import { formatValue, formatTimestampByTemplate, formatBigNumber, formatThousands, formatFoldDecimal } from './common/utils/format'
import { getDefaultStyles, type Styles, type TooltipLegend } from './common/Styles'
import { isArray, isString, isValid, isNumber, isBoolean, merge } from './common/utils/typeChecks'
import { createId } from './common/utils/id'
import { binarySearchNearest } from './common/utils/number'
import { isTransparent } from './common/utils/color'
import { logWarn } from './common/utils/logger'
import { UpdateLevel } from './common/Updater'
import type { DataLoader, DataLoaderGetBarsParams, DataLoadMore, DataLoadType } from './common/DataLoader'

import type { Options, Formatter, ThousandsSeparator, DecimalFold, FormatDateType, FormatDateParams, FormatBigNumber, FormatExtendText, FormatExtendTextParams, ZoomAnchor, ZoomAnchorType } from './Options'

import type { IndicatorCalcContext, IndicatorOverride, IndicatorCreate, IndicatorFilter } from './component/Indicator'
import type IndicatorImp from './component/Indicator'
import { getIndicatorClass } from './extension/indicator/index'

import type OverlayImp from './component/Overlay'
import { type OverlayCreate, OVERLAY_ID_PREFIX, type OverlayFilter, type OverlayFigure, type OverlayOverride } from './component/Overlay'
import { getOverlayInnerClass } from './extension/overlay/index'

import { getStyles as getExtensionStyles } from './extension/styles/index'

import { PaneIdConstants } from './pane/types'

import type Chart from './Chart'

const BarSpaceLimitConstants = {
  MIN: 1,
  MAX: 50
}

type ScrollLimitRole = 'bar_count' | 'distance'

export interface ProgressOverlayInfo {
  paneId: string
  overlay: OverlayImp
  appointPaneFlag: boolean
}

export type EventOverlayInfoFigureType = 'none' | 'point' | 'other'

export interface EventOverlayInfo {
  paneId: string
  overlay: Nullable<OverlayImp>
  figureType: EventOverlayInfoFigureType
  figureIndex: number
  figure: Nullable<OverlayFigure>
}

type ProcessOverlayEventCallback = (overlay: OverlayImp, figure: Nullable<OverlayFigure>) => boolean

function createEmptyEventOverlayInfo (): EventOverlayInfo {
  return { paneId: '', overlay: null, figureType: 'none', figureIndex: -1, figure: null }
}

const DEFAULT_BAR_SPACE = 10

const DEFAULT_OFFSET_RIGHT_DISTANCE = 80

const BAR_GAP_RATIO = 0.2

/** Pause after scrolling before indicators that depend on the visible bars are calculated again. */
const VISIBLE_RANGE_CALC_DELAY = 200

/** Pause before more bars are requested again after a failed load. */
const LOAD_RETRY_DELAY = 3000

export const SCALE_MULTIPLIER = 10

export const DEFAULT_MIN_TIME_SPAN = 15 * 60 * 1000

export interface Store {
  setStyles: (value: string | DeepPartial<Styles>) => void
  getStyles: () => Styles
  setFormatter: (formatter: Partial<Formatter>) => void
  getFormatter: () => Formatter
  setLocale: (locale: string) => void
  getLocale: () => string
  setTimezone: (timezone: string) => void
  getTimezone: () => string
  setThousandsSeparator: (thousandsSeparator: Partial<ThousandsSeparator>) => void
  getThousandsSeparator: () => ThousandsSeparator
  setDecimalFold: (decimalFold: Partial<DecimalFold>) => void
  getDecimalFold: () => DecimalFold
  setSymbol: (symbol: PickPartial<SymbolInfo, 'pricePrecision' | 'volumePrecision'>) => void
  getSymbol: () => Nullable<SymbolInfo>
  setPeriod: (period: Period) => void
  getPeriod: () => Nullable<Period>
  getDataList: () => CandleData[]
  setOffsetRightDistance: (distance: number) => void
  getOffsetRightDistance: () => number
  setMaxOffsetLeftDistance: (distance: number) => void
  setMaxOffsetRightDistance: (distance: number) => void
  setLeftMinVisibleBarCount: (barCount: number) => void
  setRightMinVisibleBarCount: (barCount: number) => void
  setBarSpace: (space: number) => void
  getBarSpace: () => BarSpace
  getVisibleRange: () => VisibleRange
  setDataLoader: (dataLoader: DataLoader) => void
  overrideIndicator: (override: IndicatorCreate) => boolean
  removeIndicator: (filter?: IndicatorFilter) => boolean
  overrideOverlay: (override: Partial<OverlayCreate>) => boolean
  removeOverlay: (filter?: OverlayFilter) => boolean
  setZoomEnabled: (enabled: boolean) => void
  isZoomEnabled: () => boolean
  setZoomAnchor: (behavior: ZoomAnchor) => void
  getZoomAnchor: () => ZoomAnchor
  setScrollEnabled: (enabled: boolean) => void
  isScrollEnabled: () => boolean
  resetData: () => void
}

export default class StoreImp implements Store {
  /**
   * Internal chart
   */
  private readonly _chart: Chart

  /**
   * Styles
   */
  private readonly _styles = getDefaultStyles()

  /**
   * Custom api
   */
  private readonly _formatter = {
    formatDate: ({
      dateTimeFormat,
      timestamp,
      template
    }: FormatDateParams) => formatTimestampByTemplate(dateTimeFormat, timestamp, template),
    formatBigNumber,
    formatExtendText: (_: FormatExtendTextParams) => ''
  }

  /**
   * Inner formatter
   * @description Internal use only
   */
  private readonly _innerFormatter = {
    formatDate: (timestamp: number, template: string, type: FormatDateType) => this._formatter.formatDate({ dateTimeFormat: this._dateTimeFormat, timestamp, template, type }),
    formatBigNumber: (value: number | string) => this._formatter.formatBigNumber(value),
    formatExtendText: (params: FormatExtendTextParams) => this._formatter.formatExtendText(params)
  }

  /**
   * Locale
   */
  private _locale = 'en-US'

  /**
   * Thousands separator
   */
  private readonly _thousandsSeparator = {
    sign: ',',
    format: (value: string | number) => formatThousands(value, this._thousandsSeparator.sign)
  }

  /**
   * Decimal fold
   */
  private readonly _decimalFold = {
    threshold: 3,
    format: (value: string | number) => formatFoldDecimal(value, this._decimalFold.threshold)
  }

  /**
   * Symbol
   */
  private _symbol: Nullable<SymbolInfo> = null

  /**
   * Period
   */
  private _period: Nullable<Period> = null

  /**
   * Data source
   */
  private _dataList: CandleData[] = []

  /**
   * Load more data callback
   */
  private _dataLoader: Nullable<DataLoader> = null

  /**
   * Is loading data flag
   */
  private _loading = false

  /**
  * Whether there are forward and backward more flag
   */
  private readonly _dataLoadMore = { forward: false, backward: false }

  /**
     * Time format
     */
  private _dateTimeFormat: Intl.DateTimeFormat

  /**
   * Scale enabled flag
   */
  private _zoomEnabled = true

  /**
   * Zoom anchor point flag
   */
  private readonly _zoomAnchor: ZoomAnchor = {
    main: 'cursor',
    xAxis: 'cursor'
  }

  /**
   * Scroll enabled flag
   */
  private _scrollEnabled = true

  /**
   * Total space of drawing area
   */
  private _totalBarSpace = 0

  /**
   * Space occupied by a single piece of data
   */
  private _barSpace = DEFAULT_BAR_SPACE

  /**
   * The space of the draw bar
   */
  private _gapBarSpace: number

  /**
   * Distance from the last data to the right of the drawing area
   */
  private _offsetRightDistance = DEFAULT_OFFSET_RIGHT_DISTANCE

  /**
   * The number of bar calculated from the distance of the last data to the right of the drawing area
   */
  private _lastBarRightSideDiffBarCount: number

  /**
   * The number of bar to the right of the drawing area from the last data when scrolling starts
   */
  private _startLastBarRightSideDiffBarCount = 0

  /**
   * Scroll limit role
   */
  private _scrollLimitRole: ScrollLimitRole = 'bar_count'

  /**
   * Scroll to the leftmost and rightmost visible bar
   */
  private readonly _minVisibleBarCount = { left: 2, right: 2 }

  /**
   * Scroll to the leftmost and rightmost distance
   */
  private readonly _maxOffsetDistance = { left: 50, right: 50 }

  /**
   * Start and end points of visible area data index
   */
  private _visibleRange = getDefaultVisibleRange()

  /**
   * Visible data array
   */
  private _visibleRangeDataList: VisibleRangeData[] = []

  /**
   * Visible highest lowest price data
   */
  private _visibleRangeHighLowPrice = [
    { x: 0, price: Number.MIN_SAFE_INTEGER },
    { x: 0, price: Number.MAX_SAFE_INTEGER }
  ]

  /**
   * Crosshair info
   */
  private _crosshair: Crosshair = {}

  /**
   * Actions
   */
  private readonly _actions = new Map<ActionType, Action>()

  /**
   * Indicator
   */
  private readonly _indicators = new Map<string, IndicatorImp[]>()

  /**
   * Task scheduler
   */
  private readonly _taskScheduler: TaskScheduler

  /**
   * Batch-13: queueMicrotask debounce for _calcIndicator.
   * Accumulates indicator references across synchronous calls; a single
   * microtask drains the map and issues one TaskScheduler batch.
   */
  private readonly _pendingCalcMap = new Map<string, { ind: IndicatorImp; mode: 'full' | 'tail' }>()
  private _calcMicrotaskScheduled = false

  /**
   * Counts data resets. A load or subscription started under an older epoch
   * belongs to a previous symbol, period or loader and must not touch the data.
   */
  private _epoch = 0
  private _destroyed = false
  private _visibleRangeCalcTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * Batch-14: minimum data-list length that triggers requestIdleCallback
   * deferral of the indicator calc batch.  Below this threshold the calc
   * runs in the microtask directly (keeps live-tick latency sub-frame).
   */
  private static readonly _IDLE_CALC_THRESHOLD = 2000

  /**
   * Set to true when a data update requires a full layout (y-axis tick rebuild +
   * width measurement).  Tick-only updates (same bar, same timestamp) use a
   * lighter layout that skips those expensive steps to prevent canvas resize and
   * visible blinking.
   */
  private _fullLayoutNeeded = false

  /**
   * Ensure we run one post-data forced layout so axis text/ticks are built from
   * a fully measured pane state on initial load.
   */
  private _didInitialForcedLayout = false

  /**
   * Overlay
   */
  private readonly _overlays = new Map<string, OverlayImp[]>()

  /**
   * Overlay information in painting
   */
  private _progressOverlayInfo: Nullable<ProgressOverlayInfo> = null

  private _lastPriceMarkExtendTextUpdateTimers: Array<ReturnType<typeof setTimeout>> = []

  /**
   * Overlay information by the mouse pressed
   */
  private _pressedOverlayInfo: EventOverlayInfo = createEmptyEventOverlayInfo()

  /**
   * Overlay information by hover
   */
  private _hoverOverlayInfo: EventOverlayInfo = createEmptyEventOverlayInfo()

  /**
   * Overlay information by the mouse click
   */
  private _clickOverlayInfo: EventOverlayInfo = createEmptyEventOverlayInfo()

  constructor (chart: Chart, options?: Options) {
    this._chart = chart
    this._calcOptimalBarSpace()
    this._lastBarRightSideDiffBarCount = this._offsetRightDistance / this._barSpace
    const { styles, locale, timezone, formatter, thousandsSeparator, decimalFold, zoomAnchor } = options ?? {}
    if (isValid(styles)) {
      this.setStyles(styles)
    }
    if (isString(locale)) {
      this.setLocale(locale)
    }
    this.setTimezone(timezone ?? '')
    if (isValid(formatter)) {
      this.setFormatter(formatter)
    }
    if (isValid(thousandsSeparator)) {
      this.setThousandsSeparator(thousandsSeparator)
    }
    if (isValid(decimalFold)) {
      this.setDecimalFold(decimalFold)
    }

    if (isValid(zoomAnchor)) {
      this.setZoomAnchor(zoomAnchor)
    }

    this._taskScheduler = new TaskScheduler(late => {
      if (this._destroyed) return
      if (!this._didInitialForcedLayout && this._dataList.length > 0) {
        this._didInitialForcedLayout = true
        this._chart.layout({
          measureHeight: true,
          measureWidth: true,
          update: true,
          buildYAxisTick: true,
          forceBuildYAxisTick: true
        })
        return
      }

      // Consume the flag atomically (JS is single-threaded; no race risk here).
      // A full layout rebuilds y-axis ticks and remeasures panel widths — needed
      // when a new bar is added or on the initial load.
      // Tick-only updates (same bar, same timestamp) still rebuild Y-axis ticks
      // so the viewport auto-scrolls when the price hits the top/bottom edge.
      // YAxis.getAutoSize() rounds to 4 px so label-width fluctuations don't
      // trigger canvas resize (blink) even with buildYAxisTick enabled.
      const needsFull = this._fullLayoutNeeded || late
      this._fullLayoutNeeded = false
      if (needsFull) {
        this._chart.layout({
          measureHeight: true,
          measureWidth: true,
          update: true,
          buildYAxisTick: true,
          forceBuildYAxisTick: true
        })
      } else {
        this._chart.layout({ buildYAxisTick: true, cacheYAxisWidth: true, update: true })
      }
    })
  }

  setStyles (value: string | DeepPartial<Styles>): void {
    let styles: Nullable<DeepPartial<Styles>> = null
    if (isString(value)) {
      styles = getExtensionStyles(value)
    } else {
      styles = value
    }
    merge(this._styles, styles)
    // `candle.tooltip.custom` should override
    if (isArray(styles?.candle?.tooltip?.legend?.template)) {
      this._styles.candle.tooltip.legend.template = styles.candle.tooltip.legend.template as TooltipLegend[]
    }
    if (isValid(styles?.candle?.priceMark?.last?.extendTexts)) {
      this._clearLastPriceMarkExtendTextUpdateTimer()
      const intervals: number[] = []
      this._styles.candle.priceMark.last.extendTexts.forEach(item => {
        const updateInterval = item.updateInterval
        if (item.show && updateInterval > 0 && !intervals.includes(updateInterval)) {
          intervals.push(updateInterval)
          const timer = setInterval(() => {
            this._chart.updatePane(UpdateLevel.Main, PaneIdConstants.CANDLE)
          }, updateInterval)
          this._lastPriceMarkExtendTextUpdateTimers.push(timer)
        }
      })
    }
  }

  getStyles (): Styles { return this._styles }

  setFormatter (formatter: Partial<Formatter>): void {
    merge(this._formatter, formatter)
  }

  getFormatter (): Formatter { return this._formatter }

  getInnerFormatter (): {
    formatDate: (timestamp: number, template: string, type: FormatDateType) => string
    formatBigNumber: FormatBigNumber,
    formatExtendText: FormatExtendText
    } {
    return this._innerFormatter
  }

  setLocale (locale: string): void { this._locale = locale }

  getLocale (): string { return this._locale }

  setTimezone (timezone: string): void {
    if (
      !isValid(this._dateTimeFormat) ||
      (this.getTimezone() !== timezone)
    ) {
      const options: Intl.DateTimeFormatOptions = {
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }
      if (timezone.length > 0) {
        options.timeZone = timezone
      }
      let dateTimeFormat: Nullable<Intl.DateTimeFormat> = null
      try {
        dateTimeFormat = new Intl.DateTimeFormat('en', options)
      } catch (e) {
        logWarn('', '', 'Timezone is error!!!')
      }
      if (dateTimeFormat !== null) {
        this._dateTimeFormat = dateTimeFormat
      }
    }
  }

  getTimezone (): string { return this._dateTimeFormat.resolvedOptions().timeZone }

  getDateTimeFormat (): Intl.DateTimeFormat {
    return this._dateTimeFormat
  }

  setThousandsSeparator (thousandsSeparator: Partial<ThousandsSeparator>): void {
    merge(this._thousandsSeparator, thousandsSeparator)
  }

  getThousandsSeparator (): ThousandsSeparator { return this._thousandsSeparator }

  setDecimalFold (decimalFold: Partial<DecimalFold>): void { merge(this._decimalFold, decimalFold) }

  getDecimalFold (): DecimalFold { return this._decimalFold }

  setSymbol (symbol: PickPartial<SymbolInfo, 'pricePrecision' | 'volumePrecision'>): void {
    this.resetData(() => {
      // Fields carry over only between updates of the same symbol. Another
      // ticker has its own precision, exchange and so on.
      const prev = this._symbol?.ticker === symbol.ticker ? this._symbol : null
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- ignore
      // @ts-expect-error
      this._symbol = {
        ...prev,
        ...symbol,
        pricePrecision: symbol.pricePrecision ?? prev?.pricePrecision ?? SymbolDefaultPrecisionConstants.PRICE,
        volumePrecision: symbol.volumePrecision ?? prev?.volumePrecision ?? SymbolDefaultPrecisionConstants.VOLUME
      }
      this._synchronizeIndicatorSeriesPrecision()
    })
  }

  getSymbol (): Nullable<SymbolInfo> {
    return this._symbol
  }

  setPeriod (period: Period): void {
    this.resetData(() => {
      this._period = period
    })
  }

  getPeriod (): Nullable<Period> {
    return this._period
  }

  getDataList (): CandleData[] {
    return this._dataList
  }

  getVisibleRangeDataList (): VisibleRangeData[] {
    return this._visibleRangeDataList
  }

  getVisibleRangeHighLowPrice (): Array<{ price: number; x: number }> {
    return this._visibleRangeHighLowPrice
  }

  private _addData (
    data: CandleData | CandleData[],
    type: DataLoadType,
    more?: DataLoadMore
  ): void {
    let success = false
    let adjustFlag = false
    let dataLengthChange = 0
    if (isArray<CandleData>(data)) {
      const realMore = { backward: false, forward: false }
      if (isBoolean(more)) {
        realMore.backward = more
        realMore.forward = more
      } else {
        realMore.backward = more?.backward ?? false
        realMore.forward = more?.forward ?? false
      }
      dataLengthChange = data.length
      switch (type) {
        case 'init': {
          this._clearData()
          // Copied: live ticks are written into the last bar, and the loader may
          // hand the same array to another chart or keep it in a cache.
          this._dataList = data.map(item => ({ ...item }))
          this._dataLoadMore.backward = realMore.backward
          this._dataLoadMore.forward = realMore.forward
          this.setOffsetRightDistance(this._offsetRightDistance)
          adjustFlag = true
          break
        }
        case 'backward': {
          this._dataList = this._dataList.concat(data.map(item => ({ ...item })))
          this._dataLoadMore.backward = realMore.backward
          this._shiftRightSideBarCount(dataLengthChange)
          adjustFlag = dataLengthChange > 0
          break
        }
        case 'forward': {
          this._dataList = data.concat(this._dataList)
          this._dataLoadMore.forward = realMore.forward
          adjustFlag = dataLengthChange > 0
          break
        }
        default: {
          break
        }
      }
      success = true
    } else {
      const dataCount = this._dataList.length
      // Determine where individual data should be added
      const timestamp = data.timestamp
      const lastDataTimestamp = formatValue(this._dataList[dataCount - 1], 'timestamp', 0) as number
      if (timestamp > lastDataTimestamp) {
        this._dataList.push({ ...data })
        if (this._lastBarRightSideDiffBarCount < 0) {
          this._shiftRightSideBarCount(1)
        }
        dataLengthChange = 1
        success = true
        adjustFlag = true
      } else if (timestamp === lastDataTimestamp) {
        const prev = this._dataList[dataCount - 1]
        // Custom fields of the bar stay unless the tick brings new ones.
        Object.assign(prev, data)
        success = true
        adjustFlag = true
      }
    }
    if (success && adjustFlag) {
      // A "tick update" replaces the last bar in-place (same timestamp, no new bar).
      // These arrive up to 60 fps from the TickAnimator.  Using the full layout
      // (y-axis tick rebuild + width measurement) on every tick causes
      // YAxis.getAutoSize() to run, which may return a slightly different pixel
      // width as the price label text changes → canvas resize → visible blink.
      // Light layout skips those steps; the y-axis ticks are updated only when a
      // genuinely new bar is appended or on the initial / backward / forward loads.
      const isTickUpdate = type === 'update' && dataLengthChange === 0
      this._adjustVisibleRange()
      this.setCrosshair(this._crosshair, { notInvalidate: true })
      const filterIndicators = this.getIndicatorsByFilter({})
      if (filterIndicators.length > 0) {
        if (!isTickUpdate) {
          this._fullLayoutNeeded = true
        }
        this._calcIndicator(filterIndicators, isTickUpdate ? 'tail' : 'full')
      } else {
        if (isTickUpdate) {
          // Keep buildYAxisTick: true so the Y-axis range is recalculated on every tick
          // and the viewport auto-scrolls when the price hits the top/bottom edge.
          // YAxis.getAutoSize() now rounds to 4 px, so normal 1-3 px label fluctuations
          // no longer trigger a canvas resize (blink) even with buildYAxisTick enabled.
          this._chart.layout({ buildYAxisTick: true, cacheYAxisWidth: true, update: true })
        } else {
          this._chart.layout({
            measureWidth: true,
            update: true,
            buildYAxisTick: true,
            cacheYAxisWidth: type !== 'init'
          })
        }
      }
    }
  }

  /**
   * Keeps the same bars in view when `count` bars are added on the right. The
   * start position of a scroll in progress moves along, or the next scroll step
   * would undo the shift.
   */
  private _shiftRightSideBarCount (count: number): void {
    this._lastBarRightSideDiffBarCount -= count
    this._startLastBarRightSideDiffBarCount -= count
  }

  setDataLoader (dataLoader: DataLoader): void {
    this.resetData(() => {
      this._dataLoader = dataLoader
    })
  }

  private _calcOptimalBarSpace (): void {
    const specialBarSpace = 4
    const ratio = 1 - BAR_GAP_RATIO * Math.atan(Math.max(specialBarSpace, this._barSpace) - specialBarSpace) / (Math.PI * 0.5)
    let gapBarSpace = Math.min(Math.floor(this._barSpace * ratio), Math.floor(this._barSpace))
    if (gapBarSpace % 2 === 0 && gapBarSpace + 2 >= this._barSpace) {
      --gapBarSpace
    }
    this._gapBarSpace = Math.max(1, gapBarSpace)
  }

  private _adjustVisibleRange (): void {
    const totalBarCount = this._dataList.length
    const visibleBarCount = this._totalBarSpace / this._barSpace

    let leftMinVisibleBarCount = 0
    let rightMinVisibleBarCount = 0

    if (this._scrollLimitRole === 'distance') {
      leftMinVisibleBarCount = (this._totalBarSpace - this._maxOffsetDistance.right) / this._barSpace
      rightMinVisibleBarCount = (this._totalBarSpace - this._maxOffsetDistance.left) / this._barSpace
    } else {
      leftMinVisibleBarCount = this._minVisibleBarCount.left
      rightMinVisibleBarCount = this._minVisibleBarCount.right
    }

    leftMinVisibleBarCount = Math.max(0, leftMinVisibleBarCount)
    rightMinVisibleBarCount = Math.max(0, rightMinVisibleBarCount)

    const maxRightOffsetBarCount = visibleBarCount - Math.min(leftMinVisibleBarCount, totalBarCount)
    if (this._lastBarRightSideDiffBarCount > maxRightOffsetBarCount) {
      this._lastBarRightSideDiffBarCount = maxRightOffsetBarCount
    }

    const minRightOffsetBarCount = -totalBarCount + Math.min(rightMinVisibleBarCount, totalBarCount)
    if (this._lastBarRightSideDiffBarCount < minRightOffsetBarCount) {
      this._lastBarRightSideDiffBarCount = minRightOffsetBarCount
    }

    let to = Math.round(this._lastBarRightSideDiffBarCount + totalBarCount + 0.5)
    const realTo = to
    if (to > totalBarCount) {
      to = totalBarCount
    }
    let from = Math.round(to - visibleBarCount) - 1
    if (from < 0) {
      from = 0
    }
    const realFrom = this._lastBarRightSideDiffBarCount > 0 ? Math.round(totalBarCount + this._lastBarRightSideDiffBarCount - visibleBarCount) - 1 : from
    if (from !== this._visibleRange.from || to !== this._visibleRange.to) this._calcVisibleRangeIndicators()
    this._visibleRange = { from, to, realFrom, realTo }
    this.executeAction('onVisibleRangeChange', this._visibleRange)
    this._visibleRangeDataList = []
    this._visibleRangeHighLowPrice = [
      { x: 0, price: Number.MIN_SAFE_INTEGER },
      { x: 0, price: Number.MAX_SAFE_INTEGER }
    ]
    for (let i = realFrom; i < realTo; i++) {
      const candleDataAtIndex = this._dataList[i]
      const x = this.dataIndexToCoordinate(i)
      this._visibleRangeDataList.push({
        dataIndex: i,
        x,
        data: {
          prev: this._dataList[i - 1] ?? candleDataAtIndex,
          current: candleDataAtIndex,
          next: this._dataList[i + 1] ?? candleDataAtIndex
        }
      })
      if (isValid(candleDataAtIndex)) {
        if (this._visibleRangeHighLowPrice[0].price < candleDataAtIndex.high) {
          this._visibleRangeHighLowPrice[0].price = candleDataAtIndex.high
          this._visibleRangeHighLowPrice[0].x = x
        }
        if (this._visibleRangeHighLowPrice[1].price > candleDataAtIndex.low) {
          this._visibleRangeHighLowPrice[1].price = candleDataAtIndex.low
          this._visibleRangeHighLowPrice[1].x = x
        }
      }
    }
    // More processing and loading, more loading if there are callback methods and no data is being loaded
    if (from === 0) {
      if (this._dataLoadMore.forward) {
        this._processDataLoad('forward')
      }
    } else if (to === totalBarCount) {
      if (this._dataLoadMore.backward) {
        this._processDataLoad('backward')
      }
    }
  }

  private _processDataLoad (type: DataLoadType): void {
    if (!this._loading && isValid(this._dataLoader) && isValid(this._symbol) && isValid(this._period)) {
      this._loading = true
      const epoch = this._epoch
      const params: DataLoaderGetBarsParams = {
        type,
        symbol: this._symbol,
        period: this._period,
        timestamp: null,
        callback: (data: CandleData[], more?: DataLoadMore) => {
          if (epoch !== this._epoch) {
            return
          }
          this._loading = false
          this._addData(data, type, more)
          // Adding the data can run user code that switches the symbol.
          if (type === 'init' && epoch === this._epoch) {
            this._dataLoader?.subscribeBar?.({
              symbol: this._symbol!,
              period: this._period!,
              callback: (data: CandleData) => {
                if (epoch === this._epoch) {
                  this._addData(data, 'update')
                }
              }
            })
          }
        }
      }
      switch (type) {
        case 'backward': {
          params.timestamp = this._dataList[this._dataList.length - 1]?.timestamp ?? null
          break
        }
        case 'forward': {
          params.timestamp = this._dataList[0]?.timestamp ?? null
          break
        }
        default: {
          break
        }
      }
      try {
        Promise.resolve(this._dataLoader.getBars(params)).catch((error: unknown) => {
          this._processDataLoadError(error, type, epoch)
        })
      } catch (error) {
        this._processDataLoadError(error, type, epoch)
      }
    }
  }

  private _processDataLoadError (error: unknown, type: DataLoadType, epoch: number): void {
    console.error('[astroneum] The data loader failed to load bars:', error)
    if (epoch !== this._epoch || !this._loading) {
      return
    }
    if (type === 'init') {
      // Don't leave the bars of the previous symbol under the new name.
      this._loading = false
      this._addData([], 'init')
      return
    }
    // Every redraw at the edge of the data asks for more, so wait a little
    // before the next request gets through.
    setTimeout(() => {
      if (epoch === this._epoch) {
        this._loading = false
      }
    }, LOAD_RETRY_DELAY)
  }

  private _processDataUnsubscribe (): void {
    if (isValid(this._dataLoader) && isValid(this._symbol) && isValid(this._period)) {
      this._dataLoader.unsubscribeBar?.({
        symbol: this._symbol,
        period: this._period
      })
    }
  }

  resetData (fn?: () => void): void {
    this._processDataUnsubscribe()
    ++this._epoch
    fn?.()
    this._loading = false
    this._processDataLoad('init')
  }

  getBarSpace (): BarSpace {
    return {
      bar: this._barSpace,
      halfBar: this._barSpace / 2,
      gapBar: this._gapBarSpace,
      halfGapBar: Math.floor(this._gapBarSpace / 2)
    }
  }

  setBarSpace (barSpace: number, adjustBeforeFunc?: () => void): void {
    if (barSpace < BarSpaceLimitConstants.MIN || barSpace > BarSpaceLimitConstants.MAX || this._barSpace === barSpace) {
      return
    }
    this._barSpace = barSpace
    this._calcOptimalBarSpace()
    adjustBeforeFunc?.()
    this._adjustVisibleRange()
    this.setCrosshair(this._crosshair, { notInvalidate: true })
    this._chart.layout({
      measureWidth: true,
      update: true,
      buildYAxisTick: true,
      cacheYAxisWidth: true
    })
  }

  setTotalBarSpace (totalSpace: number): void {
    if (this._totalBarSpace !== totalSpace) {
      this._totalBarSpace = totalSpace
      this._adjustVisibleRange()
      this.setCrosshair(this._crosshair, { notInvalidate: true })
    }
  }

  setOffsetRightDistance (distance: number, isUpdate?: boolean): this {
    this._offsetRightDistance = this._scrollLimitRole === 'distance' ? Math.min(this._maxOffsetDistance.right, distance) : distance
    this._lastBarRightSideDiffBarCount = this._offsetRightDistance / this._barSpace
    if (isUpdate ?? false) {
      this._adjustVisibleRange()
      this.setCrosshair(this._crosshair, { notInvalidate: true })
      this._chart.layout({
        measureWidth: true,
        update: true,
        buildYAxisTick: true,
        cacheYAxisWidth: true
      })
    }
    return this
  }

  getInitialOffsetRightDistance (): number {
    return this._offsetRightDistance
  }

  getOffsetRightDistance (): number {
    return Math.max(0, this._lastBarRightSideDiffBarCount * this._barSpace)
  }

  getLastBarRightSideDiffBarCount (): number {
    return this._lastBarRightSideDiffBarCount
  }

  setLastBarRightSideDiffBarCount (barCount: number): void {
    this._lastBarRightSideDiffBarCount = barCount
  }

  setMaxOffsetLeftDistance (distance: number): void {
    this._scrollLimitRole = 'distance'
    this._maxOffsetDistance.left = distance
  }

  setMaxOffsetRightDistance (distance: number): void {
    this._scrollLimitRole = 'distance'
    this._maxOffsetDistance.right = distance
  }

  setLeftMinVisibleBarCount (barCount: number): void {
    this._scrollLimitRole = 'bar_count'
    this._minVisibleBarCount.left = barCount
  }

  setRightMinVisibleBarCount (barCount: number): void {
    this._scrollLimitRole = 'bar_count'
    this._minVisibleBarCount.right = barCount
  }

  getVisibleRange (): VisibleRange {
    return this._visibleRange
  }

  startScroll (): void {
    this._startLastBarRightSideDiffBarCount = this._lastBarRightSideDiffBarCount
  }

  scroll (distance: number): void {
    if (!this._scrollEnabled) {
      return
    }
    const distanceBarCount = distance / this._barSpace
    const prevLastBarRightSideDistance = this._lastBarRightSideDiffBarCount * this._barSpace
    this._lastBarRightSideDiffBarCount = this._startLastBarRightSideDiffBarCount - distanceBarCount
    this._adjustVisibleRange()
    this.setCrosshair(this._crosshair, { notInvalidate: true })
    this._chart.layout({
      measureWidth: true,
      update: true,
      buildYAxisTick: true,
      cacheYAxisWidth: true
    })
    const realDistance = Math.round(
      prevLastBarRightSideDistance - this._lastBarRightSideDiffBarCount * this._barSpace
    )
    if (realDistance !== 0) {
      this.executeAction('onScroll', { distance: realDistance })
    }
  }

  getDataByDataIndex (dataIndex: number): Nullable<CandleData> {
    return this._dataList[dataIndex] ?? null
  }

  coordinateToFloatIndex (x: number): number {
    const dataCount = this._dataList.length
    const deltaFromRight = (this._totalBarSpace - x) / this._barSpace
    const index = dataCount + this._lastBarRightSideDiffBarCount - deltaFromRight
    return Math.round(index * 1000000) / 1000000
  }

  dataIndexToTimestamp (dataIndex: number): Nullable<number> {
    const length = this._dataList.length
    if (length === 0) {
      return null
    }
    const data = this.getDataByDataIndex(dataIndex)
    if (isValid(data)) {
      return data.timestamp
    }
    if (isValid(this._period)) {
      const lastIndex = length - 1
      let referenceTimestamp: Nullable<number | null> = null
      let diff = 0
      if (dataIndex > lastIndex) {
        referenceTimestamp = this._dataList[lastIndex].timestamp
        diff = dataIndex - lastIndex
      } else if (dataIndex < 0) {
        referenceTimestamp = this._dataList[0].timestamp
        diff = dataIndex
      }
      if (isNumber(referenceTimestamp)) {
        const { timespan, multiplier } = this._period
        switch (timespan) {
          case 'second': {
            return referenceTimestamp + multiplier * 1000 * diff
          }
          case 'minute': {
            return referenceTimestamp + multiplier * 60 * 1000 * diff
          }
          case 'hour': {
            return referenceTimestamp + multiplier * 60 * 60 * 1000 * diff
          }
          case 'day': {
            return referenceTimestamp + multiplier * 24 * 60 * 60 * 1000 * diff
          }
          case 'week': {
            return referenceTimestamp + multiplier * 7 * 24 * 60 * 60 * 1000 * diff
          }
          case 'month': {
            const date = new Date(referenceTimestamp)
            const referenceDay = date.getDate()

            date.setDate(1)

            date.setMonth(date.getMonth() + multiplier * diff)
            const lastDayOfTargetMonth = new Date(
              date.getFullYear(),
              date.getMonth() + 1,
              0
            ).getDate()
            date.setDate(Math.min(referenceDay, lastDayOfTargetMonth))
            return date.getTime()
          }
          case 'year': {
            const date = new Date(referenceTimestamp)
            date.setFullYear(date.getFullYear() + multiplier * diff)
            return date.getTime()
          }
        }
      }
    }
    return null
  }

  timestampToDataIndex (timestamp: number): number {
    const length = this._dataList.length
    if (length === 0) {
      return 0
    }
    if (isValid(this._period)) {
      let referenceTimestamp: Nullable<number | null> = null
      let baseDataIndex = 0

      const lastIndex = length - 1
      const lastTimestamp = this._dataList[lastIndex].timestamp
      if (timestamp > lastTimestamp) {
        referenceTimestamp = lastTimestamp
        baseDataIndex = lastIndex
      }
      const firstTimestamp = this._dataList[0].timestamp
      if (timestamp < firstTimestamp) {
        referenceTimestamp = firstTimestamp
        baseDataIndex = 0
      }
      if (isNumber(referenceTimestamp)) {
        const { timespan, multiplier } = this._period
        switch (timespan) {
          case 'second': {
            return baseDataIndex + Math.floor((timestamp - referenceTimestamp) / (multiplier * 1000))
          }
          case 'minute': {
            return baseDataIndex + Math.floor((timestamp - referenceTimestamp) / (multiplier * 60 * 1000))
          }
          case 'hour': {
            return baseDataIndex + Math.floor((timestamp - referenceTimestamp) / (multiplier * 60 * 60 * 1000))
          }
          case 'day': {
            return baseDataIndex + Math.floor((timestamp - referenceTimestamp) / (multiplier * 24 * 60 * 60 * 1000))
          }
          case 'week': {
            return baseDataIndex + Math.floor((timestamp - referenceTimestamp) / (multiplier * 7 * 24 * 60 * 60 * 1000))
          }
          case 'month': {
            const referenceDate = new Date(referenceTimestamp)
            const currentDate = new Date(timestamp)
            const referenceYear = referenceDate.getFullYear()
            const currentYear = currentDate.getFullYear()
            const referenceMonth = referenceDate.getMonth()
            const currentMonth = currentDate.getMonth()
            return baseDataIndex + Math.floor(((currentYear - referenceYear) * 12 + (currentMonth - referenceMonth)) / multiplier)
          }
          case 'year': {
            const referenceYear = new Date(referenceTimestamp).getFullYear()
            const currentYear = new Date(timestamp).getFullYear()
            return baseDataIndex + Math.floor((currentYear - referenceYear) / multiplier)
          }
        }
      }
    }
    return binarySearchNearest(this._dataList, 'timestamp', timestamp)
  }

  dataIndexToCoordinate (dataIndex: number): number {
    const dataCount = this._dataList.length
    const deltaFromRight = dataCount + this._lastBarRightSideDiffBarCount - dataIndex
    return Math.floor(this._totalBarSpace - (deltaFromRight - 0.5) * this._barSpace + 0.5)
  }

  coordinateToDataIndex (x: number): number {
    return Math.ceil(this.coordinateToFloatIndex(x)) - 1
  }

  zoom (scale: number, coordinate: Nullable<Partial<Coordinate>>, position: 'main' | 'xAxis'): void {
    if (!this._zoomEnabled) {
      return
    }
    const zoomCoordinate: Partial<Coordinate> = coordinate ?? { x: this._crosshair.x ?? this._totalBarSpace / 2 }

    if (position === 'xAxis') {
      if (this._zoomAnchor.xAxis === 'last_bar') {
        zoomCoordinate.x = this.dataIndexToCoordinate(this._dataList.length - 1)
      }
    } else {
      if (this._zoomAnchor.main === 'last_bar') {
        zoomCoordinate.x = this.dataIndexToCoordinate(this._dataList.length - 1)
      }
    }
    const x = zoomCoordinate.x!
    const floatIndex = this.coordinateToFloatIndex(x)
    const prevBarSpace = this._barSpace
    const barSpace = this._barSpace + scale * (this._barSpace / SCALE_MULTIPLIER)
    this.setBarSpace(barSpace, () => {
      this._lastBarRightSideDiffBarCount += (floatIndex - this.coordinateToFloatIndex(x))
    })
    const realScale = this._barSpace / prevBarSpace
    if (realScale !== 1) {
      this.executeAction('onZoom', { scale: realScale })
    }
  }

  setZoomEnabled (enabled: boolean): void {
    this._zoomEnabled = enabled
  }

  isZoomEnabled (): boolean {
    return this._zoomEnabled
  }

  setZoomAnchor (anchor: ZoomAnchorType | Partial<ZoomAnchor>): void {
    if (isString(anchor)) {
      this._zoomAnchor.main = anchor
      this._zoomAnchor.xAxis = anchor
    } else {
      if (isString(anchor.main)) {
        this._zoomAnchor.main = anchor.main
      }
      if (isString(anchor.xAxis)) {
        this._zoomAnchor.xAxis = anchor.xAxis
      }
    }
  }

  getZoomAnchor (): ZoomAnchor {
    return { ...this._zoomAnchor }
  }

  setScrollEnabled (enabled: boolean): void {
    this._scrollEnabled = enabled
  }

  isScrollEnabled (): boolean {
    return this._scrollEnabled
  }

  setCrosshair (
    crosshair?: Nullable<Crosshair>,
    options?: { notInvalidate?: boolean, notExecuteAction?: boolean, forceInvalidate?: boolean }
  ): void {
    const { notInvalidate, notExecuteAction, forceInvalidate } = options ?? {}
    const nextCrosshair = crosshair ?? {}
    let realDataIndex = 0
    let dataIndex = 0
    if (isNumber(nextCrosshair.x)) {
      realDataIndex = this.coordinateToDataIndex(nextCrosshair.x)
      if (realDataIndex < 0) {
        dataIndex = 0
      } else if (realDataIndex > this._dataList.length - 1) {
        dataIndex = this._dataList.length - 1
      } else {
        dataIndex = realDataIndex
      }
    } else {
      realDataIndex = this._dataList.length - 1
      dataIndex = realDataIndex
    }
    const candleDataAtCrosshair: Nullable<CandleData> = this._dataList[dataIndex]
    const realX = this.dataIndexToCoordinate(realDataIndex)
    const prevCrosshair = { x: this._crosshair.x, y: this._crosshair.y, paneId: this._crosshair.paneId }
    this._crosshair = {
      ...nextCrosshair,
      realX,
      candleData: candleDataAtCrosshair,
      realDataIndex,
      dataIndex,
      timestamp: this.dataIndexToTimestamp(realDataIndex) ?? undefined
    }
    if (
      prevCrosshair.x !== nextCrosshair.x ||
      prevCrosshair.y !== nextCrosshair.y ||
      prevCrosshair.paneId !== nextCrosshair.paneId ||
      (forceInvalidate ?? false)
    ) {
      if (!(notExecuteAction ?? false) && this.hasAction('onCrosshairChange')) {
        if (isString(this._crosshair.paneId)) {
          if (isValid(candleDataAtCrosshair)) {
            this.executeAction('onCrosshairChange', this._crosshair)
          }
        } else if (isString(prevCrosshair.paneId)) {
          // An empty crosshair tells the subscribers that the pointer has left.
          this.executeAction('onCrosshairChange', {})
        }
      }
      if (!(notInvalidate ?? false)) {
        this._chart.updatePane(UpdateLevel.Overlay)
      }
    }
  }

  getCrosshair (): Crosshair {
    return this._crosshair
  }

  executeAction (type: ActionType, data?: unknown): void {
    this._actions.get(type)?.execute(data)
  }

  subscribeAction (type: ActionType, callback: ActionCallback): void {
    if (!this._actions.has(type)) {
      this._actions.set(type, new Action())
    }
    this._actions.get(type)?.subscribe(callback)
  }

  unsubscribeAction (type: ActionType, callback?: ActionCallback): void {
    const action = this._actions.get(type)
    if (isValid(action)) {
      action.unsubscribe(callback)
      if (action.isEmpty()) {
        this._actions.delete(type)
      }
    }
  }

  hasAction (type: ActionType): boolean {
    const action = this._actions.get(type)
    return isValid(action) && !action.isEmpty()
  }

  private _sortIndicators (paneId?: string): void {
    if (isString(paneId)) {
      this._indicators.get(paneId)?.sort((leftIndicator, rightIndicator) => leftIndicator.zLevel - rightIndicator.zLevel)
    } else {
      this._indicators.forEach(paneIndicators => {
        paneIndicators.sort((leftIndicator, rightIndicator) => leftIndicator.zLevel - rightIndicator.zLevel)
      })
    }
  }

  private _calcIndicator (data: IndicatorImp | IndicatorImp[], updateMode: 'full' | 'tail' = 'full'): void {
    const indicators: IndicatorImp[] = ([] as IndicatorImp[]).concat(data)
    if (indicators.length === 0) return

    // Batch-13: accumulate into the pending map (last write per ID wins,
    // ensuring the most recent indicator instance is used).
    // 'full' mode cannot be downgraded to 'tail' once queued.
    indicators.forEach(ind => {
      const existing = this._pendingCalcMap.get(ind.id)
      if (existing === undefined || updateMode === 'full') {
        this._pendingCalcMap.set(ind.id, { ind, mode: updateMode })
      }
    })

    if (this._calcMicrotaskScheduled) return
    this._calcMicrotaskScheduled = true

    queueMicrotask(() => {
      this._calcMicrotaskScheduled = false
      if (this._destroyed || this._pendingCalcMap.size === 0) return

      const tasks: Record<string, Promise<unknown>> = {}
      const context: IndicatorCalcContext = {
        symbol: this._symbol,
        period: this._period,
        requestBars: this._dataLoader?.requestBars,
        visibleBars: () => this._visibleRange.to > this._visibleRange.from ? { from: this._visibleRange.from, to: this._visibleRange.to - 1 } : null,
        colors: () => this._getColors()
      }
      this._pendingCalcMap.forEach((entry, id) => {
        tasks[id] = entry.ind.calcImp(this._dataList, entry.mode, context)
      })
      this._pendingCalcMap.clear()

      // P5-A: Use scheduler.postTask with 'background' priority when available.
      // This yields to user-visible work (paints, input) before running indicator maths.
      // Falls back to requestIdleCallback / setTimeout for broader compatibility.
      type TaskSchedulerAPI = { postTask: (fn: () => void, opts: { priority: string }) => void }
      const sched = (globalThis as unknown as { scheduler?: TaskSchedulerAPI }).scheduler
      const runTasks = (): void => { this._taskScheduler.add(tasks) }

      if (sched !== undefined) {
        sched.postTask(runTasks, { priority: 'background' })
      } else if (this._dataList.length >= StoreImp._IDLE_CALC_THRESHOLD && typeof requestIdleCallback === 'function') {
        requestIdleCallback(runTasks)
      } else if (this._dataList.length >= StoreImp._IDLE_CALC_THRESHOLD) {
        setTimeout(runTasks, 0)
      } else {
        runTasks()
      }
    })
  }

  /** Calculates the indicators that depend on which bars are in view, once scrolling pauses. */
  private _calcVisibleRangeIndicators (): void {
    const followers = (): IndicatorImp[] => this.getIndicatorsByFilter({}).filter(indicator => indicator.followsVisibleRange)
    clearTimeout(this._visibleRangeCalcTimer)
    if (followers().length > 0) {
      this._visibleRangeCalcTimer = setTimeout(() => { this._calcIndicator(followers()) }, VISIBLE_RANGE_CALC_DELAY)
    }
  }

  /** Colors of the chart, which can come from the page around it. */
  private _getColors (): { background: string, text: string } {
    let background = '#FFFFFF'
    for (let dom = this._chart.getDom(); dom !== null; dom = dom.parentElement) {
      const color = getComputedStyle(dom).backgroundColor
      if (color !== '' && !isTransparent(color)) {
        background = color
        break
      }
    }
    return { background, text: this._styles.yAxis.tickText.color }
  }

  addIndicator (create: PickRequired<IndicatorCreate, 'id' | 'name'>, paneId: string, isStack: boolean): boolean {
    const { name } = create
    const filterIndicators = this.getIndicatorsByFilter(create)
    if (filterIndicators.length > 0) {
      return false
    }
    let paneIndicators = this.getIndicatorsByPaneId(paneId)
    const IndicatorClazz = getIndicatorClass(name)!
    const indicator = new IndicatorClazz()

    this._synchronizeIndicatorSeriesPrecision(indicator)
    indicator.paneId = paneId
    indicator.override(create)
    if (!isStack) {
      this.removeIndicator({ paneId })
      paneIndicators = []
    }
    paneIndicators.push(indicator)
    this._indicators.set(paneId, paneIndicators)
    this._sortIndicators(paneId)
    this._calcIndicator(indicator)
    return true
  }

  getIndicatorsByPaneId (paneId: string): IndicatorImp[] {
    return this._indicators.get(paneId) ?? []
  }

  getIndicatorsByFilter (filter: IndicatorFilter): IndicatorImp[] {
    const { paneId, name, id } = filter
    const match: ((overlay: IndicatorImp) => boolean) = indicator => {
      if (isValid(id)) {
        return indicator.id === id
      }
      return !isValid(name) || indicator.name === name
    }
    let indicators: IndicatorImp[] = []
    if (isValid(paneId)) {
      indicators = indicators.concat(this.getIndicatorsByPaneId(paneId).filter(match))
    } else {
      this._indicators.forEach(paneIndicators => {
        indicators = indicators.concat(paneIndicators.filter(match))
      })
    }
    return indicators
  }

  removeIndicator (filter: IndicatorFilter): boolean {
    let removed = false
    const filterIndicators = this.getIndicatorsByFilter(filter)
    filterIndicators.forEach(indicator => {
      const paneIndicators = this.getIndicatorsByPaneId(indicator.paneId)
      const index = paneIndicators.findIndex(ins => ins.id === indicator.id)
      if (index > -1) {
        paneIndicators.splice(index, 1)
        removed = true
      }
      if (paneIndicators.length === 0) {
        this._indicators.delete(indicator.paneId)
      }
    })
    return removed
  }

  hasIndicators (paneId: string): boolean {
    return this._indicators.has(paneId)
  }

  private _synchronizeIndicatorSeriesPrecision (indicator?: IndicatorImp): void {
    if (isValid(this._symbol)) {
      const {
        pricePrecision = SymbolDefaultPrecisionConstants.PRICE,
        volumePrecision = SymbolDefaultPrecisionConstants.VOLUME
      } = this._symbol
      const synchronize: ((indicator: IndicatorImp) => void) = indicator => {
        switch (indicator.series) {
          case 'price': {
            indicator.setSeriesPrecision(pricePrecision)
            break
          }
          case 'volume': {
            indicator.setSeriesPrecision(volumePrecision)
            break
          }
          default: { break }
        }
      }

      if (isValid(indicator)) {
        synchronize(indicator)
      } else {
        this._indicators.forEach(paneIndicators => {
          paneIndicators.forEach(indicator => {
            synchronize(indicator)
          })
        })
      }
    }
  }

  overrideIndicator (override: IndicatorOverride): boolean {
    let updateFlag = false
    let calcFlag = false
    let sortFlag = false
    const filterIndicators = this.getIndicatorsByFilter(override)
    filterIndicators.forEach(indicator => {
      indicator.override(override)
      const { calc, draw, sort } = indicator.shouldUpdateImp()
      if (sort) {
        sortFlag = true
      }
      if (calc) {
        calcFlag = true
        this._calcIndicator(indicator)
      } else {
        if (draw) {
          updateFlag = true
        }
      }
    })

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- ignore
    if (sortFlag) {
      this._sortIndicators()
    }
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- ignore
    if (updateFlag) {
      this._chart.layout({ update: true })
    }
    return updateFlag || calcFlag
  }

  getOverlaysByFilter (filter: OverlayFilter): OverlayImp[] {
    const { id, groupId, paneId, name } = filter
    const match: ((overlay: OverlayImp) => boolean) = overlay => {
      if (isValid(id)) {
        return overlay.id === id
      } else {
        if (isValid(groupId)) {
          return overlay.groupId === groupId && (!isValid(name) || overlay.name === name)
        }
      }
      return !isValid(name) || overlay.name === name
    }

    let overlays: OverlayImp[] = []
    if (isValid(paneId)) {
      overlays = overlays.concat(this.getOverlaysByPaneId(paneId).filter(match))
    } else {
      this._overlays.forEach(paneOverlays => {
        overlays = overlays.concat(paneOverlays.filter(match))
      })
    }
    if (this._progressOverlayInfo !== null) {
      const { overlay, paneId: progressPaneId } = this._progressOverlayInfo
      if (match(overlay) && (isValid(id) || !isValid(paneId) || progressPaneId === paneId)) {
        overlays.push(overlay)
      }
    }
    return overlays
  }

  getOverlaysByPaneId (paneId?: string): OverlayImp[] {
    if (!isString(paneId)) {
      let overlays: OverlayImp[] = []
      this._overlays.forEach(paneOverlays => {
        overlays = overlays.concat(paneOverlays)
      })
      return overlays
    }
    return this._overlays.get(paneId) ?? []
  }

  private _sortOverlays (paneId?: string): void {
    if (isString(paneId)) {
      this._overlays.get(paneId)?.sort((leftOverlay, rightOverlay) => leftOverlay.zLevel - rightOverlay.zLevel)
    } else {
      this._overlays.forEach(paneOverlays => {
        paneOverlays.sort((leftOverlay, rightOverlay) => leftOverlay.zLevel - rightOverlay.zLevel)
      })
    }
  }

  addOverlays (overlayCreates: OverlayCreate[], appointPaneFlags: boolean[]): Array<Nullable<string>> {
    const updatePaneIds: string[] = []
    const createdOverlayIds = overlayCreates.map((create, index) => {
      if (isValid(create.id)) {
        let findOverlay: Nullable<OverlayImp> = null
        for (const item of this._overlays) {
          const overlays = item[1]
          const overlay = overlays.find(o => o.id === create.id)
          if (isValid(overlay)) {
            findOverlay = overlay
            break
          }
        }
        if (isValid(findOverlay)) {
          return create.id
        }
      }
      const OverlayClazz = getOverlayInnerClass(create.name)
      if (isValid(OverlayClazz)) {
        const overlayId = create.id ?? createId(OVERLAY_ID_PREFIX)
        const overlay = new OverlayClazz()
        const paneId = create.paneId ?? PaneIdConstants.CANDLE
        create.id = overlayId
        create.groupId ??= overlayId
        const zLevel = this.getOverlaysByPaneId(paneId).length
        create.zLevel ??= zLevel
        overlay.override(create)
        if (!updatePaneIds.includes(paneId)) {
          updatePaneIds.push(paneId)
        }
        if (overlay.isDrawing()) {
          this._progressOverlayInfo = { paneId, overlay, appointPaneFlag: appointPaneFlags[index] }
        } else {
          if (!this._overlays.has(paneId)) {
            this._overlays.set(paneId, [])
          }
          this._overlays.get(paneId)?.push(overlay)
        }
        if (overlay.isStart()) {
          overlay.onDrawStart?.(({ overlay, chart: this._chart }))
        }
        return overlayId
      }
      return null
    })
    if (updatePaneIds.length > 0) {
      this._sortOverlays()
      updatePaneIds.forEach(paneId => {
        this._chart.updatePane(UpdateLevel.Overlay, paneId)
      })
      this._chart.updatePane(UpdateLevel.Overlay, PaneIdConstants.X_AXIS)
    }
    return createdOverlayIds
  }

  getProgressOverlayInfo (): Nullable<ProgressOverlayInfo> {
    return this._progressOverlayInfo
  }

  progressOverlayComplete (): void {
    if (this._progressOverlayInfo !== null) {
      const { overlay, paneId } = this._progressOverlayInfo
      if (!overlay.isDrawing()) {
        if (!this._overlays.has(paneId)) {
          this._overlays.set(paneId, [])
        }
        this._overlays.get(paneId)?.push(overlay)
        this._sortOverlays(paneId)
        this._progressOverlayInfo = null
      }
    }
  }

  updateProgressOverlayInfo (paneId: string, appointPaneFlag?: boolean): void {
    if (this._progressOverlayInfo !== null) {
      if (isBoolean(appointPaneFlag) && appointPaneFlag) {
        this._progressOverlayInfo.appointPaneFlag = appointPaneFlag
      }
      this._progressOverlayInfo.paneId = paneId
      this._progressOverlayInfo.overlay.override({ paneId })
    }
  }

  overrideOverlay (override: OverlayOverride): boolean {
    let sortFlag = false
    const updatePaneIds: string[] = []
    const filterOverlays = this.getOverlaysByFilter(override)
    filterOverlays.forEach(overlay => {
      overlay.override(override)
      const { sort, draw } = overlay.shouldUpdate()
      if (sort) {
        sortFlag = true
      }
      if (sort || draw) {
        if (!updatePaneIds.includes(overlay.paneId)) {
          updatePaneIds.push(overlay.paneId)
        }
      }
    })

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- ignore
    if (sortFlag) {
      this._sortOverlays()
    }
    if (updatePaneIds.length > 0) {
      updatePaneIds.forEach(paneId => {
        this._chart.updatePane(UpdateLevel.Overlay, paneId)
      })
      this._chart.updatePane(UpdateLevel.Overlay, PaneIdConstants.X_AXIS)
      return true
    }
    return false
  }

  removeOverlay (filter: OverlayFilter): boolean {
    const updatePaneIds: string[] = []
    const filterOverlays = this.getOverlaysByFilter(filter)
    filterOverlays.forEach(overlay => {
      const paneId = overlay.paneId
      const paneOverlays = this.getOverlaysByPaneId(overlay.paneId)
      overlay.onRemoved?.({ overlay, chart: this._chart })
      if (!updatePaneIds.includes(paneId)) {
        updatePaneIds.push(paneId)
      }
      if (overlay.isDrawing()) {
        this._progressOverlayInfo = null
      } else {
        const index = paneOverlays.findIndex(o => o.id === overlay.id)
        if (index > -1) {
          paneOverlays.splice(index, 1)
        }
      }
      if (paneOverlays.length === 0) {
        this._overlays.delete(paneId)
      }
      if (this._hoverOverlayInfo.overlay === overlay) {
        this._hoverOverlayInfo = createEmptyEventOverlayInfo()
      }
      if (this._clickOverlayInfo.overlay === overlay) {
        this._clickOverlayInfo = createEmptyEventOverlayInfo()
      }
    })
    if (updatePaneIds.length > 0) {
      updatePaneIds.forEach(paneId => {
        this._chart.updatePane(UpdateLevel.Overlay, paneId)
      })
      this._chart.updatePane(UpdateLevel.Overlay, PaneIdConstants.X_AXIS)
      return true
    }
    return false
  }

  setPressedOverlayInfo (info: EventOverlayInfo): void {
    this._pressedOverlayInfo = info
  }

  getPressedOverlayInfo (): EventOverlayInfo {
    return this._pressedOverlayInfo
  }

  setHoverOverlayInfo (
    info: EventOverlayInfo,
    processOnMouseEnterEvent: ProcessOverlayEventCallback,
    processOnMouseLeaveEvent: ProcessOverlayEventCallback
  ): void {
    const { overlay, figureType, figureIndex, figure } = this._hoverOverlayInfo
    const infoOverlay = info.overlay
    if (
      overlay?.id !== infoOverlay?.id ||
      figureType !== info.figureType ||
      figureIndex !== info.figureIndex
    ) {
      this._hoverOverlayInfo = info
      if (overlay?.id !== infoOverlay?.id) {
        let ignoreUpdateFlag = false
        let sortFlag = false
        if (overlay !== null) {
          overlay.override({ zLevel: overlay.getPrevZLevel() })
          sortFlag = true
          if (processOnMouseLeaveEvent(overlay, figure)) {
            ignoreUpdateFlag = true
          }
        }

        if (infoOverlay !== null) {
          infoOverlay.setPrevZLevel(infoOverlay.zLevel)
          infoOverlay.override({ zLevel: Number.MAX_SAFE_INTEGER })
          sortFlag = true
          if (processOnMouseEnterEvent(infoOverlay, info.figure)) {
            ignoreUpdateFlag = true
          }
        }
        if (sortFlag) {
          this._sortOverlays()
        }
        if (!ignoreUpdateFlag) {
          this._chart.updatePane(UpdateLevel.Overlay)
        }
      }
    }
  }

  getHoverOverlayInfo (): EventOverlayInfo {
    return this._hoverOverlayInfo
  }

  setClickOverlayInfo (
    info: EventOverlayInfo,
    processOnSelectedEvent: ProcessOverlayEventCallback,
    processOnDeselectedEvent: ProcessOverlayEventCallback
  ): void {
    const { paneId, overlay, figureType, figure, figureIndex } = this._clickOverlayInfo
    const infoOverlay = info.overlay
    if (overlay?.id !== infoOverlay?.id || figureType !== info.figureType || figureIndex !== info.figureIndex) {
      this._clickOverlayInfo = info
      if (overlay?.id !== infoOverlay?.id) {
        if (isValid(overlay)) {
          processOnDeselectedEvent(overlay, figure)
        }
        if (isValid(infoOverlay)) {
          processOnSelectedEvent(infoOverlay, info.figure)
        }
        this._chart.updatePane(UpdateLevel.Overlay, info.paneId)
        if (paneId !== info.paneId) {
          this._chart.updatePane(UpdateLevel.Overlay, paneId)
        }
        this._chart.updatePane(UpdateLevel.Overlay, PaneIdConstants.X_AXIS)
      }
    }
  }

  getClickOverlayInfo (): EventOverlayInfo {
    return this._clickOverlayInfo
  }

  isOverlayEmpty (): boolean {
    return this._overlays.size === 0 && this._progressOverlayInfo === null
  }

  isOverlayDrawing (): boolean {
    return this._progressOverlayInfo?.overlay.isDrawing() ?? false
  }

  private _clearLastPriceMarkExtendTextUpdateTimer (): void {
    this._lastPriceMarkExtendTextUpdateTimers.forEach(timer => {
      clearInterval(timer)
    })
    this._lastPriceMarkExtendTextUpdateTimers = []
  }

  private _clearData (): void {
    this._dataLoadMore.backward = false
    this._dataLoadMore.forward = false
    this._loading = false
    this._dataList = []
    this._visibleRangeDataList = []
    this._visibleRangeHighLowPrice = [
      { x: 0, price: Number.MIN_SAFE_INTEGER },
      { x: 0, price: Number.MAX_SAFE_INTEGER }
    ]
    this._visibleRange = getDefaultVisibleRange()
    this._crosshair = {}
  }

  getChart (): Chart {
    return this._chart
  }

  destroy (): void {
    // The loader outlives the chart; without this it keeps its live feed open.
    this._processDataUnsubscribe()
    this._destroyed = true
    ++this._epoch
    this._pendingCalcMap.clear()
    clearTimeout(this._visibleRangeCalcTimer)
    this._clearData()
    this._clearLastPriceMarkExtendTextUpdateTimer()
    this._taskScheduler.clear()
    this._overlays.clear()
    this._indicators.clear()
    this._actions.clear()
  }
}
