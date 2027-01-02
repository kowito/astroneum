import type { Runtime } from '../runtime'
import { EPSILON, NA, PineArray, PineError, PineMap, PineMatrix, PineObject, equal, isNa, type Value } from '../values'
import { def, type Builtins } from './define'
import { determinant, eigen, identity, inverse, pseudoInverse } from './linear'
import { interpolatedRank, isTrue, medianOf, modeOf, nearestRank, sorted } from './ta'
import { toText } from './core'

// ---------------------------------------------------------------------------
// Arrays
// ---------------------------------------------------------------------------

function items (id: Value): Value[] {
  if (!(id instanceof PineArray)) throw new PineError(isNa(id) ? 'The array is na; create it with array.new before using it' : 'This value is not an array')
  return id.a
}

/** Put the changed elements of a slice in place of the `size` ones it had before. */
function putBack (rt: Runtime, slice: PineArray, a: Value[], size: number): void {
  const { from } = slice
  if (from === null) return
  const all = from.array.a
  const before = all.length
  rt.touch(from.array)
  all.splice(from.start, size, ...a)
  from.size += a.length - size
  putBack(rt, from.array, all, before)
}

const outside = (index: number, size: number): PineError =>
  new PineError(`Index ${index} is out of bounds, the array has ${size} element${size === 1 ? '' : 's'}`)

/** An index into the array. Since v6, negative ones count from the end. */
function at (rt: Runtime, a: Value[], index: number): number {
  const i = Math.trunc(index)
  if (i >= a.length || i < (rt.version < 6 ? 0 : -a.length)) throw outside(i, a.length)
  return i < 0 ? i + a.length : i
}

/** The part of an array between two indexes, where na is the start or the end. */
function range (a: Value[], from: number, to: number): [number, number] {
  const start = isNa(from) ? 0 : Math.trunc(from)
  const end = isNa(to) ? a.length : Math.trunc(to)
  if (!(start >= 0 && start < a.length)) throw outside(start, a.length)
  if (!(end >= 0 && end <= a.length)) throw outside(end, a.length)
  return [start, end]
}

/** A function that only reads the array. */
const read = (params: string, f: (a: Value[], ...args: Value[]) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (_, [id, ...args]) => f(items(id), ...args))

/** A function that changes the array. */
const write = (params: string, f: (a: Value[], args: Value[], rt: Runtime) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (rt, [id, ...args]) => {
    const a = items(id)
    rt.touch(id)
    if (id.rowOf !== null) rt.touch(id.rowOf)
    const size = a.length
    const result: Value = f(a, args, rt)
    if (id.rowOf !== null && a.length !== size) throw new PineError('The number of elements in a row of a matrix cannot change')
    putBack(rt, id, a, size)
    return result
  })

/** A function that works with the numbers of an array and overlooks na. Without any, it gives na. */
const overNumbers = (params: string, f: (a: number[], ...args: Value[]) => Value) =>
  read(params, (all, ...args) => { const a = numbers(all); return a.length === 0 ? NA : f(a, ...args) })

const numbers = (a: Value[]): number[] => (a as number[]).filter(v => !isNa(v))
const total = (a: number[]): number => a.reduce((x, y) => x + y, 0)
const mean = (a: number[]): number => a.length === 0 ? NA : total(a) / a.length

/** From the sums of the values and of their squares, as on TradingView. Rounding can make it negative. */
function variance (a: number[], biased = true): number {
  const n = a.length
  if (n < 2) return n === 1 && biased ? 0 : NA
  const sum = total(a)
  const squares = a.reduce((x, y) => x + y * y, 0)
  const m = sum / n
  return biased ? squares / n - m * m : squares / (n - 1) - sum / (n - 1) * m
}

/** na is the largest number. An na text is an empty one, so it is the smallest. */
const compare = (a: Value, b: Value): number => isNa(a) ? (isNa(b) ? 0 : 1) : isNa(b) ? -1 : a < b ? -1 : a > b ? 1 : 0

/** What the elements are sorted and searched by: themselves, or a field of objects given by name or position. */
function keysOf (a: Value[], field: Value): Value[] {
  if (!a.some(v => v instanceof PineObject)) return a
  return a.map((v: PineObject) => {
    if (isNa(v)) throw new PineError('Objects that are na cannot be sorted or searched')
    const names = Object.keys(v.f)
    const name = typeof field === 'string' ? field : names[isNa(field) ? 0 : Math.trunc(field)]
    if (name === undefined || !Object.hasOwn(v.f, name)) throw new PineError(`The type '${v.type}' has no field '${name ?? field}'`)
    return v.f[name]
  })
}

/** The places of the elements once they are sorted. */
function sortedPlaces (a: Value[], order: Value, field: Value): number[] {
  const keys = keysOf(a, field)
  const down = order === 'order.descending'
  const places = a.map((_, i) => i)
  // Equal objects keep their order. Equal numbers and texts change places when the order is descending.
  if (keys !== a) return places.sort((x, y) => down ? compare(keys[y], keys[x]) : compare(keys[x], keys[y]))
  places.sort((x, y) => compare(a[x], a[y]))
  return down ? places.reverse() : places
}

/** First position whose value is not below `v` (or, with `after`, is above it). */
function bound (a: Value[], v: Value, after: boolean): number {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const c = compare(a[mid], v)
    if (c < 0 || (after && c === 0)) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Any place where a sorted array has the value, or -1. */
function placeOf (a: Value[], v: Value): number {
  let lo = 0
  let hi = a.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = compare(a[mid], v)
    if (c === 0) return mid
    if (c > 0) hi = mid - 1
    else lo = mid + 1
  }
  return -1
}

/** Look for a value in a sorted array. */
const search = (f: (a: Value[], v: Value) => number) => read('val, sort_field?', (a, v, field) => f(keysOf(a, field), v))

/** The value of a place in the order of size; past the numbers it is the last of them. */
const nth = (a: Value[], n: number, down: boolean): number => {
  const ranks = sorted(a)
  const k = isNa(n) ? 0 : Math.trunc(n)
  if (ranks.length === 0 || k < 0 || k >= a.length) return NA
  const place = Math.min(k, ranks.length - 1)
  return ranks[down ? ranks.length - 1 - place : place]
}

/** The numbers of an array by size, with each na after them. */
const ranked = (a: Value[]): number[] => [...a].sort(compare)

const newArray = def('size?, initial_value?', (_, [size, value = NA]) => {
  const n = isNa(size) ? 0 : Math.trunc(size)
  if (n < 0) throw new PineError('The size of an array cannot be negative')
  return new PineArray(new Array<Value>(n).fill(value))
})

const TYPES = ['int', 'float', 'bool', 'string', 'color', 'line', 'label', 'box', 'table', 'linefill', 'polyline']

const arrays: Builtins = {
  'array.new': newArray,
  ...Object.fromEntries(TYPES.map(t => [`array.new_${t}`, newArray])),
  'array.from': def('...args', (_, args) => new PineArray(args.slice())),
  'array.copy': read('', a => new PineArray(a.slice())),
  'array.size': read('', a => a.length),
  // An na index is not an error: nothing is read or changed.
  'array.get': def('id, index', (rt, [id, i]) => { const a = items(id); return isNa(i) ? NA : a[at(rt, a, i)] }),
  'array.first': read('', a => { if (a.length === 0) throw outside(0, 0); return a[0] }),
  'array.last': read('', a => { if (a.length === 0) throw outside(0, 0); return a[a.length - 1] }),
  'array.slice': def('id, index_from, index_to', (_, [id, from, to]) => {
    const a = items(id)
    const [start, end] = range(a, from, to)
    if (end < start) throw new PineError(`array.slice: index_to (${end}) is before index_from (${start})`)
    const slice = new PineArray([])
    slice.from = { array: id, start, size: end - start }
    return slice
  }),
  'array.includes': read('value', (a, v) => a.some(x => equal(x, v))),
  'array.indexof': read('value', (a, v) => a.findIndex(x => equal(x, v))),
  'array.lastindexof': read('value', (a, v) => a.findLastIndex(x => equal(x, v))),
  'array.join': def('id, separator?', (rt, [id, sep = '']) => items(id).map(v => toText(rt, v)).join(sep)),
  'array.every': read('', a => a.length > 0 && a.every(isTrue)),
  'array.some': read('', a => a.some(isTrue)),
  'array.abs': read('', a => new PineArray(a.map(v => Math.abs(v)))),
  'array.sum': overNumbers('', total),
  'array.avg': overNumbers('', mean),
  'array.min': read('nth?', (a, n) => nth(a, n, false)),
  'array.max': read('nth?', (a, n) => nth(a, n, true)),
  'array.range': read('', a => nth(a, 0, true) - nth(a, 0, false)),
  'array.median': read('', a => medianOf(a)),
  'array.mode': read('', a => modeOf(a)),
  'array.variance': overNumbers('biased?', variance),
  'array.stdev': overNumbers('biased?', (a, biased) => Math.sqrt(variance(a, biased))),
  'array.covariance': def('id1, id2, biased?', (_, [id1, id2, biased = true]) => {
    const all = items(id1)
    const others = items(id2)
    if (all.length !== others.length) throw new PineError('array.covariance needs two arrays of the same size')
    const both = all.map((_, i) => i).filter(i => !isNa(all[i]) && !isNa(others[i]))
    const n = biased === false ? both.length - 1 : both.length
    if (n < 1) return NA
    const [ma, mb] = [all, others].map(a => mean(both.map(i => a[i])))
    return both.reduce((sum, i) => sum + (all[i] - ma) * (others[i] - mb), 0) / n
  }),
  'array.standardize': read('', all => {
    const a = numbers(all)
    const m = mean(a)
    const dev = a.length < 2 ? 0 : Math.sqrt(variance(a))
    return new PineArray(all.map(v => isNa(v) ? NA : dev === 0 ? 1 : (v - m) / dev))
  }),
  'array.percentile_nearest_rank': read('percentage', (a, p) => nearestRank(ranked(a), p)),
  'array.percentile_linear_interpolation': read('percentage', (a, p) => interpolatedRank(ranked(a), p)),
  'array.percentrank': read('index', (a, index) => {
    const i = isNa(index) ? 0 : Math.trunc(index)
    if (a.length === 0) return NA
    if (i < 0 || i >= a.length) throw outside(i, a.length)
    const v: number = a[i]
    return a.length < 2 || isNa(v) ? NA : (numbers(a).filter(x => x <= v || x - v <= EPSILON).length - 1) * 100 / (a.length - 1)
  }),
  'array.sort_indices': read('order?, sort_field?', (a, order, field) => new PineArray(sortedPlaces(a, order, field))),
  'array.binary_search': search(placeOf),
  'array.binary_search_leftmost': search((a, v) => {
    const i = bound(a, v, false)
    return i < a.length && compare(a[i], v) === 0 ? i : Math.max(0, i - 1)
  }),
  'array.binary_search_rightmost': search((a, v) => {
    const i = bound(a, v, true)
    return i > 0 && compare(a[i - 1], v) === 0 ? i - 1 : i
  }),

  'array.set': write('index, value', (a, [i, v], rt) => { if (!isNa(i)) a[at(rt, a, i)] = v }),
  'array.push': write('value', (a, [v]) => { a.push(v) }),
  'array.unshift': write('value', (a, [v]) => { a.unshift(v) }),
  'array.pop': write('', a => { if (a.length === 0) throw outside(0, 0); return a.pop() }),
  'array.shift': write('', a => { if (a.length === 0) throw outside(0, 0); return a.shift() }),
  'array.insert': write('index, value', (a, [i, v], rt) => { a.splice(isNa(i) || Math.trunc(i) === a.length ? a.length : at(rt, a, i), 0, v) }),
  'array.remove': write('index', (a, [i], rt) => isNa(i) ? NA : a.splice(at(rt, a, i), 1)[0]),
  'array.clear': write('', a => { a.length = 0 }),
  'array.reverse': write('', a => { a.reverse() }),
  'array.sort': write('order?, sort_field?', (a, [order, field]) => { const old = a.slice(); sortedPlaces(old, order, field).forEach((from, i) => { a[i] = old[from] }) }),
  'array.fill': write('value, index_from?, index_to?', (a, [v, from, to]) => { a.fill(v, ...range(a, from, to)) }),
  'array.concat': def('id1, id2', (rt, [id1, id2]) => {
    const more = items(id2).slice()
    const a = items(id1)
    const size = a.length
    rt.touch(id1)
    for (const v of more) a.push(v)
    putBack(rt, id1, a, size)
    return id1
  })
}

// ---------------------------------------------------------------------------
// Maps
// ---------------------------------------------------------------------------

function entries (id: Value): Map<Value, Value> {
  if (!(id instanceof PineMap)) throw new PineError(isNa(id) ? 'The map is na; create it with map.new before using it' : 'This value is not a map')
  return id.m
}

const maps: Builtins = {
  'map.new': def('', () => new PineMap(new Map())),
  'map.copy': def('id', (_, [id]) => new PineMap(new Map(entries(id)))),
  'map.size': def('id', (_, [id]) => entries(id).size),
  'map.contains': def('id, key', (_, [id, key]) => entries(id).has(key)),
  'map.get': def('id, key', (_, [id, key]) => entries(id).get(key) ?? NA),
  'map.keys': def('id', (_, [id]) => new PineArray([...entries(id).keys()])),
  'map.values': def('id', (_, [id]) => new PineArray([...entries(id).values()])),
  'map.put': def('id, key, value', (rt, [id, key, value]) => {
    const m = entries(id)
    rt.touch(id)
    const old = m.get(key) ?? NA
    m.set(key, value)
    return old
  }),
  'map.put_all': def('id, id2', (rt, [id, id2]) => {
    const m = entries(id)
    rt.touch(id)
    for (const [k, v] of entries(id2)) m.set(k, v)
  }),
  'map.remove': def('id, key', (rt, [id, key]) => {
    const m = entries(id)
    rt.touch(id)
    const old = m.get(key) ?? NA
    m.delete(key)
    return old
  }),
  'map.clear': def('id', (rt, [id]) => {
    const m = entries(id)
    rt.touch(id)
    m.clear()
  })
}

// ---------------------------------------------------------------------------
// Matrices
// ---------------------------------------------------------------------------

function grid (id: Value): PineMatrix {
  if (!(id instanceof PineMatrix)) throw new PineError(isNa(id) ? 'The matrix is na; create it with matrix.new before using it' : 'This value is not a matrix')
  return id
}

/** An index of a row or a column. */
function line (i: number, size: number, what: 'row' | 'column'): number {
  const k = Math.trunc(i)
  if (!(k >= 0 && k < size)) throw new PineError(`The matrix has no ${what} ${k}; it has ${size} ${what}${size === 1 ? '' : 's'}`)
  return k
}
const rowAt = (m: PineMatrix, i: number): number => line(i, m.rows.length, 'row')
const columnAt = (m: PineMatrix, j: number): number => line(j, m.columns, 'column')

/** A row of a matrix as an array. Changes to it change the matrix. */
export function rowOf (m: PineMatrix, i: number): PineArray {
  const row = new PineArray(m.rows[i])
  row.rowOf = m
  return row
}

const mread = (params: string, f: (m: PineMatrix, ...args: Value[]) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (_, [id, ...args]) => f(grid(id), ...args))

const mwrite = (params: string, f: (m: PineMatrix, ...args: Value[]) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (rt: Runtime, [id, ...args]) => {
    const m = grid(id)
    rt.touch(m)
    return f(m, ...args)
  })

const matrixOf = (rows: Value[][]): PineMatrix => new PineMatrix(rows, rows[0]?.length ?? 0)
const column = (m: PineMatrix, i: number): Value[] => m.rows.map(r => r[i])

function elementwise (a: PineMatrix, b: Value, f: (x: number, y: number) => number): PineMatrix {
  if (!(b instanceof PineMatrix)) return matrixOf(a.rows.map(r => r.map(v => f(v, b))))
  if (b.rows.length !== a.rows.length || b.columns !== a.columns) throw new PineError('The matrices must have the same size')
  return matrixOf(a.rows.map((r, i) => r.map((v, j) => f(v, b.rows[i][j]))))
}

function product (a: PineMatrix, b: Value): Value {
  if (b instanceof PineArray) {
    if (b.a.length !== a.columns) throw new PineError('The array needs one element for each column of the matrix')
    return new PineArray(a.rows.map(r => r.reduce((sum: number, v, i) => sum + v * b.a[i], 0)))
  }
  if (!(b instanceof PineMatrix)) return elementwise(a, b, (x, y) => x * y)
  if (b.rows.length !== a.columns) throw new PineError('The first matrix needs as many columns as the second has rows')
  return matrixOf(a.rows.map(r => Array.from({ length: b.columns }, (_, j) => r.reduce((sum: number, v, k) => sum + v * b.rows[k][j], 0))))
}

function square (m: PineMatrix): number {
  if (m.rows.length !== m.columns) throw new PineError('The matrix must be square')
  return m.columns
}

/** The line to insert into a matrix: the given array, or na when there is none. */
function lineFor (m: PineMatrix, array: Value, size: number, others: string): Value[] {
  if (array === undefined) return new Array<Value>(size).fill(NA)
  const line = items(array).slice()
  // An empty matrix gets its size from the first line.
  if (line.length !== size && (m.rows.length > 0 || m.columns > 0)) throw new PineError(`The array needs one element for each ${others} of the matrix, that is ${size}`)
  return line
}

/** Where to insert a line: behind the others unless told otherwise. */
function gap (i: number | undefined, size: number): number {
  const k = i === undefined || isNa(i) ? size : Math.trunc(i)
  if (k < 0 || k > size) throw new PineError(`There is no place ${k} for the array, the matrix has ${size} there`)
  return k
}

/** A test that all elements have to pass. Most of them make sense for square matrices only. */
const every = (test: (i: number, j: number, v: number, m: PineMatrix) => boolean, onlySquare = false) =>
  mread('', m => (!onlySquare || m.rows.length === m.columns) && m.rows.every((r, i) => r.every((v, j) => test(i, j, v, m))))

/** Bring a matrix into reduced row echelon form; gives the columns with a pivot. */
function reduce (a: number[][], columns: number): number[] {
  const scale = Math.max(1e-300, ...a.flat().map(Math.abs))
  const pivots: number[] = []
  for (let c = 0; c < columns && pivots.length < a.length; c++) {
    const top = pivots.length
    let p = top
    for (let r = top + 1; r < a.length; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
    if (Math.abs(a[p][c]) <= scale * 1e-10) continue
    ;[a[p], a[top]] = [a[top], a[p]]
    const pivot = a[top][c]
    a[top] = a[top].map(v => v / pivot)
    for (let r = 0; r < a.length; r++) {
      if (r === top || a[r][c] === 0) continue
      const k = a[r][c]
      a[r] = a[r].map((v, j) => v - k * a[top][j])
    }
    pivots.push(c)
  }
  return pivots
}

/** The numbers of a square matrix for its eigenvalues. */
function eigenOf (m: PineMatrix): ReturnType<typeof eigen> {
  if (square(m) === 0) throw new PineError('An empty matrix has no eigenvalues')
  if (m.rows.some(r => r.some(isNa))) throw new PineError('A matrix with na elements has no eigenvalues')
  return eigen(m.rows)
}

function inverseOf (m: PineMatrix): PineMatrix {
  square(m)
  const out = inverse(m.rows)
  if (out === null) throw new PineError('The matrix is singular, so it has no inverse. See matrix.pinv')
  return matrixOf(out)
}

const matrices: Builtins = {
  'matrix.new': def('rows?, columns?, initial_value?', (_, [rows, columns, v = NA]) => {
    const [r, c] = [rows, columns].map(n => isNa(n) ? 0 : Math.trunc(n))
    if (r < 0 || c < 0) throw new PineError('The size of a matrix cannot be negative')
    return new PineMatrix(Array.from({ length: r }, () => new Array<Value>(c).fill(v)), c)
  }),
  'matrix.copy': mread('', m => new PineMatrix(m.rows.map(r => r.slice()), m.columns)),
  'matrix.get': mread('row, column', (m, i, j) => isNa(i) || isNa(j) ? NA : m.rows[rowAt(m, i)][columnAt(m, j)]),
  'matrix.rows': mread('', m => m.rows.length),
  'matrix.columns': mread('', m => m.columns),
  'matrix.elements_count': mread('', m => m.rows.length * m.columns),
  'matrix.row': mread('row', (m, i) => isNa(i) ? NA : new PineArray(m.rows[rowAt(m, i)].slice())),
  'matrix.col': mread('column', (m, j) => isNa(j) ? NA : new PineArray(column(m, columnAt(m, j)))),
  'matrix.is_square': mread('', m => m.rows.length === m.columns),
  'matrix.is_zero': every((_i, _j, v) => v === 0),
  'matrix.is_identity': every((i, j, v) => v === (i === j ? 1 : 0), true),
  'matrix.is_binary': every((_i, _j, v) => v === 0 || v === 1),
  'matrix.is_diagonal': every((i, j, v) => i === j || v === 0, true),
  'matrix.is_antidiagonal': every((i, j, v, m) => i + j === m.columns - 1 || v === 0, true),
  'matrix.is_symmetric': every((i, j, v, m) => v === m.rows[j][i], true),
  'matrix.is_antisymmetric': every((i, j, v, m) => v === -m.rows[j][i], true),
  'matrix.is_triangular': mread('', m => m.rows.length === m.columns && [1, -1].some(sign => m.rows.every((r, i) => r.every((v, j) => (i - j) * sign <= 0 || v === 0)))),
  'matrix.is_stochastic': mread('', m => m.rows.every(r => r.every(v => v >= 0) && Math.abs(total(r) - 1) < 1e-9)),
  'matrix.rank': mread('', m => reduce(m.rows.map(r => r.slice()), m.columns).length),
  'matrix.pinv': mread('', m => matrixOf(pseudoInverse(m.rows))),
  'matrix.kron': def('id1, id2', (_, [id1, id2]) => {
    const a = grid(id1)
    const b = grid(id2)
    return matrixOf(a.rows.flatMap(r => b.rows.map(q => r.flatMap(v => q.map(w => v * w)))))
  }),
  'matrix.eigenvalues': mread('', m => new PineArray(eigenOf(m).values)),
  'matrix.eigenvectors': mread('', m => matrixOf(eigenOf(m).vectors)),
  'matrix.avg': mread('', m => mean(numbers(m.rows.flat()))),
  'matrix.min': mread('', m => nth(m.rows.flat(), 0, false)),
  'matrix.max': mread('', m => nth(m.rows.flat(), 0, true)),
  'matrix.median': mread('', m => medianOf(m.rows.flat())),
  'matrix.mode': mread('', m => modeOf(m.rows.flat())),
  'matrix.transpose': mread('', m => new PineMatrix(Array.from({ length: m.columns }, (_, j) => column(m, j)), m.rows.length)),
  'matrix.submatrix': mread('from_row?, to_row?, from_column?, to_column?', (m, r0 = 0, r1 = m.rows.length, c0 = 0, c1 = m.columns) =>
    new PineMatrix(m.rows.slice(r0, r1).map(r => r.slice(c0, c1)), Math.trunc(c1) - Math.trunc(c0))),
  'matrix.sum': def('id1, id2', (_, [a, b]) => elementwise(grid(a), b, (x, y) => x + y)),
  'matrix.diff': def('id1, id2', (_, [a, b]) => elementwise(grid(a), b, (x, y) => x - y)),
  'matrix.mult': def('id1, id2', (_, [a, b]) => product(grid(a), b)),
  'matrix.pow': mread('power', (m, n) => {
    let out = matrixOf(identity(square(m)))
    for (let i = 1; i <= n; i++) out = product(out, m)
    return out
  }),
  'matrix.det': mread('', m => { square(m); return determinant(m.rows) }),
  'matrix.inv': mread('', inverseOf),
  'matrix.trace': mread('', m => { square(m); return m.rows.reduce((sum: number, r, i) => sum + r[i], 0) }),

  'matrix.set': mwrite('row, column, value', (m, i, j, v) => { if (!isNa(i) && !isNa(j)) m.rows[rowAt(m, i)][columnAt(m, j)] = v }),
  'matrix.fill': mwrite('value, from_row?, to_row?, from_column?, to_column?', (m, v, r0 = 0, r1 = m.rows.length, c0 = 0, c1 = m.columns) => {
    for (let i = Math.trunc(r0); i < Math.trunc(r1); i++) for (let j = Math.trunc(c0); j < Math.trunc(c1); j++) m.rows[rowAt(m, i)][columnAt(m, j)] = v
  }),
  'matrix.add_row': mwrite('row?, array_id?', (m, i, array) => {
    const added = lineFor(m, array, m.columns, 'column')
    m.rows.splice(gap(i, m.rows.length), 0, added)
    m.columns = added.length
  }),
  'matrix.add_col': mwrite('column?, array_id?', (m, j, array) => {
    const added = lineFor(m, array, m.rows.length, 'row')
    const at = gap(j, m.columns)
    if (m.rows.length === 0) m.rows = added.map(() => [])
    m.rows.forEach((r, i) => { r.splice(at, 0, added[i]) })
    m.columns++
  }),
  'matrix.remove_row': mwrite('row?', (m, i = m.rows.length - 1) => new PineArray(m.rows.splice(rowAt(m, i), 1)[0])),
  'matrix.remove_col': mwrite('column?', (m, column = m.columns - 1) => {
    const j = columnAt(m, column)
    m.columns--
    return new PineArray(m.rows.map(r => r.splice(j, 1)[0]))
  }),
  'matrix.swap_rows': mwrite('row1, row2', (m, row1, row2) => {
    const [a, b] = [rowAt(m, row1), rowAt(m, row2)]
    ;[m.rows[a], m.rows[b]] = [m.rows[b], m.rows[a]]
  }),
  'matrix.swap_columns': mwrite('column1, column2', (m, column1, column2) => {
    const [a, b] = [columnAt(m, column1), columnAt(m, column2)]
    m.rows.forEach(r => { [r[a], r[b]] = [r[b], r[a]] })
  }),
  'matrix.reverse': mwrite('', m => { m.rows.reverse().forEach(r => { r.reverse() }) }),
  'matrix.sort': mwrite('column?, order?, sort_field?', (m, j = 0, order, field) => {
    m.rows = sortedPlaces(column(m, columnAt(m, j)), order, field).map(i => m.rows[i])
  }),
  'matrix.reshape': mwrite('rows, columns', (m, rows, columns) => {
    const all = m.rows.flat()
    rows = Math.trunc(rows)
    columns = Math.trunc(columns)
    if (rows * columns !== all.length) throw new PineError('reshape must keep the number of elements')
    m.rows = Array.from({ length: rows }, (_, i) => all.slice(i * columns, (i + 1) * columns))
    m.columns = columns
  }),
  'matrix.concat': def('id1, id2', (rt, [a, b]) => {
    const m = grid(a)
    const other = grid(b)
    if (m.rows.length > 0 && m.columns !== other.columns) throw new PineError('The matrices must have the same number of columns')
    rt.touch(m)
    m.columns = other.columns
    m.rows.push(...other.rows.map(r => r.slice()))
    return m
  })
}

export const collections: Builtins = { ...arrays, ...maps, ...matrices }
