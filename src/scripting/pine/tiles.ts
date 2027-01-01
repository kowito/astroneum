import { TILE_CELLS, tileCell } from './builtins/tile'
import { isNa, type PineArray, type PineObject, type Value } from './values'

/** How a tile shows a number. Dates and times are milliseconds since 1970. */
export type TileFormat = 'price' | 'volume' | 'percent' | 'date' | 'time' | 'datetime'

export interface ScriptTableCell {
  value: string | number | null
  /** A color as `#rrggbbaa`, or null for the usual one. */
  textColor: string | null
  background: string | null
  tooltip: string | null
}

/** A table that a script wants shown outside of the chart. */
export interface ScriptTable {
  kind: 'table'
  title: string
  description: string
  grid: boolean
  /** Empty when the table has no header. */
  headers: Array<{ title: string, format: TileFormat, sortable: boolean, shown: boolean }>
  rows: Array<Array<ScriptTableCell | null>>
}

/** A chart that a script wants shown outside of the chart of the symbol. */
export interface ScriptTileChart {
  kind: 'chart'
  title: string
  description: string
  /** Null for plain numbers. */
  xFormat: TileFormat | null
  yFormat: TileFormat
  precision: number
  x: number[]
  plots: Array<{
    title: string
    color: string
    width: number
    /** Name of the style, such as `line`, `columns` or `area`. */
    style: string
    dash: 'solid' | 'dashed' | 'dotted'
    base: number | null
    y: Array<number | null>
    /** Color of single points, where the script chose one. */
    colors: Array<string | null>
  }>
}

export type ScriptTile = ScriptTable | ScriptTileChart

const or = (v: Value, none: Value): Value => isNa(v) ? none : v
const formatOf = (v: Value): TileFormat => String(v).replace('tile.format.', '') as TileFormat

function table (tile: PineObject): ScriptTable {
  const { f } = tile
  let columns: number = f.headers.length
  let rows = 0
  for (const key of (f.cells.m as Map<number, unknown>).keys()) {
    rows = Math.max(rows, Math.floor(key / TILE_CELLS) + 1)
    columns = Math.max(columns, key % TILE_CELLS + 1)
  }
  return {
    kind: 'table',
    title: f.title,
    description: f.description,
    grid: f.grid,
    headers: (f.headers as PineObject[]).map(h => ({ title: h.f.title, format: formatOf(h.f.format), sortable: h.f.sortable, shown: h.f.shown })),
    rows: Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => {
      const cell = tileCell(tile, c, r)
      return cell === undefined ? null : { value: or(cell.text, null), textColor: or(cell.text_color, null), background: or(cell.bgcolor, null), tooltip: or(cell.tooltip, null) }
    }))
  }
}

function chart ({ f }: PineObject): ScriptTileChart {
  const x = (f.x as PineArray).a.slice() as number[]
  return {
    kind: 'chart',
    title: f.title,
    description: f.description,
    xFormat: isNa(f.x_format) ? null : formatOf(f.x_format),
    yFormat: formatOf(f.y_format),
    precision: f.y_precision,
    x,
    plots: ((f.plots as PineArray).a as PineObject[]).map(({ f: p }) => ({
      title: or(p.title, ''),
      color: p.color,
      width: p.linewidth,
      style: String(p.style).replace('plot.style_', ''),
      dash: String(p.linestyle).replace('plot.linestyle_', '') as 'solid' | 'dashed' | 'dotted',
      base: or(p.histbase, null),
      y: x.map((_, i) => or((p.y as PineArray).a[i], null)),
      colors: x.map((_, i) => or((p.colors as PineArray).a[i], null))
    }))
  }
}

export const describeTile = (tile: PineObject): ScriptTile => tile.type === 'tile.table' ? table(tile) : chart(tile)
