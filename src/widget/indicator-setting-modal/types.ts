export interface IndicatorParamConfig {
  paramNameKey: string
  precision: number
  min: number
  /** Used when the field is left empty. */
  default?: number
  /** The parameter is the period of the line with the same number. Without it, the line goes. */
  line?: boolean
}
