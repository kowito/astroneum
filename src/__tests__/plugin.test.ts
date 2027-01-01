import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Indicator } from '../engine/component/Indicator'
import { getIndicatorClass } from '../engine/extension/indicator/index'
import { createIndicatorTemplateFromPlugin, mountChartPlugins, registerIndicatorPlugin } from '../plugin'
import type { CandleData, Chart, ChartPlugin, IndicatorPlugin, Viewport } from '../types'

const CANDLES: CandleData[] = [
  { timestamp: 1, open: 10, high: 13, low: 9, close: 12, volume: 100 },
  { timestamp: 2, open: 12, high: 15, low: 11, close: 14, volume: 120 },
  { timestamp: 3, open: 14, high: 16, low: 13, close: 15, volume: 110 }
]

describe('createIndicatorTemplateFromPlugin', () => {
  it('normalizes scalar plugin output to engine rows', async () => {
    const template = createIndicatorTemplateFromPlugin({
      name: 'UNIT_SCALAR_PLUGIN',
      calc(dataList: CandleData[]): number[] {
        return dataList.map((candle: CandleData) => candle.close - candle.open)
      }
    })

    const indicator = {
      calcParams: [],
      figures: []
    } as unknown as Indicator<Record<string, number | null>, number>

    const rows = await Promise.resolve(template.calc(CANDLES, indicator))
    assert.equal(rows.length, CANDLES.length)
    assert.equal(rows[0].value, 2)
    assert.equal(rows[1].value, 2)
    assert.ok(Array.isArray(template.figures) && template.figures.length > 0)
    assert.equal(template.figures[0]?.key, 'value')
  })

  it('registers adapted plugin in engine indicator registry', () => {
    const name = `UNIT_REG_PLUGIN_${Date.now()}`
    registerIndicatorPlugin({
      name,
      calc(dataList: CandleData[]): Array<{ spread: number }> {
        return dataList.map((candle: CandleData) => ({ spread: candle.high - candle.low }))
      }
    })

    assert.notEqual(getIndicatorClass(name), null)
  })

  it('mounts chart plugins and runs plugin disposer on unmount', () => {
    const name = `UNIT_MOUNT_PLUGIN_${Date.now()}`
    const chart = {} as Chart
    let initCalled = false
    let cleanupCalled = false

    const plugins: ChartPlugin[] = [
      {
        name: 'unit-mount',
        indicators: [
          {
            name,
            calc(dataList: CandleData[]): number[] {
              return dataList.map((candle: CandleData) => candle.close)
            }
          } as IndicatorPlugin<number>
        ],
        onInit(context) {
          initCalled = context.chart === chart
          return () => {
            cleanupCalled = true
          }
        }
      }
    ]

    const unmount = mountChartPlugins(chart, plugins)
    assert.equal(initCalled, true)
    assert.notEqual(getIndicatorClass(name), null)

    unmount()
    assert.equal(cleanupCalled, true)
  })

  it('takes no figure key from the bars without a value', async () => {
    const template = createIndicatorTemplateFromPlugin<{ upper: number; lower: number } | null>({
      name: 'UNIT_WARMUP_PLUGIN',
      calc: dataList => dataList.map((candle, index) => index === 0 ? null : { upper: candle.high, lower: candle.low })
    })
    const indicator = { calcParams: [], figures: [] } as unknown as Indicator<Record<string, number | null>, number>

    const rows = await Promise.resolve(template.calc(CANDLES, indicator))
    assert.deepEqual(rows[0], {})
    assert.deepEqual(indicator.figures.map(figure => figure.key), ['upper', 'lower'])
  })

  it('hands render2D the prices that are on screen', () => {
    const viewports: Viewport[] = []
    const template = createIndicatorTemplateFromPlugin<number>({
      name: 'UNIT_VIEWPORT_PLUGIN',
      calc: () => [],
      render2D(_ctx, _output, viewport): void { viewports.push(viewport) }
    })
    template.draw?.({
      ctx: {} as CanvasRenderingContext2D,
      chart: { getDataList: () => CANDLES, getVisibleRange: () => ({ realFrom: 0, realTo: 3 }) } as unknown as Chart,
      indicator: {} as never,
      // 10 px per bar; the first one is 45 px left of the screen.
      xAxis: { convertToPixel: (index: number) => index * 10 - 45 } as never,
      // A percentage axis around 200 that is still moving from -5..5 to -10..10.
      yAxis: {
        getRange: () => ({ realFrom: -10, realTo: 10 }),
        getDisplayRange: () => ({ realFrom: -5, realTo: 5 }),
        realValueToValue: (value: number) => 200 * (1 + value / 100)
      } as never,
      bounding: { width: 600, height: 320 } as never
    })
    assert.equal(viewports[0].priceMin, 190)
    assert.equal(viewports[0].priceMax, 210)
    assert.equal(viewports[0].barFrom, 4.5)
    assert.equal(viewports[0].barTo, 64.5)
  })

  it('keeps the rows of a plugin that are not bars out of the legend and the price scale', async () => {
    const template = createIndicatorTemplateFromPlugin<{ price: number; volume: number }>({
      name: 'UNIT_ROWS_PLUGIN',
      perBar: false,
      calc: () => [{ price: 10, volume: 5000 }],
      render2D(): void { /* not drawn here */ }
    })
    const indicator = { calcParams: [], figures: [], extendData: template.extendData } as unknown as Indicator<Record<string, number | null>, number>

    assert.deepEqual(await Promise.resolve(template.calc(CANDLES, indicator)), [{}, {}, {}])
    assert.deepEqual(indicator.figures, [])
  })

  it('shows the newest output when calculations finish out of order', async () => {
    const finish: Array<(output: number[]) => void> = []
    const rendered: number[][] = []
    const template = createIndicatorTemplateFromPlugin<number>({
      name: 'UNIT_ASYNC_PLUGIN',
      calc: async () => await new Promise<number[]>(resolve => { finish.push(resolve) }),
      render2D(_ctx, output): void { rendered.push(output) }
    })
    const indicator = { calcParams: [], figures: [], extendData: template.extendData } as unknown as Indicator<Record<string, number | null>, number>

    const older = template.calc(CANDLES, indicator)
    const newer = template.calc(CANDLES, indicator)
    finish[1]([4, 5, 6])
    assert.deepEqual(await newer, [{ value: 4 }, { value: 5 }, { value: 6 }])
    finish[0]([1, 2, 3])
    await older
    template.draw?.({
      ctx: {} as CanvasRenderingContext2D,
      chart: { getDataList: () => CANDLES, getVisibleRange: () => ({ realFrom: 0, realTo: 3 }) } as unknown as Chart,
      indicator,
      xAxis: { convertToPixel: (index: number) => index } as never,
      yAxis: { getRange: () => ({}), getDisplayRange: () => ({ realFrom: 0, realTo: 1 }), realValueToValue: (value: number) => value } as never,
      bounding: { width: 600, height: 320 } as never
    })
    assert.deepEqual(rendered, [[4, 5, 6]])
  })

  it('keeps render hook output isolated per indicator instance', async () => {
    const name = `UNIT_RUNTIME_ISO_PLUGIN_${Date.now()}`
    const renderedOutputs: number[][] = []

    const template = createIndicatorTemplateFromPlugin<number>({
      name,
      calc(dataList: CandleData[], calcParams: number[]): number[] {
        const offset = Number(calcParams[0] ?? 0)
        return dataList.map((candle: CandleData) => candle.close + offset)
      },
      render2D(_ctx: CanvasRenderingContext2D, output: number[]): void {
        renderedOutputs.push([...output])
      }
    })

    const createIndicatorInstance = (offset: number): Indicator<Record<string, number | null>, number> => {
      const extendData = JSON.parse(JSON.stringify(template.extendData ?? {})) as unknown
      return {
        calcParams: [offset],
        figures: [...(template.figures ?? [])],
        extendData
      } as unknown as Indicator<Record<string, number | null>, number>
    }

    const first = createIndicatorInstance(0)
    const second = createIndicatorInstance(100)

    await Promise.resolve(template.calc(CANDLES, first))
    await Promise.resolve(template.calc(CANDLES, second))

    const drawArgs = {
      ctx: {} as CanvasRenderingContext2D,
      chart: {
        getDataList: (): CandleData[] => CANDLES,
        getVisibleRange: () => ({ realFrom: 0, realTo: CANDLES.length })
      } as unknown as Chart,
      xAxis: { convertToPixel: (index: number) => index * 10 } as never,
      yAxis: {
        getRange: () => ({ realFrom: 0, realTo: 1000 }),
        getDisplayRange: () => ({ realFrom: 0, realTo: 1000 }),
        realValueToValue: (value: number) => value
      } as never,
      bounding: {
        width: 600,
        height: 320
      } as never
    }

    template.draw?.({
      ...drawArgs,
      indicator: first
    })
    template.draw?.({
      ...drawArgs,
      indicator: second
    })

    assert.equal(renderedOutputs.length, 2)
    assert.deepEqual(renderedOutputs[0], [12, 14, 15])
    assert.deepEqual(renderedOutputs[1], [112, 114, 115])
  })
})
