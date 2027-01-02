import type { Runtime } from '../runtime'
import { Drawing, NA, PineArray, PineError, PineObject, isNa, type DrawingKind, type Value } from '../values'
import { def, parseParams, type Builtin, type Builtins } from './define'

/** The drawing behind an id. Drawing functions do nothing when it is na. */
function drawing (id: Value, kind: DrawingKind): Drawing | null {
  if (isNa(id)) return null
  if (!(id instanceof Drawing) || id.kind !== kind) throw new PineError(`This value is not a ${kind}`)
  return id
}

/** Parameter for the drawing where it is not called `id`. */
const ID: Partial<Record<DrawingKind, string>> = { table: 'table_id' }

function setter (kind: DrawingKind, params: string, change: (p: Record<string, Value>, args: Value[], rt: Runtime) => void): Builtin {
  return def(`${ID[kind] ?? 'id'}, ${params}`, (rt, [id, ...args]) => {
    const d = drawing(id, kind)
    if (d !== null) {
      rt.touch(d)
      change(d.p, args, rt)
    }
    return NA
  })
}

const getter = (kind: DrawingKind, name: string): Builtin => def('id', (_, [id]) => drawing(id, kind)?.p[name] ?? NA)

/** `set_<field>` for every listed field. The parameter has the name of the field, unless `field: parameter` says otherwise. */
function setters (kind: DrawingKind, fields: string, turn = (v: Value): Value => v): Builtins {
  return Object.fromEntries(fields.split(',').map(text => {
    const [name, param = name] = text.split(':').map(t => t.trim())
    return [`${kind}.set_${name}`, setter(kind, param, (p, [v]) => { p[name] = turn(v) })]
  }))
}

const getters = (kind: DrawingKind, fields: string): Builtins =>
  Object.fromEntries(parseParams(fields).map(({ name }) => [`${kind}.get_${name}`, getter(kind, name)]))

/** `delete` and `copy`, which all drawings have. */
function common (kind: DrawingKind): Builtins {
  return {
    [`${kind}.delete`]: def(ID[kind] ?? 'id', (rt, [id]) => {
      const d = drawing(id, kind)
      if (d !== null) rt.removeDrawing(d)
      return NA
    }),
    [`${kind}.copy`]: def('id', (rt, [id]) => {
      const d = drawing(id, kind)
      return d === null ? NA : rt.addDrawing(new Drawing(kind, { ...d.p }))
    })
  }
}

/** Places are whole numbers: a bar, a time, or a column and a row of a table, where na is the first one. */
const spot = (v: Value): Value => isNa(v) ? NA : Math.trunc(v)
const place = (v: Value): number => isNa(v) ? 0 : Math.trunc(v)

/** Use the coordinate of a chart.point that the drawing's xloc asks for. */
function spread (point: Value, xloc: Value): [x: Value, y: Value] {
  if (!(point instanceof PineObject) || point.type !== 'chart.point') throw new PineError('Expected a chart.point here')
  return [spot(xloc === 'xloc.bar_time' ? point.f.time : point.f.index), point.f.price]
}

/** A `new` that takes its corners as coordinates or as chart.points. */
function create (kind: DrawingKind, corners: string[], points: string[], rest: string, defaults: Record<string, Value>): Builtin {
  const names = parseParams(rest).map(p => p.name)
  const builtin = def([`${corners.join(', ')}, ${rest}`, `${points.join(', ')}, ${rest}`], (rt, args) => {
    const p: Record<string, Value> = { ...defaults }
    const given = args.length - names.length
    names.forEach((name, i) => {
      const v: Value = args[given + i]
      if (v !== undefined) p[name] = v
    })
    if (given === points.length) {
      points.forEach((_, i) => {
        const [x, y] = isNa(args[i]) ? [NA, NA] : spread(args[i], p.xloc)
        p[corners[2 * i]] = x
        p[corners[2 * i + 1]] = y
      })
    } else {
      corners.forEach((name, i) => { p[name] = i % 2 === 0 ? spot(args[i]) : args[i] })
    }
    return rt.addDrawing(new Drawing(kind, p))
  })
  return { ...builtin, points: true }
}

const BLUE = '#2962FFFF'

const lines: Builtins = {
  'line.new': create('line', ['x1', 'y1', 'x2', 'y2'], ['first_point', 'second_point'], 'xloc?, extend?, color?, style?, width?, force_overlay?', {
    xloc: 'xloc.bar_index', extend: 'extend.none', color: BLUE, style: 'line.style_solid', width: 1
  }),
  ...common('line'),
  ...setters('line', 'x1: x, x2: x', spot),
  ...setters('line', 'y1: y, y2: y, color, style, width, extend'),
  ...getters('line', 'x1, y1, x2, y2'),
  'line.set_xy1': setter('line', 'x, y', (p, [x, y]) => { p.x1 = spot(x); p.y1 = y }),
  'line.set_xy2': setter('line', 'x, y', (p, [x, y]) => { p.x2 = spot(x); p.y2 = y }),
  'line.set_first_point': setter('line', 'point', (p, [pt]) => { [p.x1, p.y1] = spread(pt, p.xloc) }),
  'line.set_second_point': setter('line', 'point', (p, [pt]) => { [p.x2, p.y2] = spread(pt, p.xloc) }),
  'line.set_xloc': setter('line', 'x1, x2, xloc', (p, [x1, x2, xloc]) => { Object.assign(p, { x1: spot(x1), x2: spot(x2), xloc }) }),
  'line.get_price': def('id, x', (_, [id, x]) => {
    const p = drawing(id, 'line')?.p
    return p === undefined ? NA : p.y1 + (p.y2 - p.y1) * (x - p.x1) / (p.x2 - p.x1)
  })
}

const labels: Builtins = {
  'label.new': create('label', ['x', 'y'], ['point'], 'text?, xloc?, yloc?, color?, style?, textcolor?, size?, textalign?, tooltip?, text_font_family?, force_overlay?, text_formatting?', {
    text: '', xloc: 'xloc.bar_index', yloc: 'yloc.price', color: BLUE, style: 'label.style_label_down', textcolor: '#363A45FF', size: 'normal', textalign: 'text.align_center'
  }),
  ...common('label'),
  ...setters('label', 'x', spot),
  ...setters('label', 'y, text, yloc, color, style, textcolor, size, textalign, tooltip, text_font_family, text_formatting'),
  ...getters('label', 'x, y, text'),
  'label.set_xy': setter('label', 'x, y', (p, [x, y]) => { p.x = spot(x); p.y = y }),
  'label.set_point': setter('label', 'point', (p, [pt]) => { [p.x, p.y] = spread(pt, p.xloc) }),
  'label.set_xloc': setter('label', 'x, xloc', (p, [x, xloc]) => { p.x = spot(x); p.xloc = xloc })
}

const boxes: Builtins = {
  'box.new': create('box', ['left', 'top', 'right', 'bottom'], ['top_left', 'bottom_right'], 'border_color?, border_width?, border_style?, extend?, xloc?, bgcolor?, text?, text_size?, text_color?, text_halign?, text_valign?, text_wrap?, text_font_family?, force_overlay?, text_formatting?', {
    border_color: BLUE, border_width: 1, border_style: 'line.style_solid', extend: 'extend.none', xloc: 'xloc.bar_index', bgcolor: BLUE,
    text: '', text_size: 'auto', text_color: '#363A45FF', text_halign: 'text.align_center', text_valign: 'text.align_center', text_wrap: 'text.wrap_none'
  }),
  ...common('box'),
  ...setters('box', 'left, right', spot),
  ...setters('box', 'top, bottom, border_color: color, border_width: width, border_style: style, extend, bgcolor: color, text, text_size, text_color, text_halign, text_valign, text_wrap, text_font_family, text_formatting'),
  ...getters('box', 'left, top, right, bottom'),
  'box.set_lefttop': setter('box', 'left, top', (p, [x, y]) => { p.left = spot(x); p.top = y }),
  'box.set_rightbottom': setter('box', 'right, bottom', (p, [x, y]) => { p.right = spot(x); p.bottom = y }),
  'box.set_top_left_point': setter('box', 'point', (p, [pt]) => { [p.left, p.top] = spread(pt, p.xloc) }),
  'box.set_bottom_right_point': setter('box', 'point', (p, [pt]) => { [p.right, p.bottom] = spread(pt, p.xloc) }),
  'box.set_xloc': setter('box', 'left, right, xloc', (p, [left, right, xloc]) => { Object.assign(p, { left: spot(left), right: spot(right), xloc }) })
}

// --- tables ----------------------------------------------------------------

export interface Cell {
  text: Value
  width: number
  height: number
  text_color: Value
  text_halign: Value
  text_valign: Value
  text_size: Value
  bgcolor: Value
  text_font_family: Value
  text_formatting: Value
  tooltip: Value
}

/** Cells are replaced, never changed, so saving a table only has to copy the map. */
export type Cells = Map<number, Cell>

const CELL_FIELDS = 'text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip, text_font_family, text_formatting'
const MAX_COLUMNS = 1000

const cellKey = (column: number, row: number): number => row * MAX_COLUMNS + column

function setCell (p: Record<string, Value>, column: number, row: number, change: Partial<Cell>): void {
  if (!(column >= 0 && column < p.columns && row >= 0 && row < p.rows)) {
    throw new PineError(`Cell (${column}, ${row}) is outside the table, which has ${p.columns} columns and ${p.rows} rows`)
  }
  const cells = new Map(p.cells as Cells)
  const empty: Cell = { text: '', width: 0, height: 0, text_color: '#363A45FF', text_halign: 'text.align_center', text_valign: 'text.align_center', text_size: 'normal', bgcolor: NA, text_font_family: NA, text_formatting: 0, tooltip: NA }
  cells.set(cellKey(column, row), { ...(cells.get(cellKey(column, row)) ?? empty), ...change })
  p.cells = cells
}

/** A position shows one table: a new one replaces the old one. */
function makeRoom (rt: Runtime, position: Value): void {
  for (const d of rt.drawings) if (d.kind === 'table' && !d.deleted && d.p.position === position) rt.removeDrawing(d)
}

const tables: Builtins = {
  'table.new': def('position, columns, rows, bgcolor?, frame_color?, frame_width?, border_color?, border_width?, force_overlay?', (rt, [position, columns, rows, bgcolor = NA, frameColor = NA, frameWidth = 0, borderColor = NA, borderWidth = 0]) => {
    makeRoom(rt, position)
    return rt.addDrawing(new Drawing('table', {
      position, columns: place(columns), rows: place(rows), bgcolor, frame_color: frameColor, frame_width: frameWidth, border_color: borderColor, border_width: borderWidth, cells: new Map(), merged: []
    }))
  }),
  ...common('table'),
  'table.set_position': setter('table', 'position', (p, [position], rt) => {
    if (p.position !== position) makeRoom(rt, position)
    p.position = position
  }),
  ...setters('table', 'bgcolor, frame_color, frame_width, border_color, border_width'),
  'table.cell': def(`table_id, column, row, ${CELL_FIELDS.split(', ').map(f => f + '?').join(', ')}`, (rt, [id, x, y, ...values]) => {
    const d = drawing(id, 'table')
    const [column, row] = [place(x), place(y)]
    if (d !== null) {
      rt.touch(d)
      const cells = new Map(d.p.cells as Cells)
      cells.delete(cellKey(column, row))
      d.p.cells = cells
      setCell(d.p, column, row, Object.fromEntries(CELL_FIELDS.split(', ').map((f, i) => [f, values[i]]).filter(([, v]) => v !== undefined)) as Partial<Cell>)
    }
    return NA
  }),
  ...Object.fromEntries(CELL_FIELDS.split(', ').map(field => [
    `table.cell_set_${field}`, def(`table_id, column, row, ${field}`, (rt, [id, column, row, v]) => {
      const d = drawing(id, 'table')
      if (d !== null) {
        rt.touch(d)
        setCell(d.p, place(column), place(row), { [field]: v })
      }
      return NA
    })
  ])),
  'table.merge_cells': def('table_id, start_column, start_row, end_column, end_row', (rt, [id, ...corners]) => {
    const d = drawing(id, 'table')
    const [c0, r0, c1, r1] = corners.map(place)
    if (d !== null) {
      rt.touch(d)
      const merged = (d.p.merged as number[][]).filter(m => m[0] !== c0 || m[1] !== r0)
      d.p.merged = [...merged, [c0, r0, c1, r1]]
    }
    return NA
  }),
  'table.clear': def('table_id, start_column, start_row, end_column?, end_row?', (rt, [id, startColumn, startRow, endColumn = startColumn, endRow = startRow]) => {
    const d = drawing(id, 'table')
    const [c0, r0, c1, r1] = [startColumn, startRow, endColumn, endRow].map(place)
    if (d !== null) {
      rt.touch(d)
      const cells = new Map(d.p.cells as Cells)
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells.delete(cellKey(c, r))
      d.p.cells = cells
    }
    return NA
  })
}

export function cellAt (table: Drawing, column: number, row: number): Cell | undefined {
  return (table.p.cells as Cells).get(cellKey(column, row))
}

const others: Builtins = {
  'linefill.new': def('line1, line2, color', (rt, [line1, line2, color]) => {
    if (isNa(line1) || isNa(line2)) return NA
    return rt.addDrawing(new Drawing('linefill', { line1, line2, color }))
  }),
  'linefill.delete': common('linefill')['linefill.delete'],
  ...setters('linefill', 'color'),
  ...getters('linefill', 'line1, line2'),
  'polyline.new': def('points, curved?, closed?, xloc?, line_color?, fill_color?, line_style?, line_width?, force_overlay?', (rt, [points, curved = false, closed = false, xloc = 'xloc.bar_index', color = BLUE, fill = NA, style = 'line.style_solid', width = 1]) => {
    if (!(points instanceof PineArray)) throw new PineError('polyline.new needs an array of chart.points')
    return rt.addDrawing(new Drawing('polyline', {
      points: points.a.filter(p => !isNa(p)).map(p => spread(p, xloc)), curved, closed, xloc, line_color: color, fill_color: fill, line_style: style, line_width: width
    }))
  }),
  'polyline.delete': common('polyline')['polyline.delete']
}

export const drawings: Builtins = { ...lines, ...labels, ...boxes, ...tables, ...others }

/** `line.all` and the like: every drawing of a kind that is still on the chart. */
export const drawingLists: Record<string, (rt: Runtime) => Value> = Object.fromEntries(
  (['line', 'label', 'box', 'table', 'linefill', 'polyline'] as const).map(kind => [
    `${kind}.all`, (rt: Runtime) => new PineArray(rt.drawings.filter(d => d.kind === kind && !d.deleted))
  ])
)
