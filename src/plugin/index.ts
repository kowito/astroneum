import { registerIndicator } from '@/engine/extension/indicator/index'
import { createPluginViewport } from '@/engine/common/utils/pluginViewport'
import { INDICATOR_PLUGIN_RUNTIME_KEY } from '@/constants'

export { INDICATOR_PLUGIN_RUNTIME_KEY }

import type { IndicatorTemplate } from '@/engine/component/Indicator'

import type { ChartPlugin, ChartPluginContext, IndicatorPlugin, Price, Timestamp, Viewport, Chart } from '@/types'

const DEFAULT_FIGURE_KEY = 'value'
const MAX_FIGURE_KEYS = 16

type IndicatorPluginRuntimeData = {
  output: unknown[]
  renderGL: null | (
    (gl: WebGL2RenderingContext, output: unknown[], viewport: Viewport, vbo: WebGLBuffer) => void
  )
  figureKeys: string[] | null
  /** Number of the last `calc` call, and of the one whose output is shown. */
  calcCount: number
  shownCalc: number
}

type NormalizedIndicatorRow = Record<string, number | null>

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeIndicatorRow(value: unknown): NormalizedIndicatorRow {
  if (isFiniteNumber(value)) {
    return { [DEFAULT_FIGURE_KEY]: value }
  }

  if (value !== null && typeof value === 'object') {
    const normalized: NormalizedIndicatorRow = {}
    Object.entries(value as Record<string, unknown>).forEach(([key, entry]) => {
      normalized[key] = isFiniteNumber(entry) ? entry : null
    })
    return normalized
  }

  // Nothing for this bar. A key here would become a figure of its own, next to
  // the ones the other rows define.
  return {}
}

function normalizeIndicatorOutput<TOutput>(
  rawOutput: readonly TOutput[],
  targetLength: number
): NormalizedIndicatorRow[] {
  const rows = new Array<NormalizedIndicatorRow>(targetLength)
  for (let index = 0; index < targetLength; index++) {
    rows[index] = normalizeIndicatorRow(rawOutput[index])
  }
  return rows
}

function extractFigureKeys(rows: readonly NormalizedIndicatorRow[]): string[] {
  const keys: string[] = []
  const keySet = new Set<string>()

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keySet.has(key)) {
        keySet.add(key)
        keys.push(key)
        if (keys.length >= MAX_FIGURE_KEYS) {
          return keys
        }
      }
    }
  }

  if (keys.length === 0) {
    return [DEFAULT_FIGURE_KEY]
  }
  return keys
}

function hasSameKeys(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}

function createFigures(keys: readonly string[]): Array<{ key: string, title: string, type: 'line' }> {
  return keys.map(key => {
    const text = key === DEFAULT_FIGURE_KEY ? 'Value' : key
    return {
      key,
      title: `${text}: `,
      type: 'line'
    }
  })
}

function getIndicatorRuntimeData(indicator: { extendData?: unknown }): IndicatorPluginRuntimeData | null {
  if (indicator.extendData === null || typeof indicator.extendData !== 'object') {
    return null
  }

  const runtimeData = (indicator.extendData as Record<string, unknown>)[INDICATOR_PLUGIN_RUNTIME_KEY]
  if (runtimeData === null || typeof runtimeData !== 'object') {
    return null
  }

  return runtimeData as IndicatorPluginRuntimeData
}

export function createIndicatorTemplateFromPlugin<TOutput>(
  plugin: IndicatorPlugin<TOutput>
): IndicatorTemplate<NormalizedIndicatorRow, number> {
  const render2D = plugin.render2D === undefined
    ? null
    : (ctx: CanvasRenderingContext2D, output: TOutput[], viewport: Viewport): void => {
      plugin.render2D?.(ctx, output, viewport)
    }

  const renderGL = plugin.renderGL === undefined
    ? null
    : (gl: WebGL2RenderingContext, output: TOutput[], viewport: Viewport, vbo: WebGLBuffer): void => {
      plugin.renderGL?.(gl, output, viewport, vbo)
    }

  const isPerBar = plugin.perBar !== false

  const template: IndicatorTemplate<NormalizedIndicatorRow, number> = {
    name: plugin.name,
    shortName: plugin.shortName ?? plugin.name,
    calcParams: [...(plugin.calcParams ?? [])],
    figures: isPerBar ? createFigures([DEFAULT_FIGURE_KEY]) : [],
    extendData: {
      [INDICATOR_PLUGIN_RUNTIME_KEY]: {
        output: [],
        renderGL,
        figureKeys: null,
        calcCount: 0,
        shownCalc: 0
      }
    },
    calc(dataList, indicator) {
      const runtimeData = getIndicatorRuntimeData(indicator)
      const call = runtimeData === null ? 0 : ++runtimeData.calcCount

      const toRows = (rawOutput: readonly TOutput[]): NormalizedIndicatorRow[] => {
        const latestOutput = Array.isArray(rawOutput) ? rawOutput as TOutput[] : []
        const normalizedRows = normalizeIndicatorOutput(isPerBar ? latestOutput : [], dataList.length)
        // An async calc can finish after one that started later; the engine drops its rows.
        if (runtimeData !== null) {
          if (call < runtimeData.shownCalc) return normalizedRows
          runtimeData.shownCalc = call
          runtimeData.output = latestOutput
        }
        if (!isPerBar) return normalizedRows

        const nextKeys = extractFigureKeys(normalizedRows)
        // Per-instance figureKeys stored in extendData to avoid shared
        // closure mutation across panes using the same indicator template.
        const localKeys = runtimeData?.figureKeys ?? null
        if (localKeys === null || !hasSameKeys(localKeys, nextKeys)) {
          if (runtimeData !== null) runtimeData.figureKeys = nextKeys
          indicator.figures = createFigures(nextKeys)
        }
        return normalizedRows
      }

      const rawOutput = plugin.calc(dataList, indicator.calcParams)
      return rawOutput instanceof Promise ? rawOutput.then(toRows) : toRows(rawOutput)
    }
  }

  if (render2D) {
    template.draw = ({ ctx, chart, indicator, xAxis, yAxis, bounding }) => {
      const runtimeData = getIndicatorRuntimeData(indicator)
      const output = runtimeData !== null ? (runtimeData.output as TOutput[]) : []
      const viewport = createPluginViewport(chart, xAxis, yAxis, bounding)
      render2D(ctx, output, {
        ...viewport,
        priceMin: viewport.priceMin as Price,
        priceMax: viewport.priceMax as Price,
        timeMin: viewport.timeMin as Timestamp,
        timeMax: viewport.timeMax as Timestamp
      })
      return true
    }
  }

  return template
}

export function registerIndicatorPlugin<TOutput>(plugin: IndicatorPlugin<TOutput>): void {
  registerIndicator(createIndicatorTemplateFromPlugin(plugin))
}

export function registerIndicatorPlugins(plugins: ReadonlyArray<IndicatorPlugin<unknown>>): void {
  plugins.forEach(plugin => {
    registerIndicatorPlugin(plugin)
  })
}

export function mountChartPlugins(chart: Chart, plugins: ReadonlyArray<ChartPlugin>): () => void {
  const disposeList: Array<() => void> = []

  plugins.forEach(plugin => {
    if (plugin.indicators && plugin.indicators.length > 0) {
      registerIndicatorPlugins(plugin.indicators)
    }

    if (plugin.onInit) {
      const context: ChartPluginContext = {
        chart,
        registerIndicatorPlugin,
        registerIndicatorPlugins
      }
      const maybeDispose = plugin.onInit(context)
      if (typeof maybeDispose === 'function') {
        disposeList.push(maybeDispose)
      }
    }
  })

  return () => {
    for (let index = disposeList.length - 1; index >= 0; index--) {
      disposeList[index]()
    }
  }
}
