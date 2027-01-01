/**
 * Values a script works with. `na` is NaN for every type. Numbers, strings and
 * booleans are plain JS values, colors are '#RRGGBBAA' strings and tuples are JS
 * arrays; everything a script can mutate is an instance of `Mutable`.
 */

// Scripts are dynamically typed, so their values are too.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Value = any

export const NA = NaN

export function isNa (v: Value): boolean {
  return v !== v || v === null || v === undefined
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
  save (): unknown
  restore (saved: unknown): void
}

export class PineArray implements Mutable {
  constructor (public a: Value[]) {}
  save (): unknown { return this.a.slice() }
  restore (saved: unknown): void { this.a = saved as Value[] }
}

export class PineMap implements Mutable {
  constructor (public m: Map<Value, Value>) {}
  save (): unknown { return new Map(this.m) }
  restore (saved: unknown): void { this.m = saved as Map<Value, Value> }
}

export class PineMatrix implements Mutable {
  constructor (public rows: Value[][], public columns: number) {}
  save (): unknown { return { rows: this.rows.map(r => r.slice()), columns: this.columns } }
  restore (saved: unknown): void { Object.assign(this, saved) }
}

/** An instance of a user-defined type, or a chart.point. */
export class PineObject implements Mutable {
  constructor (readonly type: string, public f: Record<string, Value>) {}
  save (): unknown { return { ...this.f } }
  restore (saved: unknown): void { this.f = saved as Record<string, Value> }
}

export type DrawingKind = 'line' | 'label' | 'box' | 'table' | 'linefill' | 'polyline'

export class Drawing implements Mutable {
  deleted = false
  constructor (readonly kind: DrawingKind, public p: Record<string, Value>) {}
  save (): unknown { return { p: { ...this.p }, deleted: this.deleted } }
  restore (saved: unknown): void { Object.assign(this, saved) }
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
  return null
}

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
  return v instanceof PineObject && v.type === type
}

export function isColor (v: Value): boolean {
  return typeof v === 'string' && /^#[0-9A-F]{8}$/.test(v)
}
