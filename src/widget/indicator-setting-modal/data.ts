import type { LineStyleEntry } from '@/store/uiStore'

import type { IndicatorParamConfig } from './types'

/** Up to five lines, each with a period of its own. */
const LINES: IndicatorParamConfig[] = [1, 2, 3, 4, 5].map(n => ({ paramNameKey: `line_${n}`, precision: 0, min: 1, line: true }))

/** Whole numbers, such as numbers of bars. */
const params = (...defaults: number[]): IndicatorParamConfig[] => (
  defaults.map((value, i) => ({ paramNameKey: defaults.length > 1 ? `params_${i + 1}` : 'period', precision: 0, min: 1, default: value }))
)

/** A factor or a percentage, which can have decimals. */
const factor = (paramNameKey: string, value: number): IndicatorParamConfig => ({ paramNameKey, precision: 2, min: 0.01, default: value })

const indicators: Readonly<Record<string, IndicatorParamConfig[]>> = {
  'A/D': [],
  ADX: params(14),
  AMA: params(10),
  AO: params(5, 34),
  ATR: params(14),
  AVP: [],
  BBI: params(3, 6, 12, 24),
  BIAS: LINES,
  BOLL: [...params(20), factor('standard_deviation', 2)],
  BRAR: params(26),
  CCI: params(20),
  CMF: params(20),
  CORR: params(20),
  CR: params(26, 10, 20, 40, 60),
  DC: params(20),
  DEMA: params(20),
  DMA: params(10, 50, 10),
  DMI: params(14, 6),
  EMA: LINES,
  EMV: params(14, 9),
  HMA: params(20),
  HV: params(20),
  Ichimoku: params(9, 26, 52),
  KC: [...params(20), factor('params_2', 1.5)],
  KDJ: params(9, 3, 3),
  LINE: [],
  LinReg: params(20),
  MA: LINES,
  MACD: params(12, 26, 9),
  MFI: params(14),
  MTM: params(12, 6),
  OBV: params(30),
  PP: [],
  PSY: params(12, 6),
  PVT: [],
  ROC: params(12, 6),
  RSI: LINES,
  SAR: params(2, 2, 20),
  SMA: params(12, 2),
  STDDEV: params(20),
  SuperTrend: [...params(10), factor('params_2', 3)],
  TEMA: params(20),
  TRIX: params(12, 9),
  VOL: LINES,
  VR: params(26, 6),
  VROC: params(14),
  VWAP: [],
  VWMA: params(20),
  WMA: params(20),
  WR: LINES,
  ZZ: [factor('params_1', 5)]
}

/** The fields of an indicator. One that an application registered has a field for each number. */
export function getParamConfigs (name: string, calcParams: unknown[]): IndicatorParamConfig[] {
  return indicators[name] ?? (
    calcParams.every(value => typeof value === 'number')
      ? calcParams.map((value, i) => ({ paramNameKey: `params_${i + 1}`, precision: 8, min: Number.MIN_SAFE_INTEGER, default: value }))
      : []
  )
}

/** What the fields say, as parameters, and the styles in the order of the lines that are left. */
export function readFields (
  configs: IndicatorParamConfig[],
  calcParams: unknown[],
  lineStyles: LineStyleEntry[]
): { calcParams: unknown[], lineStyles: LineStyleEntry[] } {
  if (configs.length === 0) return { calcParams, lineStyles }
  const params: unknown[] = []
  // Clearing the period of a line removes the line. The ones after it
  // move up and keep their own style.
  const keptStyles = [...lineStyles]
  const removedStyles: LineStyleEntry[] = []
  configs.forEach((config, i) => {
    const value = calcParams[i]
    if (value !== undefined && value !== null && value !== '') {
      params.push(Number(value))
    } else if (config.default !== undefined) {
      params.push(config.default)
    } else {
      removedStyles.push(...keptStyles.splice(params.length, 1))
    }
  })
  // An application can set more parameters than there are fields.
  params.push(...calcParams.slice(configs.length))
  return { calcParams: params, lineStyles: [...keptStyles, ...removedStyles] }
}
