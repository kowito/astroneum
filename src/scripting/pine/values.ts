/**
 * Values a script works with. `na` is NaN for every type. Numbers, strings and
 * booleans are plain JS values, colors are '#RRGGBBAA' strings and tuples are JS
 * arrays; everything a script can mutate is an instance of `Mutable`.
 */

// Scripts are dynamically typed, so their values are too.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Value = any

export const NA = NaN

/** Numbers this close to each other are equal. */
export const EPSILON = 1e-10

/** An infinite number, such as 1 / 0, counts as na too. */
export function isNa (v: Value): boolean {
  return v !== v || v === null || v === undefined || v === Infinity || v === -Infinity
}

/** `==`, with the tolerance for numbers. */
export function equal (a: Value, b: Value): boolean {
  return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= EPSILON : a === b
}

/** An error in the script, with the line it happened on. */
export class PineError extends Error {
  constructor (message: string, public line = 0) {
    super(message)
    this.name = 'PineError'
  }
}

/** An object a script can change after creating it, so a live tick must be able to undo changes. */
export interface Mutable {
  /** Held by a `varip` variable: changes stay when a live tick is undone. */
  keep?: boolean
  save (): unknown
  restore (saved: unknown): void
}

export class PineArray implements Mutable {
  keep = false
  private own: Value[]
  /** The part of another array this is a view of: `array.slice` shares its elements. */
  from: { array: PineArray, start: number, size: number } | null = null
  /** The matrix this is a row of: `for row in matrix` gives the rows themselves. */
  rowOf: PineMatrix | null = null
  constructor (elements: Value[]) { this.own = elements }
  /** The elements. Those of a slice are looked up, as far as the other array still reaches: see `write` in `collections.ts`. */
  get a (): Value[] { return this.from === null ? this.own : this.from.array.a.slice(this.from.start, this.from.start + this.from.size) }
  set a (elements: Value[]) { this.own = elements }
  save (): unknown { return this.from === null ? this.a.slice() : this.from.size }
  restore (saved: unknown): void {
    if (this.from === null) this.a = (saved as Value[]).slice()
    else this.from.size = saved as number
  }
}

export class PineMap implements Mutable {
  keep = false
  constructor (public m: Map<Value, Value>) {}
  save (): unknown { return new Map(this.m) }
  restore (saved: unknown): void { this.m = new Map(saved as Map<Value, Value>) }
}

export class PineMatrix implements Mutable {
  keep = false
  constructor (public rows: Value[][], public columns: number) {}
  save (): unknown { return { rows: this.rows.map(r => r.slice()), columns: this.columns } }
  restore (saved: unknown): void {
    const { rows, columns } = saved as PineMatrix
    this.rows = rows.map(r => r.slice())
    this.columns = columns
  }
}

/** An instance of a user-defined type, or a chart.point. */
export class PineObject implements Mutable {
  keep = false
  constructor (readonly type: string, public f: Record<string, Value>, readonly varips: readonly string[] = []) {}
  copy (): PineObject { return new PineObject(this.type, { ...this.f }, this.varips) }
  save (): unknown { return { ...this.f } }
  restore (saved: unknown): void {
    const now = this.f
    this.f = { ...saved as Record<string, Value> }
    for (const name of this.varips) this.f[name] = now[name]
  }
}

/** A field of an enum. Each exists once, so fields can be compared and used as map keys. */
export class EnumValue {
  constructor (readonly type: string, readonly name: string, readonly title: string) {}
}

export type DrawingKind = 'line' | 'label' | 'box' | 'table' | 'linefill' | 'polyline'

export class Drawing implements Mutable {
  keep = false
  deleted = false
  constructor (readonly kind: DrawingKind, public p: Record<string, Value>) {}
  save (): unknown { return { p: { ...this.p }, deleted: this.deleted } }
  restore (saved: unknown): void {
    const { p, deleted } = saved as Drawing
    this.p = { ...p }
    this.deleted = deleted
  }
}

/** Reference to a plot or hline, which `fill` takes. */
export class PlotRef {
  constructor (readonly kind: 'plot' | 'hline', readonly index: number) {}
}

/** Name of the namespace whose functions work on `v` as methods. */
export function namespaceOf (v: Value): string | null {
  if (v instanceof PineArray) return 'array'
  if (v instanceof PineMap) return 'map'
  if (v instanceof PineMatrix) return 'matrix'
  if (v instanceof Drawing) return v.kind
  if (v instanceof PineObject && NATIVE_TYPES.has(v.type)) return v.type
  return null
}

/** Built-in types whose values are PineObjects with methods of their own. */
const NATIVE_TYPES = new Set(['chart.point', 'footprint', 'volume_row', 'tile.table', 'tile.chart', 'tile.chart.plot'])

/** Does `v` fit a declared parameter type? Used to pick between methods of the same name. */
export function fitsType (v: Value, type: string | null): boolean {
  if (type === null || isNa(v)) return true
  if (type.endsWith('[]')) {
    if (!(v instanceof PineArray)) return false
    const first: Value = v.a.find(x => !isNa(x))
    return first === undefined || fitsType(first, type.slice(0, -2))
  }
  if (type.startsWith('map<')) return v instanceof PineMap
  if (type.startsWith('matrix<')) return v instanceof PineMatrix
  switch (type) {
    case 'int': return Number.isInteger(v)
    case 'float': return typeof v === 'number'
    case 'bool': return typeof v === 'boolean'
    case 'string': return typeof v === 'string' && !isColor(v)
    case 'color': return isColor(v)
  }
  if (v instanceof Drawing) return v.kind === type
  return (v instanceof PineObject || v instanceof EnumValue) && v.type === type
}

export function isColor (v: Value): boolean {
  return typeof v === 'string' && /^#[0-9A-F]{8}$/.test(v)
}
