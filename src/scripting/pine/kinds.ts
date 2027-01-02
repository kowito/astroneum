/**
 * What is known about the type of an expression before the script runs: a type
 * name like `int`, `float[]` or `map<string,int>`, a list for a tuple, or null
 * when it is not known. Scripts run without this; it picks between overloads and
 * tells where a value has to be a bool.
 */
export type Kind = string | Kind[] | null

const words = (text: string): string[] => text.trim().split(/\s+/)

/** Result types of built-in functions. The rest of `ta.*` and `math.*` gives floats. */
const RETURNS: Record<string, string[]> = {
  bool: words(`bool na array.every array.includes array.some input.bool map.contains str.contains str.endswith str.startswith
    ta.cross ta.crossover ta.crossunder ta.falling ta.rising timeframe.change volume_row.has_buy_imbalance volume_row.has_sell_imbalance
    matrix.is_antidiagonal matrix.is_antisymmetric matrix.is_binary matrix.is_diagonal matrix.is_identity matrix.is_square
    matrix.is_stochastic matrix.is_symmetric matrix.is_triangular matrix.is_zero`),
  int: words(`int input.int input.time array.binary_search array.binary_search_leftmost array.binary_search_rightmost array.indexof
    array.lastindexof array.size box.get_left box.get_right label.get_x line.get_x1 line.get_x2 map.size math.ceil math.floor
    matrix.columns matrix.rows matrix.elements_count matrix.rank str.length str.pos ta.barssince ta.highestbars ta.lowestbars
    time time_close timestamp timeframe.in_seconds year month weekofyear dayofmonth dayofweek hour minute second
    strategy.closedtrades.entry_bar_index strategy.closedtrades.entry_time strategy.closedtrades.exit_bar_index
    strategy.closedtrades.exit_time strategy.opentrades.entry_bar_index strategy.opentrades.entry_time`),
  string: words(`string input.string input.session input.symbol input.timeframe input.text_area array.join label.get_text str.format
    str.format_time str.lower str.upper str.trim str.match str.repeat str.replace str.replace_all str.substring str.tostring
    syminfo.prefix syminfo.ticker timeframe.from_seconds ticker.new ticker.modify ticker.standard ticker.inherit ticker.heikinashi
    ticker.renko ticker.kagi ticker.linebreak ticker.pointfigure`),
  color: words('color input.color color.new color.rgb color.from_gradient'),
  float: words(`float input.float input.price input.source str.tonumber array.avg array.covariance array.median array.stdev array.variance
    array.percentile_linear_interpolation array.percentile_nearest_rank array.percentrank box.get_top box.get_bottom label.get_y
    line.get_y1 line.get_y2 line.get_price color.r color.g color.b color.t request.currency_rate request.dividends request.earnings
    request.splits request.economic request.financial request.quandl matrix.avg matrix.det matrix.trace`),
  'int[]': words('array.sort_indices'),
  'string[]': words('str.split'),
  'float[]': words('array.standardize matrix.eigenvalues ta.pivot_point_levels'),
  'volume_row[]': words('footprint.rows'),
  volume_row: words('footprint.get_row_by_price footprint.poc footprint.vah footprint.val'),
  footprint: words('request.footprint'),
  line: words('linefill.get_line1 linefill.get_line2'),
  'tile.chart.plot': words('tile.chart.plot')
}

const byName = new Map(Object.entries(RETURNS).flatMap(([type, names]) => names.map(name => [name, type] as const)))

/** Functions that give back a value of the type they were given first. */
const LIKE_FIRST = new Set(words(`nz fixnan ta.valuewhen ta.change ta.median ta.mode ta.range math.abs math.sum array.abs array.copy array.slice array.concat
  matrix.copy matrix.concat matrix.submatrix matrix.transpose map.copy offset`))
/** Functions that give back an element of the collection they were given. */
const ELEMENT = new Set(words(`array.get array.first array.last array.pop array.shift array.remove array.max array.min array.mode array.sum
  array.range matrix.get matrix.max matrix.min matrix.mode map.get map.put map.remove`))
const LINE = new Set(words('matrix.row matrix.col matrix.remove_row matrix.remove_col map.values'))

const DRAWINGS = new Set(['line', 'label', 'box', 'table', 'linefill', 'polyline'])

/** Element type of a collection (the value type of a map). */
export function elementOf (kind: Kind): Kind {
  if (typeof kind !== 'string') return null
  if (kind.endsWith('[]')) return kind.slice(0, -2)
  const m = /^(map|matrix)<(.*)>$/.exec(kind)
  return m === null ? null : m[1] === 'map' ? m[2].slice(m[2].indexOf(',') + 1) : m[2]
}

export const keyOf = (kind: Kind): Kind => typeof kind === 'string' && kind.startsWith('map<') ? kind.slice(4, kind.indexOf(',')) : null

/** The type a built-in call gives, from the types of its arguments and the ones between `<` and `>`. */
export function returnOf (name: string, args: Kind[], types: string[] | null): Kind {
  const known = byName.get(name)
  if (known !== undefined) return known
  if (LIKE_FIRST.has(name)) return args[0] ?? null
  if (ELEMENT.has(name)) return elementOf(args[0] ?? null)
  if (LINE.has(name)) { const e = elementOf(args[0] ?? null); return typeof e === 'string' ? `${e}[]` : null }
  if (name === 'map.keys') { const k = keyOf(args[0] ?? null); return typeof k === 'string' ? `${k}[]` : null }
  if (name === 'math.round') return args.length > 1 ? 'float' : 'int'
  if (name === 'math.max' || name === 'math.min') return args.every(a => a === 'int') ? 'int' : 'float'
  if (name === 'array.from') { const e = args.length === 0 ? null : args.reduce(joined); return typeof e === 'string' ? `${e}[]` : null }
  if (name.startsWith('array.new')) {
    const type = name === 'array.new' ? types?.[0] : name.slice('array.new_'.length)
    return type === undefined ? null : `${type}[]`
  }
  if (name === 'matrix.new') return types === null ? null : `matrix<${types[0]}>`
  if (name === 'map.new') return types === null ? null : `map<${types.join(',')}>`
  if (name.startsWith('chart.point.')) return 'chart.point'
  if (name.startsWith('strategy.closedtrades.') || name.startsWith('strategy.opentrades.')) return /_(id|comment)$/.test(name) ? 'string' : 'float'
  const dot = name.indexOf('.')
  const ns = dot < 0 ? name : name.slice(0, dot)
  if (DRAWINGS.has(ns)) return dot < 0 || /\.(new|copy)$/.test(name) ? ns : null
  if (name === 'tile.table' || name === 'tile.chart') return name
  return (ns === 'ta' || ns === 'math') && !/\.(bb|kc|macd|dmi|supertrend|vwap)$/.test(name) ? 'float' : null
}

const BOOLS = /^(barstate|session|chart)\.is|^timeframe\.is/
const INTS = new Set(words(`bar_index last_bar_index last_bar_time time time_close time_tradingday timenow year month weekofyear dayofmonth dayofweek
  hour minute second timeframe.multiplier chart.left_visible_bar_time chart.right_visible_bar_time strategy.opentrades strategy.closedtrades
  strategy.wintrades strategy.losstrades strategy.eventrades strategy.closedtrades.first_index n`))
const STRINGS = /^(syminfo\.(ticker|tickerid|main_tickerid|root|prefix|description|currency|basecurrency|type|timezone|session|volumetype|country|industry|sector|isin|current_contract)|timeframe\.(period|main_period)|strategy\.(position_entry_name|account_currency))$/

/** Type of a built-in variable or constant. */
export function variableKind (name: string, value: unknown): Kind {
  if (name === 'na') return 'na'
  if (BOOLS.test(name)) return 'bool'
  if (INTS.has(name)) return 'int'
  if (STRINGS.test(name)) return 'string'
  if (name.endsWith('.all')) return `${name.slice(0, -4)}[]`
  if (name.startsWith('color.') || name === 'chart.bg_color' || name === 'chart.fg_color') return 'color'
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float'
  return typeof value === 'string' ? 'string' : typeof value === 'boolean' ? 'bool' : 'float'
}

/** The type of a value that comes from either of two places. */
export function joined (a: Kind, b: Kind): Kind {
  if (a === 'na') return b
  if (b === 'na' || a === b) return a
  if ((a === 'int' && b === 'float') || (a === 'float' && b === 'int')) return 'float'
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((k, i) => joined(k, b[i]))
  return null
}

/** How well an argument fits a parameter: 0 not at all, 1 perhaps, 2 after a conversion, 3 exactly. */
export function fit (arg: Kind, param: string | null): 0 | 1 | 2 | 3 {
  if (arg === null || param === null) return 1
  if (arg === param) return 3
  if (arg === 'na') return 2
  if (arg === 'int' && param === 'float') return 2
  if (Array.isArray(arg)) return 0
  const a = elementOf(arg)
  const b = elementOf(param)
  if (typeof a === 'string' && typeof b === 'string' && arg.slice(0, 3) === param.slice(0, 3)) return fit(a, b)
  // Before v6, numbers were also taken for bools.
  if (param === 'bool' && (arg === 'int' || arg === 'float')) return 1
  return 0
}
