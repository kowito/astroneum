import { startTransition, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react'

import { useClockTick, useKeyboardShortcuts } from './hooks'


import logoSvgRaw from '@/assets/logo.svg'

import { init, dispose, utils } from '@/engine'
import { getStyles as getThemeStyles } from '@/engine/extension/styles/index'

import type { Nullable, Chart, Styles, DeepPartial, Coordinate, OverlayCreate, OverlayMode, PaneOptions, TooltipFeatureStyle, IndicatorDef, CandleData } from '@/types'

import { deepEqual, deepSet, deepClone } from '@/utils'

import { type SelectDataSourceItem, Loading } from '@/component'

import {
  PeriodBar, DrawingBar, IndicatorModal, TimezoneModal, SettingModal,
  ScreenshotModal, IndicatorSettingModal, SymbolSearchModal,
  AlertModal, ScriptEditorModal, ScriptSettingModal, ScriptReportModal
} from '@/widget'

import DrawingSnapper from './DrawingSnapper'
import { createChartDataLoader } from './chartDataLoader'
import { captureDrawing, getDrawings, restoreDrawing } from './overlayState'
import { showScriptHints } from './scriptHints'
import { mountChartPlugins } from '@/plugin'
import { loadedScripts } from '@/scripting/loaded'
import type { PineInput } from '@/scripting/pine'

import { useLoadedLocale } from '@/i18n/useLoadedLocale'

import { type Period, type AstroneumOptions, type AstroneumHandle, type SerializedChartState } from '@/types'

import { useChartStore } from '@/store/chartStore'
import { useIndicatorStore } from '@/store/indicatorStore'
import { useUIStore, EMPTY_INDICATOR_SETTING, type LineStyleEntry } from '@/store/uiStore'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
type SystemTheme = 'dark' | 'light'

function getSystemTheme(): SystemTheme {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** The server cannot know the theme, and the first render in the browser has to match what it sent. */
const getServerTheme = (): SystemTheme => 'light'
const subscribeToNothing = () => () => { }

function createLogoNode(): Node {
  const div = document.createElement('div')
  div.innerHTML = logoSvgRaw
  const svg = div.firstElementChild as SVGElement
  svg.classList.add('logo')
  return svg
}

const DEFAULT_PERIODS: Period[] = [
  { multiplier: 1, timespan: 'minute', text: '1m' },
  { multiplier: 5, timespan: 'minute', text: '5m' },
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 1, timespan: 'hour', text: '1H' },
  { multiplier: 2, timespan: 'hour', text: '2H' },
  { multiplier: 4, timespan: 'hour', text: '4H' },
  { multiplier: 1, timespan: 'day', text: 'D' },
  { multiplier: 1, timespan: 'week', text: 'W' },
  { multiplier: 1, timespan: 'month', text: 'M' },
  { multiplier: 1, timespan: 'year', text: 'Y' }
]

const DEFAULT_MAIN_INDICATORS = [{ name: 'EMA', calcParams: [7, 25, 99] }]

// ---------------------------------------------------------------------------
// Local component-scoped types
// ---------------------------------------------------------------------------
interface IndicatorTooltipFeatureClickData {
  paneId: string
  indicator: { name: string; visible: boolean }
  feature: { id: string }
}

/** What the engine reports with onCrosshairChange; empty when the pointer has left the chart. */
type Crosshair = Partial<Coordinate> & { paneId?: string; timestamp?: number; candleData?: CandleData }

export type AstroneumChartProps = AstroneumOptions

function makeTooltipFeatures(color: string): TooltipFeatureStyle[] {
  const base: Omit<TooltipFeatureStyle, 'id' | 'marginLeft' | 'content'> = {
    position: 'middle',
    marginTop: 3,
    marginRight: 0,
    marginBottom: 3,
    paddingLeft: 0,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    size: 14,
    color,
    activeColor: color,
    backgroundColor: 'transparent',
    activeBackgroundColor: 'rgba(22, 119, 255, 0.15)',
    borderRadius: 2,
    type: 'icon_font'
  }
  const makeFeature = (id: string, code: string, marginLeft: number): TooltipFeatureStyle => ({
    ...base, id, marginLeft, content: { family: 'astroneum-icons', code }
  })
  return [
    makeFeature('visible', '\ue903', 8),
    makeFeature('invisible', '\ue901', 8),
    makeFeature('setting', '\ue902', 6),
    makeFeature('close', '\ue900', 6)
  ]
}

const makeTooltipStyles = (color: string) => ({ indicator: { tooltip: { features: makeTooltipFeatures(color) } } })

/** The icons of each theme, which the engine has no styles for. */
const TOOLTIP_STYLES: Record<string, ReturnType<typeof makeTooltipStyles> | undefined> = {
  light: makeTooltipStyles('#76808F'),
  dark: makeTooltipStyles('#929AA5'),
  'high-contrast': makeTooltipStyles('#FFFFFF')
}

/** Opens the results of a strategy: three columns. */
const REPORT_FEATURE: Partial<TooltipFeatureStyle> = {
  id: 'report', type: 'path', content: { style: 'stroke', lineWidth: 2, path: 'M2.5 12V7M7.5 12V1M12.5 12V4' }
}

/** The engine's name of the axis for each price scale. */
const PRICE_AXIS_NAMES = { linear: 'normal', log: 'logarithm', percent: 'percentage' } as const

/** The settings dialog calls the logarithmic axis 'log'. */
const AXIS_NAME_OF_SETTING: Record<string, string> = { log: 'logarithm' }

/**
 * Applies a prop when its value changes. Parents often pass object literals, so
 * a new object with the same content must not undo what the user has chosen on
 * the chart in the meantime.
 */
function usePropSync<T>(value: T | undefined, apply: (value: T) => void): void {
  const appliedRef = useRef(value)
  useEffect(() => {
    if (value === undefined || deepEqual(appliedRef.current, value)) return
    appliedRef.current = value
    apply(value)
  }, [value])
}

type IndicatorParams = NonNullable<IndicatorDef['calcParams']>

/** The inputs of a Pine script worth a place in the legend, the way TradingView shows them. */
function describeInputs(inputs: PineInput[], values: unknown[]): string {
  // Not the properties of a strategy, which come after its inputs.
  const shown = values.filter((_, i) => !['bool', 'color', 'text_area', 'time'].includes(inputs[i]?.type) && inputs[i].group !== 'Properties')
  return shown.length > 0 ? `(${shown.join(',')})` : ''
}

function createIndicator(widget: Nullable<Chart>, indicator: IndicatorDef, isStack?: boolean, paneOptions?: PaneOptions): Nullable<string> {
  return widget?.createIndicator({
    name: indicator.name,
    calcParams: indicator.calcParams,
    createTooltipDataSource: ({ chart, indicator }) => {
      const features = chart.getStyles().indicator.tooltip.features
      const selected = indicator.visible
        ? [features[1], features[2], features[3]]
        : [features[0], features[2], features[3]]
      const engine = loadedScripts()?.engine
      const script = engine?.get(indicator.name)
      const inputs = script?.inputs
      if (script?.kind === 'strategy' || (script?.language === 'pine' && engine!.getTiles(indicator).length > 0)) selected.splice(1, 0, { ...features[2], ...REPORT_FEATURE })
      return {
        features: selected,
        ...(inputs !== undefined ? { calcParamsText: describeInputs(inputs, indicator.calcParams) } : {})
      }
    }
  }, isStack, paneOptions) ?? null
}

/** Changes every drawing, but not the overlays that the library draws for itself. */
function overrideDrawings(widget: Nullable<Chart>, override: Partial<Pick<OverlayCreate, 'lock' | 'mode' | 'visible'>>): void {
  if (!widget) return
  getDrawings(widget).forEach(({ id }) => { widget.overrideOverlay({ ...override, id }) })
}

const AstroneumChart = forwardRef<AstroneumHandle, AstroneumChartProps>((props, ref) => {
  const widgetRef = useRef<Chart | null>(null)
  const widgetContainerRef = useRef<HTMLDivElement | null>(null)
  const snapperRef = useRef<DrawingSnapper | null>(null)
  const priceUnitDomRef = useRef<HTMLElement | null>(null)
  const ariaLiveRef = useRef<HTMLDivElement | null>(null)
  const barStyleRef = useRef(props.barStyle)

  // ---------------------------------------------------------------------------
  // Focused stores — each slice owns a single concern
  // ---------------------------------------------------------------------------
  const systemTheme = useSyncExternalStore(subscribeToNothing, getSystemTheme, getServerTheme)

  const chart = useChartStore({
    theme: props.theme ?? systemTheme,
    locale: props.locale ?? 'en-US',
    symbol: props.symbol,
    period: props.period,
    timezone: props.timezone ?? 'Asia/Shanghai',
    styles: props.styles ?? {}
  })
  const indicators = useIndicatorStore({ mainIndicators: props.mainIndicators ?? DEFAULT_MAIN_INDICATORS })
  const ui = useUIStore({ drawingBarVisible: props.drawingBarVisible ?? true })
  const [alertModalVisible, setAlertModalVisible] = useState(false)
  const [scriptEditorModalVisible, setScriptEditorModalVisible] = useState(false)
  const scriptSourceRef = useRef<string | undefined>(undefined)
  const [scriptReport, setScriptReport] = useState<{ name: string; paneId: string } | null>(null)
  const [scriptSetting, setScriptSetting] = useState<{ name: string; paneId: string; inputs: PineInput[]; values: IndicatorParams } | null>(null)

  /** The styles the application asked for, without what the user changed in the settings. */
  const requestedStylesRef = useRef<DeepPartial<Styles>>(props.styles ?? {})
  /** The styles of the engine before a theme is applied. */
  const baseStylesRef = useRef<Styles | null>(null)

  const mergeStyles = (styles: DeepPartial<Styles>): void => {
    // A new object, so that the styles effect runs.
    const merged = utils.clone(chart.styles() ?? {})
    utils.merge(merged, styles)
    chart.setStyles(merged)
  }
  const applyStyles = (styles: DeepPartial<Styles>): void => {
    const requested = utils.clone(requestedStylesRef.current)
    utils.merge(requested, styles)
    requestedStylesRef.current = requested
    mergeStyles(styles)
  }

  // Only changes after a render on the server, when the browser tells the theme of the system.
  useEffect(() => {
    if (props.theme === undefined) chart.setTheme(systemTheme)
  }, [systemTheme])

  // Sync controlled props from parent into internal chart store.
  usePropSync(props.period, chart.setPeriod)
  usePropSync(props.symbol, chart.setSymbol)
  usePropSync(props.theme, chart.setTheme)
  usePropSync(props.locale, chart.setLocale)
  usePropSync(props.timezone, chart.setTimezone)
  usePropSync(props.styles, applyStyles)

  const clockTime = useClockTick()
  const rootRef = useRef<HTMLDivElement | null>(null)
  useKeyboardShortcuts(widgetRef, rootRef)

  // chart.* getters are stable useCallback refs — stable identity, empty deps is intentional
  const serializeState = (): SerializedChartState => {
    const widget = widgetRef.current
    // The parameters as they are on the chart: they can be changed in its settings.
    const paramsOf = (filter: { id?: string; paneId?: string; name?: string }, fallback?: unknown[]): IndicatorParams | undefined =>
      (widget?.getIndicators(filter)[0]?.calcParams ?? fallback) as IndicatorParams | undefined
    const subIndicators = Object.entries(indicators.subIndicators())
    return {
      version: 1,
      theme: chart.theme(),
      locale: chart.locale(),
      timezone: chart.timezone(),
      symbol: chart.symbol(),
      period: chart.period(),
      styles: deepClone(chart.styles() ?? {}),
      mainIndicators: indicators.mainIndicators().map(({ name, calcParams }) => ({
        name,
        calcParams: deepClone(paramsOf({ paneId: 'candle_pane', name }, calcParams))
      })),
      subIndicators: subIndicators.map(([name]) => name),
      subIndicatorParams: Object.fromEntries(subIndicators.map(([name, id]) => [name, deepClone(paramsOf({ id })) ?? []])),
      overlays: widget ? getDrawings(widget).map(captureDrawing) : [],
    }
  }

  const restoreIndicators = (widget: Chart, state: SerializedChartState): void => {
    indicators.mainIndicators().forEach(({ name }) => { widget.removeIndicator({ paneId: 'candle_pane', name }) })
    state.mainIndicators.forEach(indicator => { createIndicator(widget, indicator, true, { id: 'candle_pane' }) })
    indicators.setMainIndicators(state.mainIndicators.map(indicator => ({ ...indicator })))

    Object.values(indicators.subIndicators()).forEach(id => { widget.removeIndicator({ id }) })
    const subIndicators: Record<string, string> = {}
    state.subIndicators.forEach(name => {
      const calcParams = state.subIndicatorParams?.[name]
      const id = createIndicator(widget, { name, ...(calcParams !== undefined && calcParams.length > 0 ? { calcParams } : {}) }, true)
      if (id) subIndicators[name] = id
    })
    indicators.setSubIndicators(subIndicators)
  }

  useImperativeHandle(ref, () => ({
    setTheme: chart.setTheme,
    getTheme: () => chart.theme(),
    setStyles: applyStyles,
    getStyles: () => widgetRef.current!.getStyles(),
    setLocale: chart.setLocale,
    getLocale: () => chart.locale(),
    setTimezone: chart.setTimezone,
    getTimezone: () => chart.timezone(),
    setSymbol: chart.setSymbol,
    getSymbol: () => chart.symbol(),
    setPeriod: chart.setPeriod,
    getPeriod: () => chart.period(),
    getDataListLength: () => widgetRef.current?.getDataList().length ?? 0,
    getLastDataTimestamp: () => {
      const dataList = widgetRef.current?.getDataList() ?? []
      return dataList.length > 0 ? (dataList[dataList.length - 1].timestamp ?? null) : null
    },
    getIndicators: filter => widgetRef.current?.getIndicators(filter) ?? [],
    serializeState,
    loadState: (state: SerializedChartState): void => {
      if (state.version !== 1) {
        // Forward-compatible: ignore states from a newer format we don't understand.
        return
      }
      // Only what differs: a new symbol or period loads the history again.
      const current = serializeState()
      chart.setTheme(state.theme)
      chart.setLocale(state.locale)
      chart.setTimezone(state.timezone)
      if (!deepEqual(state.symbol, current.symbol)) chart.setSymbol(state.symbol)
      if (!deepEqual(state.period, current.period)) chart.setPeriod(state.period)
      if (state.styles && !deepEqual(state.styles, current.styles)) chart.setStyles(state.styles)
      const widget = widgetRef.current
      if (!widget) return
      if (
        !deepEqual(state.mainIndicators, current.mainIndicators) ||
        !deepEqual(state.subIndicators, current.subIndicators) ||
        (state.subIndicatorParams !== undefined && !deepEqual(state.subIndicatorParams, current.subIndicatorParams))
      ) {
        restoreIndicators(widget, state)
      }
      // Replace the drawings. Overlays of the library itself stay.
      getDrawings(widget).forEach(({ id }) => { widget.removeOverlay({ id }) })
      state.overlays.forEach(overlay => { restoreDrawing(widget, overlay as Parameters<typeof restoreDrawing>[1]) })
    },
    onCrosshairMove: (callback: (data: unknown) => void): () => void => {
      const widget = widgetRef.current
      if (!widget) return () => { }
      // Store callback so we can unsubscribe later via subscription ID
      widget.subscribeAction('onCrosshairChange', callback)
      return () => { widget.unsubscribeAction('onCrosshairChange', callback) }
    },
    setCrosshair: (data: unknown): void => {
      const widget = widgetRef.current
      if (!widget) return
      let crosshair = (data ?? {}) as Crosshair
      if (crosshair.timestamp !== undefined && widget.getDataList().length > 0) {
        // The other chart may show another time range or bar width: go by the
        // time, not by the position.
        const { x } = widget.convertToPixel({ timestamp: crosshair.timestamp }, { paneId: 'candle_pane' }) as Partial<Coordinate>
        if (x !== undefined) crosshair = { ...crosshair, x }
      }
      widget.executeAction('onCrosshairChange', crosshair)
    },
    lockAllDrawings: (locked: boolean): void => {
      const widget = widgetRef.current
      if (!widget) return
      overrideDrawings(widget, { lock: locked })
    },
  }), [])

  const resizeFrameRef = useRef<number | null>(null)
  const documentResize = (): void => {
    if (resizeFrameRef.current !== null) return
    resizeFrameRef.current = requestAnimationFrame(() => {
      resizeFrameRef.current = null
      widgetRef.current?.resize()
    })
  }

  useEffect(() => {
    const widgetContainer = widgetContainerRef.current
    if (!widgetContainer) {
      return
    }

    window.addEventListener('resize', documentResize)

    const widget = init(widgetContainer, {
      formatter: {
        formatDate: ({ dateTimeFormat, timestamp, template, type }) => {
          const p = chart.period()
          switch (p.timespan) {
            case 'second': {
              if (type === 'xAxis') {
                return utils.formatDate(dateTimeFormat, timestamp, 'HH:mm:ss')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm:ss')
            }
            case 'minute': {
              if (type === 'xAxis') {
                return utils.formatDate(dateTimeFormat, timestamp, 'HH:mm')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm')
            }
            case 'hour': {
              if (type === 'xAxis') {
                return utils.formatDate(dateTimeFormat, timestamp, 'MM-DD HH:mm')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm')
            }
            case 'day':
            case 'week': return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            case 'month': {
              if (type === 'xAxis') {
                return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            }
            case 'year': {
              if (type === 'xAxis') {
                return utils.formatDate(dateTimeFormat, timestamp, 'YYYY')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            }
          }
          return utils.formatDate(dateTimeFormat, timestamp, template)
        }
      }
    })
    widgetRef.current = widget

    const disposePlugins = widget ? mountChartPlugins(widget, props.plugins ?? []) : null

    if (widget) {
      const watermarkContainer = widget.getDom('candle_pane', 'main')
      if (watermarkContainer) {
        const watermarkNode = props.watermark ?? createLogoNode()
        const watermarkEl = document.createElement('div')
        watermarkEl.className = 'astroneum-watermark'
        if (utils.isString(watermarkNode)) {
          watermarkEl.textContent = watermarkNode.trim()
        } else {
          watermarkEl.appendChild(watermarkNode)
        }
        watermarkContainer.appendChild(watermarkEl)
      }

      const priceUnitContainer = widget.getDom('candle_pane', 'yAxis')
      const priceUnitDom = document.createElement('span')
      priceUnitDom.className = 'astroneum-price-unit'
      priceUnitContainer?.appendChild(priceUnitDom)
      priceUnitDomRef.current = priceUnitDom
    }

    const hideScriptHints = widget ? showScriptHints(widget, widgetContainer) : null

    indicators.mainIndicators().forEach(indicator => {
      createIndicator(widget, indicator, true, { id: 'candle_pane' })
    })
    const subIndicatorMap: Record<string, string> = {}
      ; (props.subIndicators ?? ['VOL']).forEach(indicator => {
        const paneId = createIndicator(widget, { name: indicator }, true)
        if (paneId) {
          subIndicatorMap[indicator] = paneId
        }
      })
    indicators.setSubIndicators(subIndicatorMap)

    const dataLoader = createChartDataLoader({
      datafeed: props.datafeed,
      historyCache: props.historyCache,
      getBarStyle: () => barStyleRef.current,
      scriptBars: props.scriptBars,
      onLoadingChange: ui.setLoadingVisible
    })
    widget?.setDataLoader(dataLoader.loader)

    // Accessibility: announce crosshair OHLCV via a polite aria-live region
    // so screen-reader users can read the bar under the cursor. Off unless
    // `accessible` is true. Sampled at most ~10/s to avoid flooding AT
    // queues; expanded panes that don't carry candle data emit no update.
    if (props.accessible) {
      let lastAnnounce = 0
      // Reusable buffer to avoid per-move template-string allocation
      const buf: string[] = []
      widget?.subscribeAction('onCrosshairChange', (data: unknown) => {
        const node = ariaLiveRef.current
        if (!node) return
        const now = performance.now()
        if (now - lastAnnounce < 100) return
        lastAnnounce = now
        const candle = (data as Crosshair | null)?.candleData
        if (!candle) {
          node.textContent = ''
          return
        }
        const fmt = (v?: number): string => v === undefined ? '—' : String(v)
        buf.length = 0
        buf.push(chart.symbol().ticker, ' ', chart.period().text, ', ',
          'open ', fmt(candle.open), ', high ', fmt(candle.high), ', ',
          'low ', fmt(candle.low), ', close ', fmt(candle.close), ', ',
          'volume ', fmt(candle.volume))
        node.textContent = buf.join('')
      })
    }

    widget?.subscribeAction('onIndicatorTooltipFeatureClick', (data: unknown) => {
      const { paneId, indicator, feature } = data as IndicatorTooltipFeatureClickData
      if (indicator) {
        switch (feature.id) {
          case 'visible': {
            widget?.overrideIndicator({ name: indicator.name, paneId, visible: true })
            break
          }
          case 'invisible': {
            widget?.overrideIndicator({ name: indicator.name, paneId, visible: false })
            break
          }
          case 'report': {
            setScriptReport({ name: indicator.name, paneId })
            break
          }
          case 'setting': {
            const ind = widget?.getIndicators({ paneId, name: indicator.name })?.[0]
            const rawParams = ind?.calcParams ?? []
            const inputs = loadedScripts()?.engine.get(indicator.name)?.inputs
            if (inputs !== undefined) {
              setScriptSetting({ name: indicator.name, paneId, inputs, values: rawParams as IndicatorParams })
              break
            }
            const lineNames = (ind?.figures ?? []).filter(({ type }) => type === 'line')
              .map(({ key, title }) => (title ?? key).replace(/:\s*$/, ''))
            // The engine starts over with the first style when there are more lines.
            const styles: Array<{ color: string; show?: boolean }> = widget?.getStyles().indicator.lines ?? []
            const own = ind?.styles?.lines ?? []
            const count = styles.length === 0 ? 0 : Math.max(styles.length, lineNames.length)
            const lineStyles = Array.from({ length: count }, (_, i): LineStyleEntry => {
              const style = { ...styles[i % styles.length], ...(own.length === 0 ? undefined : own[i % own.length]) }
              return { ...style, show: style.show !== false }
            })
            ui.setIndicatorSettingModalParams({
              visible: true,
              indicatorName: indicator.name,
              paneId,
              calcParams: rawParams,
              lineNames,
              lineStyles
            })
            break
          }
          case 'close': {
            if (paneId === 'candle_pane') {
              widget?.removeIndicator({ paneId, name: indicator.name })
              indicators.setMainIndicators(indicators.mainIndicators().filter(i => i.name !== indicator.name))
            } else {
              const newInds: Record<string, string> = { ...indicators.subIndicators() }
              widget?.removeIndicator({ paneId, name: indicator.name })
              delete newInds[indicator.name]
              indicators.setSubIndicators(newInds)
            }
          }
        }
      }
    })

    return () => {
      window.removeEventListener('resize', documentResize)
      snapperRef.current?.disable()
      snapperRef.current = null // it belongs to this widget
      dataLoader.dispose()
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current)
        resizeFrameRef.current = null
      }
      disposePlugins?.()
      hideScriptHints?.()
      dispose(widgetContainer)
      widgetRef.current = null
    }
  }, [])

  // mainIndicators / subIndicators are applied once at mount (above). Keep the
  // chart in step when the props change afterwards. Only names that entered or
  // left the props are touched, so indicators added through the indicator
  // modal are left alone.
  const appliedMainRef = useRef<IndicatorDef[]>(props.mainIndicators ?? DEFAULT_MAIN_INDICATORS)
  const appliedSubRef = useRef<string[]>(props.subIndicators ?? ['VOL'])
  const mainIndicatorsKey = JSON.stringify(props.mainIndicators ?? null)
  const subIndicatorsKey = (props.subIndicators ?? ['VOL']).join(',')

  useEffect(() => {
    const widget = widgetRef.current
    if (!widget || props.mainIndicators === undefined) return
    const next = props.mainIndicators
    const prev = appliedMainRef.current
    appliedMainRef.current = next
    const signature = (i: IndicatorDef): string => `${i.name}:${(i.calcParams ?? []).join(',')}`
    const nextSignatures = new Set(next.map(signature))
    const prevSignatures = new Set(prev.map(signature))
    const removed = prev.filter(i => !nextSignatures.has(signature(i)))
    const added = next.filter(i => !prevSignatures.has(signature(i)))
    if (removed.length === 0 && added.length === 0) return
    removed.forEach(i => { widget.removeIndicator({ paneId: 'candle_pane', name: i.name }) })
    added.forEach(i => { createIndicator(widget, i, true, { id: 'candle_pane' }) })
    const removedNames = new Set(removed.map(i => i.name))
    indicators.setMainIndicators([
      ...indicators.mainIndicators().filter(i => !removedNames.has(i.name)),
      ...added
    ])
  }, [mainIndicatorsKey])

  useEffect(() => {
    const widget = widgetRef.current
    if (!widget) return
    const next = props.subIndicators ?? ['VOL']
    const prev = appliedSubRef.current
    appliedSubRef.current = next
    // The store maps name -> id returned by createIndicator, which is the
    // indicator id (not the pane id), so removal goes by id.
    const ids = { ...indicators.subIndicators() }
    let changed = false
    prev.filter(name => !next.includes(name)).forEach(name => {
      const id = ids[name]
      if (id) {
        widget.removeIndicator({ id })
        delete ids[name]
        changed = true
      }
    })
    next.filter(name => !prev.includes(name) && !(name in ids)).forEach(name => {
      const id = createIndicator(widget, { name }, true)
      if (id) {
        ids[name] = id
        changed = true
      }
    })
    if (changed) indicators.setSubIndicators(ids)
  }, [subIndicatorsKey])

  const symbol = chart.symbol()
  const period = chart.period()
  const theme = chart.theme()
  const engineLocale = chart.locale()
  const locale = useLoadedLocale(engineLocale)
  const timezone = chart.timezone()
  const styles = chart.styles()

  // One effect per property: the engine loads the history again on every
  // setSymbol() and setPeriod(), and that also resets the scroll position.
  useEffect(() => {
    const widget = widgetRef.current
    if (!widget) return
    baseStylesRef.current ??= utils.clone(widget.getStyles())
    widget.setStyles(theme)
    widget.setStyles((TOOLTIP_STYLES[theme] ?? TOOLTIP_STYLES.light)!)
    if (styles) widget.setStyles(styles)
  }, [theme, styles])

  // The labels of the engine are built in, so they don't have to wait.
  useEffect(() => { widgetRef.current?.setLocale(engineLocale) }, [engineLocale])

  useEffect(() => { widgetRef.current?.setTimezone(timezone) }, [timezone])

  useEffect(() => {
    // Without the prop the axis is left to the application and the settings.
    if (props.priceScale === undefined) return
    widgetRef.current?.setPaneOptions({ id: 'candle_pane', axis: { name: PRICE_AXIS_NAMES[props.priceScale] } })
  }, [props.priceScale])

  useEffect(() => {
    const priceUnitDom = priceUnitDomRef.current
    if (priceUnitDom) {
      if (symbol?.priceCurrency) {
        priceUnitDom.textContent = symbol.priceCurrency.toLocaleUpperCase()
        priceUnitDom.style.display = 'flex'
      } else {
        priceUnitDom.style.display = 'none'
      }
    }
    // All of it: the datafeed gets this object and may need the exchange or the market.
    widgetRef.current?.setSymbol({
      ...symbol,
      pricePrecision: symbol.pricePrecision ?? 2,
      volumePrecision: symbol.volumePrecision ?? 0
    })
    // Snap levels are prices of the previous symbol now.
    snapperRef.current?.refresh()
  }, [symbol])

  useEffect(() => { widgetRef.current?.setPeriod(period) }, [period])

  useEffect(() => {
    if (barStyleRef.current === props.barStyle) return
    barStyleRef.current = props.barStyle
    widgetRef.current?.resetData()
  }, [props.barStyle])

  const searchSymbols = useCallback<typeof props.datafeed.searchSymbols>(
    async search => await props.datafeed.searchSymbols(search),
    [props.datafeed]
  )

  /** The values the settings dialog starts with. The axis is not part of the styles in the engine. */
  const getSettings = (): Styles => {
    const settings = utils.clone(widgetRef.current!.getStyles())
    const axis = (widgetRef.current!.getPaneOptions('candle_pane') as Nullable<PaneOptions>)?.axis
    deepSet(settings, 'yAxis.type', axis?.name === 'logarithm' ? 'log' : axis?.name ?? 'normal')
    deepSet(settings, 'yAxis.reverse', axis?.reverse ?? false)
    return settings
  }

  /** What "restore default" goes back to: the engine, the theme and the application, in this order. */
  const getDefaultSettings = (): object => {
    const defaults = utils.clone(baseStylesRef.current ?? {})
    utils.merge(defaults, getThemeStyles(theme) ?? {})
    utils.merge(defaults, requestedStylesRef.current)
    const scale = props.priceScale ?? 'linear'
    deepSet(defaults, 'yAxis.type', scale === 'log' ? 'log' : PRICE_AXIS_NAMES[scale])
    deepSet(defaults, 'yAxis.reverse', false)
    return defaults
  }

  /** Puts a compiled script on the chart, in place of an earlier version of it. */
  const addScript = (name: string): void => {
    const widget = widgetRef.current
    widget?.removeIndicator({ name })
    const main = indicators.mainIndicators().filter(i => i.name !== name)
    const sub = { ...indicators.subIndicators() }
    delete sub[name]
    if (loadedScripts()?.engine.get(name)?.overlay === true) {
      createIndicator(widget, { name }, true, { id: 'candle_pane' })
      main.push({ name })
    } else {
      const id = createIndicator(widget, { name }, false)
      if (id) sub[name] = id
    }
    indicators.setMainIndicators(main)
    indicators.setSubIndicators(sub)
    // Some scripts want their user to choose values before they run.
    const inputs = loadedScripts()?.engine.get(name)?.inputs
    const added = widget?.getIndicators({ name })[0]
    if (added !== undefined && inputs?.some(input => input.confirm === true) === true) {
      setScriptSetting({ name, paneId: added.paneId, inputs, values: added.calcParams as IndicatorParams })
    }
  }

  const changeSettings = (settings: object): void => {
    const { yAxis, ...styles } = settings as DeepPartial<Styles> & { yAxis?: DeepPartial<Styles['yAxis']> & { type?: string; reverse?: boolean } }
    const { type, reverse, ...yAxisStyles } = yAxis ?? {}
    if (type !== undefined || reverse !== undefined) {
      widgetRef.current?.setPaneOptions({
        id: 'candle_pane',
        axis: {
          ...(type !== undefined ? { name: AXIS_NAME_OF_SETTING[type] ?? type } : {}),
          ...(reverse !== undefined ? { reverse } : {})
        }
      })
    }
    mergeStyles(Object.keys(yAxisStyles).length > 0 ? { ...styles, yAxis: yAxisStyles } : styles)
  }

  return (
    <div
      ref={(el) => { rootRef.current = el }}
      className={`astroneum${props.className ? ` ${props.className}` : ''}`}
      data-theme={theme}
      style={props.style}
      {...(props.accessible ? {
        tabIndex: 0,
        role: 'img' as const,
        'aria-label': props.ariaLabel ?? `${symbol.ticker} ${period.text} chart`,
      } : {})}
    >
      {props.accessible && (
        <div
          ref={(el) => { ariaLiveRef.current = el }}
          className='astroneum-sr-only'
          role='status'
          aria-live='polite'
          aria-atomic='true'
        />
      )}
      <i className="astroneum-load-icon" aria-hidden="true" />
      {ui.symbolSearchModalVisible() && (
        <SymbolSearchModal
          locale={locale}
          searchSymbols={searchSymbols}
          onSymbolSelected={s => { chart.setSymbol(s) }}
          onClose={() => { ui.setSymbolSearchModalVisible(false) }} />
      )}
      {ui.indicatorModalVisible() && (
        <IndicatorModal
          locale={locale}
          mainIndicators={indicators.mainIndicators()}
          subIndicators={indicators.subIndicators()}
          onClose={() => { ui.setIndicatorModalVisible(false) }}
          onMainIndicatorChange={data => {
            const others = indicators.mainIndicators().filter(i => i.name !== data.name)
            if (data.added) {
              createIndicator(widgetRef.current, { name: data.name }, true, { id: 'candle_pane' })
              indicators.setMainIndicators([...others, { name: data.name }])
            } else {
              widgetRef.current?.removeIndicator({ paneId: 'candle_pane', name: data.name })
              indicators.setMainIndicators(others)
            }
          }}
          onSubIndicatorChange={data => {
            const newSub: Record<string, string> = { ...indicators.subIndicators() }
            if (data.added) {
              const paneId = createIndicator(widgetRef.current, { name: data.name })
              if (paneId) {
                newSub[data.name] = paneId
              }
            } else {
              if (data.paneId) {
                widgetRef.current?.removeIndicator({ id: data.paneId })
                delete newSub[data.name]
              }
            }
            indicators.setSubIndicators(newSub)
          }} />
      )}
      {ui.timezoneModalVisible() && (
        <TimezoneModal
          locale={locale}
          timezone={chart.timezone()}
          onClose={() => { ui.setTimezoneModalVisible(false) }}
          onConfirm={chart.setTimezone}
        />
      )}
      {ui.settingModalVisible() && (
        <SettingModal
          locale={locale}
          currentStyles={getSettings()}
          onClose={() => { ui.setSettingModalVisible(false) }}
          onChange={changeSettings}
          onRestoreDefault={(options: SelectDataSourceItem[]) => {
            const defaults = getDefaultSettings()
            const style = {}
            options.forEach(({ key }) => {
              deepSet(style, key, utils.formatValue(defaults, key))
            })
            changeSettings(style)
          }}
        />
      )}
      {ui.screenshotUrl().length > 0 && (
        <ScreenshotModal
          locale={locale}
          url={ui.screenshotUrl()}
          onClose={() => { ui.setScreenshotUrl('') }}
        />
      )}
      {ui.indicatorSettingModalParams().visible && (
        <IndicatorSettingModal
          locale={locale}
          params={ui.indicatorSettingModalParams()}
          onClose={() => { ui.setIndicatorSettingModalParams(EMPTY_INDICATOR_SETTING) }}
          onConfirm={(params, lineStyles) => {
            const modalParams = ui.indicatorSettingModalParams()
            widgetRef.current?.overrideIndicator({
              name: modalParams.indicatorName,
              paneId: modalParams.paneId,
              calcParams: params,
              styles: lineStyles.length > 0 ? { lines: lineStyles } : null
            })
          }}
        />
      )}
      {alertModalVisible && (
        <AlertModal
          locale={locale}
          symbol={chart.symbol().ticker}
          onClose={() => { setAlertModalVisible(false) }} />
      )}
      {scriptEditorModalVisible && (
        <ScriptEditorModal
          locale={locale}
          source={scriptSourceRef.current}
          onSourceChange={source => { scriptSourceRef.current = source }}
          onCompiled={addScript}
          onClose={() => { setScriptEditorModalVisible(false) }} />
      )}
      {scriptSetting !== null && (
        <ScriptSettingModal
          locale={locale}
          title={scriptSetting.name}
          inputs={scriptSetting.inputs}
          values={scriptSetting.values}
          describe={loadedScripts()?.engine.get(scriptSetting.name)?.describe}
          onClose={() => { setScriptSetting(null) }}
          onConfirm={calcParams => {
            widgetRef.current?.overrideIndicator({ name: scriptSetting.name, paneId: scriptSetting.paneId, calcParams })
          }} />
      )}
      {scriptReport !== null && (
        <ScriptReportModal
          locale={locale}
          title={scriptReport.name}
          pricePrecision={chart.symbol().pricePrecision ?? 2}
          read={() => {
            const engine = loadedScripts()?.engine
            const indicator = widgetRef.current?.getIndicators(scriptReport)[0]
            return indicator === undefined || engine === undefined ? { report: null, tiles: [] } : { report: engine.getReport(indicator), tiles: engine.getTiles(indicator) }
          }}
          onClose={() => { setScriptReport(null) }} />
      )}
      <PeriodBar
        locale={locale}
        symbol={chart.symbol()}
        spread={ui.drawingBarVisible()}
        period={chart.period()}
        periods={props.periods ?? DEFAULT_PERIODS}
        onMenuClick={() => {
          startTransition(() => {
            ui.setDrawingBarVisible(v => !v)
          })
          if (resizeFrameRef.current !== null) cancelAnimationFrame(resizeFrameRef.current)
          resizeFrameRef.current = requestAnimationFrame(() => {
            resizeFrameRef.current = null
            widgetRef.current?.resize()
          })
        }}
        onSymbolClick={() => { ui.setSymbolSearchModalVisible(!ui.symbolSearchModalVisible()) }}
        onPeriodChange={chart.setPeriod}
        onIndicatorClick={() => { ui.setIndicatorModalVisible(v => !v) }}
        onScriptClick={() => { setScriptEditorModalVisible(v => !v) }}
        onTimezoneClick={() => { ui.setTimezoneModalVisible(v => !v) }}
        onSettingClick={() => { ui.setSettingModalVisible(v => !v) }}
        onAlertClick={() => { setAlertModalVisible(v => !v) }}
        onScreenshotClick={() => {
          if (widgetRef.current && widgetContainerRef.current) {
            const url = widgetRef.current.getConvertPictureUrl(true, 'jpeg', getComputedStyle(widgetContainerRef.current).backgroundColor)
            ui.setScreenshotUrl(url)
          }
        }}
      />
      <div className="astroneum-content">
        {ui.loadingVisible() && <Loading />}
        <DrawingBar
          locale={locale}
          hidden={!ui.drawingBarVisible()}
          onDrawingItemClick={overlay => { widgetRef.current?.createOverlay(overlay) }}
          onModeChange={mode => { overrideDrawings(widgetRef.current, { mode: mode as OverlayMode }) }}
          onLockChange={lock => { overrideDrawings(widgetRef.current, { lock }) }}
          onVisibleChange={visible => { overrideDrawings(widgetRef.current, { visible }) }}
          onRemoveClick={groupId => { widgetRef.current?.removeOverlay({ groupId }) }}
          onSnapLevelsChange={active => {
            const widget = widgetRef.current
            if (!widget) return
            if (!snapperRef.current) {
              snapperRef.current = new DrawingSnapper(widget)
            }
            if (active) {
              snapperRef.current.enable()
            } else {
              snapperRef.current.disable()
            }
          }} />
        <div
          ref={(el) => {
            widgetContainerRef.current = el
          }}
          className='astroneum-widget'
          data-drawing-bar-visible={ui.drawingBarVisible()} />
        <div className='astroneum-clock' aria-hidden='true'>{clockTime}</div>
      </div>
    </div>
  )
})
AstroneumChart.displayName = 'AstroneumChart'
export default AstroneumChart
