/**
 * Where other versions of Pine Script differ from v5, which the built-ins are
 * written for. Scripts of older versions are not converted; their names and
 * argument orders are looked up here while compiling.
 */
import type { Value } from './values'

const VERSION = /^[ \t]*\/\/[ \t]*@version[ \t]*=[ \t]*(\d+)/m

/** The newest version there is. */
export const NEWEST = 6

/** Version a script says it is for, or null when it does not say. */
export function versionOf (source: string): number | null {
  const m = VERSION.exec(source)
  return m === null ? null : Number(m[1])
}

/** Line of the version, for error messages. */
export const versionLine = (source: string): number => source.slice(0, VERSION.exec(source)?.index ?? 0).split('\n').length

const words = (text: string): string[] => text.trim().split(/\s+/)
const inNamespace = (ns: string, names: string): Record<string, string> => Object.fromEntries(words(names).map(name => [name, `${ns}.${name}`]))

// ---------------------------------------------------------------------------
// Names before v5
// ---------------------------------------------------------------------------

const OLD_FUNCTIONS: Record<string, string> = {
  ...inNamespace('ta', `accdist alma atr barssince bb bbw cci change cmo cog correlation cross crossover crossunder cum dev dmi ema falling
    highest highestbars hma kc kcw linreg lowest lowestbars macd mfi mom percentile_linear_interpolation percentile_nearest_rank
    percentrank pivothigh pivotlow rising rma roc rsi sar sma stdev stoch supertrend swma tr tsi valuewhen variance vwap vwma wma wpr
    median mode range`),
  ...inNamespace('math', 'abs acos asin atan avg ceil cos exp floor log log10 max min pow random round round_to_mintick sign sin sqrt sum tan todegrees toradians'),
  ...inNamespace('str', 'tostring tonumber'),
  ...inNamespace('request', 'security financial quandl dividends earnings splits'),
  ...inNamespace('ticker', 'heikinashi renko kagi linebreak pointfigure'),
  tickerid: 'ticker.new',
  study: 'indicator'
}

const OLD_VARIABLES: Record<string, string> = {
  ...inNamespace('ta', 'tr obv accdist iii nvi pvi pvt wad wvad vwap'),
  ...inNamespace('syminfo', 'ticker tickerid'),
  ...inNamespace('timeframe', 'period isintraday isdaily isweekly ismonthly isdwm'),
  ...inNamespace('dayofweek', 'sunday monday tuesday wednesday thursday friday saturday'),
  interval: 'timeframe.multiplier',
  n: 'bar_index',
  line: 'plot.style_line',
  linebr: 'plot.style_linebr',
  stepline: 'plot.style_stepline',
  histogram: 'plot.style_histogram',
  cross: 'plot.style_cross',
  area: 'plot.style_area',
  areabr: 'plot.style_areabr',
  columns: 'plot.style_columns',
  circles: 'plot.style_circles',
  solid: 'hline.style_solid',
  dashed: 'hline.style_dashed',
  dotted: 'hline.style_dotted'
}

const HTML_COLORS: Record<string, string> = {
  aqua: '#00FFFF', black: '#000000', blue: '#0000FF', fuchsia: '#FF00FF', gray: '#808080', green: '#008000', lime: '#00FF00', maroon: '#800000',
  navy: '#000080', olive: '#808000', orange: '#FF7F00', purple: '#800080', red: '#FF0000', silver: '#C0C0C0', teal: '#008080', white: '#FFFFFF', yellow: '#FFFF00'
}

/** Types an `input()` could ask for, as `input.integer` in v4 and as `integer` before. */
const INPUT_TYPES: Record<string, string> = {
  integer: 'int', float: 'float', bool: 'bool', string: 'string', symbol: 'symbol', resolution: 'timeframe', session: 'session', source: 'source', color: 'color', time: 'time', price: 'price'
}

const OLD_CONSTANTS: Record<string, Value> = {
  ...Object.fromEntries(Object.entries(HTML_COLORS).map(([name, color]) => [name, `${color}FF`])),
  ...Object.fromEntries(Object.entries(INPUT_TYPES).flatMap(([name, type]) => [[name, type], [`input.${name}`, type]])),
  'strategy.long': true,
  'strategy.short': false
}

const NEW_COLORS: Record<string, Value> = { 'color.red': '#F23645FF', 'color.teal': '#089981FF', 'color.yellow': '#FDD835FF' }

/** Name that a built-in function has in v5. */
export const functionName = (name: string, version: number): string => version < 5 && Object.hasOwn(OLD_FUNCTIONS, name) ? OLD_FUNCTIONS[name] : name

/** Name that a built-in variable has in v5. */
export const variableName = (name: string, version: number): string => version < 5 && Object.hasOwn(OLD_VARIABLES, name) ? OLD_VARIABLES[name] : name

/** A constant that has another value than in v5, or undefined. */
export function constantOf (name: string, version: number): Value {
  if (version < 5 && Object.hasOwn(OLD_CONSTANTS, name)) return OLD_CONSTANTS[name]
  if (version >= 6 && Object.hasOwn(NEW_COLORS, name)) return NEW_COLORS[name]
  return undefined
}

// ---------------------------------------------------------------------------
// Arguments before v5
// ---------------------------------------------------------------------------

/** Parameters whose order was different. */
const OLD_PARAMS: Record<string, string[]> = {
  plot: ['series, title?, color?, linewidth?, style?, trackprice?, transp?, histbase?, offset?, join?, editable?, show_last?, display?'],
  plotshape: ['series, title?, style?, location?, color?, transp?, offset?, text?, textcolor?, editable?, size?, show_last?, display?'],
  plotchar: ['series, title?, char?, location?, color?, transp?, offset?, text?, textcolor?, editable?, size?, show_last?, display?'],
  plotarrow: ['series, title?, colorup?, colordown?, transp?, offset?, minheight?, maxheight?, editable?, show_last?, display?'],
  bgcolor: ['color, transp?, offset?, editable?, show_last?, title?'],
  fill: [
    'plot1, plot2, color?, transp?, title?, editable?, show_last?, fillgaps?',
    'hline1, hline2, color?, transp?, title?, editable?, fillgaps?'
  ],
  input: ['defval, title?, type?, minval?, maxval?, confirm?, step?, options?, tooltip?, inline?, group?, display?'],
  'strategy.entry': ['id, direction, qty?, limit?, stop?, oca_name?, oca_type?, comment?, when?, alert_message?'],
  'strategy.order': ['id, direction, qty?, limit?, stop?, oca_name?, oca_type?, comment?, when?, alert_message?'],
  'strategy.exit': ['id, from_entry?, qty?, qty_percent?, profit?, limit?, loss?, stop?, trail_price?, trail_points?, trail_offset?, oca_name?, comment?, when?, alert_message?'],
  'strategy.close': ['id, when?, comment?, qty?, qty_percent?, alert_message?'],
  'strategy.close_all': ['when?, comment?, alert_message?'],
  'strategy.cancel': ['id, when?']
}

/** Parameter lists of a function in this version when they are not those of v5. */
export const oldParams = (name: string, version: number): string[] | undefined => version < 5 && Object.hasOwn(OLD_PARAMS, name) ? OLD_PARAMS[name] : undefined

const RENAMED: Record<string, string[]> = {
  resolution: ['timeframe'],
  resolution_gaps: ['timeframe_gaps'],
  long: ['direction'],
  source_a: ['source1'],
  source_b: ['source2'],
  sym: ['symbol'],
  hline1: ['plot1'],
  hline2: ['plot2'],
  series: ['source'],
  source: ['series'],
  ticker: ['symbol', 'ticker'],
  len: ['length']
}

/** Position of an argument under a name that the parameter had before v5, or -1. */
export function oldParam (names: string[], name: string, version: number): number {
  if (version >= 5) return -1
  const renamed = RENAMED[name]?.map(n => names.indexOf(n)).find(i => i >= 0)
  if (renamed !== undefined) return renamed
  return name === 'x' ? 0 : name === 'y' && names.length > 1 ? 1 : -1
}
