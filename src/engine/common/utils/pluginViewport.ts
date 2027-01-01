import type Bounding from '../Bounding'
import type { XAxis } from '../../component/XAxis'
import type { YAxis } from '../../component/YAxis'
import { getVisiblePrices } from './visiblePrices'

export interface PluginViewport {
  priceMin: number
  priceMax: number
  timeMin: number
  timeMax: number
  barFrom: number
  barTo: number
  resolution: [number, number]
}

interface PluginViewportChart {
  getDataList: () => Array<{ timestamp: number }>
  getVisibleRange: () => { realFrom: number, realTo: number }
}

/** The axis rounds positions to whole pixels, so the bar spacing is measured over this many bars. */
const MEASURED_BARS = 1_000_000

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** The part of the chart that is on screen, as handed to the render hooks of a plugin. */
export function createPluginViewport (
  chart: PluginViewportChart,
  xAxis: Pick<XAxis, 'convertToPixel'>,
  yAxis: YAxis,
  bounding: Pick<Bounding, 'width' | 'height'>
): PluginViewport {
  const width = Math.max(1, Math.floor(bounding.width))
  const height = Math.max(1, Math.floor(bounding.height))
  const [priceMin, priceMax] = getVisiblePrices(yAxis)
  const firstBarX = xAxis.convertToPixel(0)
  const barSpace = (xAxis.convertToPixel(MEASURED_BARS) - firstBarX) / MEASURED_BARS

  const dataList = chart.getDataList()
  const { realFrom, realTo } = chart.getVisibleRange()
  const lastIndex = Math.max(0, dataList.length - 1)
  const fromIndex = clamp(Math.floor(realFrom), 0, lastIndex)
  const toIndex = clamp(Math.ceil(realTo) - 1, fromIndex, lastIndex)

  return {
    priceMin,
    priceMax,
    timeMin: dataList[fromIndex]?.timestamp ?? 0,
    timeMax: dataList[toIndex]?.timestamp ?? 0,
    barFrom: -firstBarX / barSpace,
    barTo: (width - firstBarX) / barSpace,
    resolution: [width, height]
  }
}
