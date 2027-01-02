import type Nullable from '../../common/Nullable'
import type DeepPartial from '../../common/DeepPartial'
import type { Styles } from '../../common/Styles'

interface Palette {
  grid: string
  /** The highest and the lowest price. */
  priceMark: string
  tooltip: string
  tooltipBorder: string
  text: string
  axisLine: string
  crosshair: string
  /** Where the crosshair is, on the axes. */
  label: string
  labelText: string
}

/** Every theme sets the same styles, so that nothing of one is left after a change to another. */
function createTheme (palette: Palette): DeepPartial<Styles> {
  const text = { color: palette.text }
  const line = { color: palette.axisLine }
  const priceMark = { color: palette.priceMark }
  const axis = { axisLine: line, tickText: text, tickLine: line }
  const crosshair = {
    line: { color: palette.crosshair },
    text: { color: palette.labelText, borderColor: palette.label, backgroundColor: palette.label }
  }
  return {
    grid: { horizontal: { color: palette.grid }, vertical: { color: palette.grid } },
    candle: {
      priceMark: { high: priceMark, low: priceMark },
      tooltip: { rect: { color: palette.tooltip, borderColor: palette.tooltipBorder }, title: text, legend: text }
    },
    indicator: { tooltip: { title: text, legend: text } },
    xAxis: axis,
    yAxis: axis,
    separator: line,
    crosshair: { horizontal: crosshair, vertical: crosshair }
  }
}

const styles: Record<string, DeepPartial<Styles>> = {
  light: createTheme({
    grid: '#EDEDED',
    priceMark: '#76808F',
    tooltip: '#FEFEFE',
    tooltipBorder: '#F2F3F5',
    text: '#76808F',
    axisLine: '#DDDDDD',
    crosshair: '#76808F',
    label: '#686D76',
    labelText: '#FFFFFF'
  }),
  dark: createTheme({
    grid: '#292929',
    priceMark: '#C9D1D9',
    tooltip: 'rgba(10, 10, 10, .6)',
    tooltipBorder: 'rgba(10, 10, 10, .6)',
    text: '#929AA5',
    axisLine: '#333333',
    crosshair: '#929AA5',
    label: '#373a40',
    labelText: '#FFFFFF'
  }),
  'high-contrast': createTheme({
    grid: '#595959',
    priceMark: '#FFFFFF',
    tooltip: '#000000',
    tooltipBorder: '#FFFFFF',
    text: '#FFFFFF',
    axisLine: '#FFFFFF',
    crosshair: '#FFFF00',
    label: '#FFFF00',
    labelText: '#000000'
  })
}

function registerStyles (name: string, ss: DeepPartial<Styles>): void {
  styles[name] = ss
}

function getStyles (name: string): Nullable<DeepPartial<Styles>> {
  return styles[name] ?? null
}

export {
  registerStyles,
  getStyles
}
