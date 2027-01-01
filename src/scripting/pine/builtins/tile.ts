import type { Runtime } from '../runtime'
import { NA, PineArray, PineError, PineMap, PineObject, isNa, type Value } from '../values'
import { def, type Builtin, type Builtins } from './define'

// Tables and charts that show in a panel of their own instead of on the chart.

const MAX_TILES = 3
const MAX_CELLS = 50
const MAX_PLOTS = 10
/** Over this many x values, the oldest ones go. */
const MAX_POINTS = 2000
const REMOVED_AT_ONCE = 200

export interface TileCell { text: Value, text_color: Value, bgcolor: Value, tooltip: Value }

/** A function that creates a tile on the first bar and gives the same one on every later bar. */
const once = (params: string, make: (args: Value[]) => PineObject): Builtin => def(params, (rt, args, s) => {
  if (s.tile === null) {
    s.tile = make(args)
    rt.addTile(s.tile, MAX_TILES)
  }
  return s.tile
}, () => ({ tile: null }))

function of (type: string, id: Value): Record<string, Value> | null {
  if (isNa(id)) return null
  if (!(id instanceof PineObject) || id.type !== type) throw new PineError(`This value is not a ${type}`)
  return id.f
}

const text = (v: Value): string => isNa(v) ? '' : String(v)

const at = (column: number, row: number): number => row * MAX_CELLS + column

function checkCell (column: number, row: number, columns: number): void {
  if (!(column >= 0 && column < columns && row >= 0 && row < MAX_CELLS)) throw new PineError(`Cell (${column}, ${row}) is outside the tile, which can have ${columns} columns and ${MAX_CELLS} rows`)
}

/** Remove everything from a list that can be undone. */
function empty (rt: Runtime, list: PineArray): void {
  rt.touch(list)
  list.a = []
}

const PLOT_LOOK = ['title', 'color', 'linewidth', 'style', 'histbase', 'linestyle'] as const
const PLOT_DEFAULTS: Record<typeof PLOT_LOOK[number], Value> = {
  title: '', color: '#2962FFFF', linewidth: 1, style: 'plot.style_line', histbase: NA, linestyle: 'plot.linestyle_solid'
}

export const tiles: Builtins = {
  'tile.table': once('title, description?, grid?, headers?', ([title, description, grid, headers]) => new PineObject('tile.table', {
    title: text(title), description: text(description), grid: grid === true, headers: headers ?? [], cells: new PineMap(new Map())
  })),
  'tile.table.header_cell': def('title, format?, sortable?, display?', (_, [title, format = 'tile.format.price', sortable, display = 31], s) =>
    s.cell ??= new PineObject('tile.table.header_cell', { title: text(title), format, sortable: sortable === true, shown: display !== 0 }), () => ({ cell: null })),
  'tile.table.cell': def('id, column, row, text?, text_color?, bgcolor?, tooltip?', (rt, [id, column, row, ...look]) => {
    const t = of('tile.table', id)
    if (t === null) return NA
    checkCell(column, row, t.headers.length > 0 ? t.headers.length : MAX_CELLS)
    rt.touch(t.cells)
    const [value = '', text_color = NA, bgcolor = NA, tooltip = NA] = look
    t.cells.m.set(at(column, row), { text: value, text_color, bgcolor, tooltip } satisfies TileCell)
    return NA
  }),
  'tile.table.clear': def('id, start_column?, start_row?, end_column?, end_row?', (rt, [id, c0, r0, c1, r1]) => {
    const t = of('tile.table', id)
    if (t === null) return NA
    // Without an end, only the start; without a start, everything.
    const span = (from: Value, to: Value, name: string): [number, number] => {
      const range: [number, number] = isNa(from) ? [0, isNa(to) ? MAX_CELLS - 1 : to] : [from, isNa(to) ? from : to]
      if (range[0] > range[1]) throw new PineError(`tile.table.clear: the first ${name} comes after the last`)
      return range
    }
    const columns = span(c0, c1, 'column')
    const rows = span(r0, r1, 'row')
    rt.touch(t.cells)
    for (let r = rows[0]; r <= rows[1]; r++) for (let c = columns[0]; c <= columns[1]; c++) t.cells.m.delete(at(c, r))
    return NA
  }),

  'tile.chart': once('title, description?, x_format?, y_format?, y_precision?', ([title, description, xFormat = NA, yFormat = 'tile.format.price', precision = 2]) => new PineObject('tile.chart', {
    title: text(title), description: text(description), x_format: xFormat, y_format: yFormat, y_precision: precision, x: new PineArray([]), removed: 0, plots: new PineArray([])
  })),
  'tile.chart.length': def('id', (_, [id]) => { const t = of('tile.chart', id); return t === null ? NA : t.removed + t.x.a.length }),
  'tile.chart.push_x': def('id, x', (rt, [id, x]) => {
    const t = of('tile.chart', id)
    if (t === null) return NA
    const xs: PineArray = t.x
    if (isNa(x) || (xs.a.length > 0 && !(x > xs.a[xs.a.length - 1]))) throw new PineError(`tile.chart.push_x: ${isNa(x) ? 'na' : x} is not above the last x value`)
    rt.touch(xs)
    xs.a.push(x)
    if (xs.a.length > MAX_POINTS) {
      rt.touch(id)
      t.removed += REMOVED_AT_ONCE
      xs.a.splice(0, REMOVED_AT_ONCE)
      for (const p of t.plots.a as PineObject[]) {
        for (const list of [p.f.y, p.f.colors] as PineArray[]) {
          rt.touch(list)
          list.a.splice(0, REMOVED_AT_ONCE)
        }
      }
    }
    return NA
  }),
  'tile.chart.clear': def('id', (rt, [id]) => {
    const t = of('tile.chart', id)
    if (t === null) return NA
    for (const p of t.plots.a as PineObject[]) { rt.touch(p); p.f.chart = null }
    empty(rt, t.x)
    empty(rt, t.plots)
    rt.touch(id)
    t.removed = 0
    return NA
  }),
  'tile.chart.plot': def('id, title?, color?, linewidth?, style?, histbase?, linestyle?, plot_id?', (rt, [id, ...look]) => {
    const t = of('tile.chart', id)
    if (t === null) return NA
    const name: Value = look[PLOT_LOOK.length]
    const plots: PineArray = t.plots
    let plot: PineObject | undefined = isNa(name) ? undefined : plots.a.find((p: PineObject) => p.f.plot_id === name)
    if (plot === undefined) {
      if (plots.a.length >= MAX_PLOTS) throw new PineError(`A tile can have ${MAX_PLOTS} plots at most`)
      plot = new PineObject('tile.chart.plot', { chart: id, plot_id: name ?? NA, y: new PineArray([]), colors: new PineArray([]) })
      rt.touch(plots)
      plots.a.push(plot)
    }
    rt.touch(plot)
    PLOT_LOOK.forEach((key, i) => { plot.f[key] = look[i] ?? PLOT_DEFAULTS[key] })
    return plot
  }),
  'tile.chart.plot.set_y': def('id, position, y, color?', (rt, [id, position, y, color = NA]) => {
    const p = of('tile.chart.plot', id)
    // The chart was cleared, and the plot with it.
    if (p === null || p.chart === null) return NA
    const chart = (p.chart as PineObject).f
    const i = position - chart.removed
    if (!(i >= 0 && i < chart.x.a.length)) throw new PineError(`tile.chart.plot.set_y: the chart has no x value at position ${position}`)
    rt.touch(p.y)
    rt.touch(p.colors)
    p.y.a[i] = y
    p.colors.a[i] = color
    return NA
  }),
  'tile.chart.plot.reset': def('id', (rt, [id]) => {
    const p = of('tile.chart.plot', id)
    if (p === null) return NA
    empty(rt, p.y)
    empty(rt, p.colors)
    return NA
  })
}

export const tileCell = (table: PineObject, column: number, row: number): TileCell | undefined => (table.f.cells as PineMap).m.get(at(column, row)) as TileCell | undefined
export const TILE_CELLS = MAX_CELLS
