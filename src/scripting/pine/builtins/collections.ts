import type { Runtime } from '../runtime'
import { NA, PineArray, PineError, PineMap, PineMatrix, PineObject, isNa, type Value } from '../values'
import { def, type Builtins } from './define'
import { interpolatedRank, medianOf, modeOf, nearestRank, sorted } from './ta'
import { toText } from './core'

// ---------------------------------------------------------------------------
// Arrays
// ---------------------------------------------------------------------------

function items (id: Value): Value[] {
  if (!(id instanceof PineArray)) throw new PineError(isNa(id) ? 'The array is na; create it with array.new before using it' : 'This value is not an array')
  return contentsOf(id)
}

/** The elements of an array. A slice looks them up in the array it is from. */
export function contentsOf (array: PineArray): Value[] {
  const { from } = array
  if (from !== null) array.a = contentsOf(from.array).slice(from.start, from.start + array.a.length)
  return array.a
}

/** Put a changed slice back in place of the `size` elements it had before. */
function putBack (rt: Runtime, slice: PineArray, size: number): void {
  const { from, a } = slice
  if (from === null) return
  const all = contentsOf(from.array)
  const before = all.length
  rt.touch(from.array)
  all.splice(from.start, size, ...a)
  putBack(rt, from.array, before)
}

/** An index into the array. Negative ones count from the end. */
function at (a: Value[], index: number): number {
  if (index < 0) index += a.length
  if (!(index >= 0 && index < a.length)) throw new PineError(`Index ${index} is out of bounds, the array has ${a.length} element${a.length === 1 ? '' : 's'}`)
  return Math.trunc(index)
}

/** A function that only reads the array. */
const read = (params: string, f: (a: Value[], ...args: Value[]) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (_, [id, ...args]) => f(items(id), ...args))

/** A function that changes the array. */
const write = (params: string, f: (a: Value[], ...args: Value[]) => Value) =>
  def(`id${params === '' ? '' : ', ' + params}`, (rt, [id, ...args]) => {
    const a = items(id)
    rt.touch(id)
    const size = a.length
    const result: Value = f(a, ...args)
    putBack(rt, id, size)
    return result
  })

const numbers = (a: Value[]): number[] => (a as number[]).filter(v => !isNa(v))
const total = (a: number[]): number => a.reduce((x, y) => x + y, 0)
const mean = (a: number[]): number => a.length === 0 ? NA : total(a) / a.length

function variance (values: Value[], biased = true): number {
  const a = numbers(values)
  const m = mean(a)
  return a.reduce((sum, v) => sum + (v - m) ** 2, 0) / (biased ? a.length : a.length - 1)
}

const compare = (a: Value, b: Value): number => isNa(a) ? (isNa(b) ? 0 : 1) : isNa(b) ? -1 : a < b ? -1 : a > b ? 1 : 0

/** What objects are sorted and searched by: a field given by name or position, the first one unless told otherwise. */
function sortKey (field: Value): (v: Value) => Value {
  return v => {
    if (!(v instanceof PineObject)) return v
    const name = typeof field === 'string' ? field : Object.keys(v.f)[isNa(field) ? 0 : field]
    if (!Object.hasOwn(v.f, name)) throw new PineError(`The type '${v.type}' has no field '${name}'`)
    return v.f[name]
  }
}

function ordered (a: Value[], order: Value, field: Value): Value[] {
  const key = sortKey(field)
  const sign = order === 'order.descending' ? -1 : 1
  return a.sort((x, y) => sign * compare(key(x), key(y)))
}

/** First position whose value is not below `v` (or, with `after`, is above it). */
function bound (a: Value[], v: Value, after: boolean): number {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (a[mid] < v || (after && a[mid] === v)) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Look for a value in a sorted array; `i` is the first position whose value is not below it. */
const search = (f: (a: Value[], v: Value, i: number) => number) => read('val, sort_field?', (a, v, field) => {
  const keys = a.some(x => x instanceof PineObject) ? a.map(sortKey(field)) : a
  return f(keys, v, bound(keys, v, false))
})

const newArray = def('size?, initial_value?', (_, [size = 0, value = NA]) => new PineArray(new Array<Value>(size).fill(value)))

const TYPES = ['int', 'float', 'bool', 'string', 'color', 'line', 'label', 'box', 'table', 'linefill', 'polyline']

const arrays: Builtins = {
  'array.new': newArray,
  ...Object.fromEntries(TYPES.map(t => [`array.new_${t}`, newArray])),
  'array.from': def('...args', (_, args) => new PineArray(args.slice())),
  'array.copy': read('', a => new PineArray(a.slice())),
  'array.size': read('', a => a.length),
  'array.get': read('index', (a, i) => a[at(a, i)]),
  'array.first': read('', a => a[at(a, 0)]),
  'array.last': read('', a => a[at(a, a.length - 1)]),
  'array.slice': def('id, index_from, index_to', (_, [id, from, to]) => {
    const slice = new PineArray(items(id).slice(from, to))
    slice.from = { array: id, start: from }
    return slice
  }),
  'array.includes': read('value', (a, v) => a.includes(v)),
  'array.indexof': read('value', (a, v) => a.indexOf(v)),
  'array.lastindexof': read('value', (a, v) => a.lastIndexOf(v)),
  'array.join': def('id, separator?', (rt, [id, sep = '']) => items(id).map(v => toText(rt, v)).join(sep)),
  'array.every': read('', a => a.every(v => v === true || (typeof v === 'number' && v !== 0 && !isNa(v)))),
  'array.some': read('', a => a.some(v => v === true || (typeof v === 'number' && v !== 0 && !isNa(v)))),
  'array.abs': read('', a => new PineArray(a.map(v => Math.abs(v)))),
  'array.sum': read('', a => total(numbers(a))),
  'array.avg': read('', a => mean(numbers(a))),
  'array.min': read('nth?', (a, n = 0) => sorted(a)[n] ?? NA),
  'array.max': read('nth?', (a, n = 0) => sorted(a).reverse()[n] ?? NA),
  'array.range': read('', a => a.length === 0 ? NA : Math.max(...numbers(a)) - Math.min(...numbers(a))),
  'array.median': read('', a => medianOf(a)),
  'array.mode': read('', a => modeOf(a)),
  'array.variance': read('biased?', variance),
  'array.stdev': read('biased?', (a, biased) => Math.sqrt(variance(a, biased))),
  'array.covariance': def('id1, id2, biased?', (_, [id1, id2, biased = true]) => {
    const a = items(id1)
    const b = items(id2)
    const ma = mean(a)
    const mb = mean(b)
    return a.reduce((sum: number, v: number, i) => sum + (v - ma) * (b[i] - mb), 0) / (biased === true ? a.length : a.length - 1)
  }),
  'array.standardize': read('', a => {
    const m = mean(numbers(a))
    const dev = Math.sqrt(variance(a))
    return new PineArray(a.map(v => dev === 0 ? 1 : (v - m) / dev))
  }),
  'array.percentile_nearest_rank': read('percentage', (a, p) => nearestRank(a, p)),
  'array.percentile_linear_interpolation': read('percentage', (a, p) => interpolatedRank(a, p)),
  'array.percentrank': read('index', (a, i) => {
    const v: number = a[at(a, i)]
    return a.length < 2 ? NA : 100 * (a.filter(x => x <= v).length - 1) / (a.length - 1)
  }),
  'array.sort_indices': read('order?, sort_field?', (a, order, field) => {
    const sign = order === 'order.descending' ? -1 : 1
    const keys = a.map(sortKey(field))
    return new PineArray(a.map((_, i) => i).sort((x, y) => sign * compare(keys[x], keys[y])))
  }),
  'array.binary_search': search((a, v, i) => a[i] === v ? i : -1),
  'array.binary_search_leftmost': search((a, v, i) => a[i] === v ? i : i - 1),
  'array.binary_search_rightmost': search((a, v, i) => a[i] === v ? bound(a, v, true) - 1 : i),

  'array.set': write('index, value', (a, i, v) => { a[at(a, i)] = v }),
  'array.push': write('value', (a, v) => { a.push(v) }),
  'array.unshift': write('value', (a, v) => { a.unshift(v) }),
  'array.pop': write('', a => { at(a, 0); return a.pop() }),
  'array.shift': write('', a => { at(a, 0); return a.shift() }),
  'array.insert': write('index, value', (a, i, v) => { a.splice(i === a.length ? i : at(a, i), 0, v) }),
  'array.remove': write('index', (a, i) => a.splice(at(a, i), 1)[0]),
  'array.clear': write('', a => { a.length = 0 }),
  'array.reverse': write('', a => { a.reverse() }),
  'array.sort': write('order?, sort_field?', (a, order, field) => { ordered(a, order, field) }),
  'array.fill': write('value, index_from?, index_to?', (a, v, from, to) => { a.fill(v, isNa(from) ? 0 : from, isNa(to) ? undefined : to) }),
  'array.concat': def('id1, id2', (rt, [id1, id2]) => {
    const more = items(id2).slice()
    const a = items(id1)
    const size = a.length
    rt.touch(id1)
    for (const v of more) a.push(v)
    putBack(rt, id1, size)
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

function inside (m: PineMatrix, row: number, column: number): void {
  if (!(row >= 0 && row < m.rows.length && column >= 0 && column < m.columns)) {
    throw new PineError(`Element (${row}, ${column}) is out of bounds, the matrix is ${m.rows.length} by ${m.columns}`)
  }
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

/** Gauss-Jordan elimination: the determinant, and the inverse when there is one. */
function eliminate (m: PineMatrix): { det: number, inverse: Value[][] } {
  const n = square(m)
  const a: number[][] = m.rows.map((r, i) => [...r as number[], ...r.map((_, j) => i === j ? 1 : 0)])
  let det = 1
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
    if (a[p][c] === 0) return { det: 0, inverse: m.rows.map(r => r.map(() => NA)) }
    if (p !== c) {
      [a[p], a[c]] = [a[c], a[p]]
      det = -det
    }
    const pivot = a[c][c]
    det *= pivot
    for (let j = 0; j < 2 * n; j++) a[c][j] /= pivot
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const k = a[r][c]
      if (k !== 0) for (let j = 0; j < 2 * n; j++) a[r][j] -= k * a[c][j]
    }
  }
  return { det, inverse: a.map(r => r.slice(n)) }
}

/** The line to insert into a matrix: the given array, or na when there is none. */
function lineFor (array: Value, size: number): Value[] {
  if (array === undefined) return new Array<Value>(size).fill(NA)
  return items(array).slice()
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

const copyOf = (m: PineMatrix): number[][] => m.rows.map(r => (r as number[]).slice())
const rank = (m: PineMatrix): number => reduce(copyOf(m), m.columns).length

const times = (a: number[][], b: number[][]): number[][] => a.map(r => (b[0] ?? []).map((_, j) => r.reduce((sum, v, k) => sum + v * b[k][j], 0)))
const turned = (a: number[][]): number[][] => (a[0] ?? []).map((_, j) => a.map(r => r[j]))

/** Moore-Penrose inverse, from a full-rank factorization. */
function pseudoInverse (m: PineMatrix): number[][] {
  const echelon = copyOf(m)
  const pivots = reduce(echelon, m.columns)
  if (pivots.length === 0) return Array.from({ length: m.columns }, () => m.rows.map(() => 0))
  const b = m.rows.map(r => pivots.map(j => r[j] as number))
  const c = echelon.slice(0, pivots.length)
  const inverse = (a: number[][]): number[][] => eliminate(matrixOf(a)).inverse
  const [bt, ct] = [turned(b), turned(c)]
  return times(times(ct, inverse(times(c, ct))), times(inverse(times(bt, b)), bt))
}

/** Real eigenvalues by QR iteration, largest first. Pairs of complex ones give na. */
function eigenvalues (m: PineMatrix): number[] {
  const n = square(m)
  let a = copyOf(m)
  const found: number[] = []
  let size = n
  for (let guard = 0; size > 0 && guard < 500 * n; guard++) {
    const scale = Math.max(1e-300, ...a.flat().map(Math.abs))
    if (size === 1 || Math.abs(a[size - 1][size - 2]) < scale * 1e-14) {
      found.push(a[--size][size])
      a = a.slice(0, size).map(r => r.slice(0, size))
      continue
    }
    const [p, q, r, s] = [a[size - 2][size - 2], a[size - 2][size - 1], a[size - 1][size - 2], a[size - 1][size - 1]]
    const half = (p - s) / 2
    const root = half * half + q * r
    if (size === 2 || Math.abs(a[size - 2][size - 3]) < scale * 1e-14) {
      found.push(...(root < 0 ? [NA, NA] : [(p + s) / 2 + Math.sqrt(root), (p + s) / 2 - Math.sqrt(root)]))
      size -= 2
      a = a.slice(0, size).map(row => row.slice(0, size))
      continue
    }
    // Shift by an eigenvalue of the corner; now and then by something else, against going round in circles.
    const shift = guard % 11 === 10 ? scale * 0.7 : root < 0 ? s : s - (q * r) / (half + (half < 0 ? -1 : 1) * Math.sqrt(root) || 1)
    a = step(a, shift)
  }
  return found.sort((x, y) => compare(y, x))
}

/** One step of the QR iteration: RQ + shift, with A - shift = QR. */
function step (a: number[][], shift: number): number[][] {
  const n = a.length
  const columns = turned(a.map((r, i) => r.map((v, j) => i === j ? v - shift : v)))
  const q: number[][] = []
  const r = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  columns.forEach((column, j) => {
    let v = column.slice()
    // Twice, which keeps the vectors at right angles in spite of rounding.
    for (let pass = 0; pass < 2; pass++) {
      q.forEach((u, i) => {
        const d = u.reduce((sum, x, k) => sum + x * v[k], 0)
        r[i][j] += d
        v = v.map((x, k) => x - d * u[k])
      })
    }
    const length = Math.hypot(...v)
    r[j][j] = length
    q.push(v.map(x => length === 0 ? 0 : x / length))
  })
  return times(r, turned(q)).map((row, i) => row.map((v, j) => i === j ? v + shift : v))
}

/** A vector of length 1 that the matrix only stretches by `value`. */
function eigenvector (m: PineMatrix, value: number): number[] {
  const n = m.columns
  if (isNa(value)) return new Array<number>(n).fill(NA)
  const a = m.rows.map((r, i) => r.map((v: number, j) => i === j ? v - value : v))
  const pivots = reduceLoosely(a, n)
  const free = Array.from({ length: n }, (_, j) => j).find(j => !pivots.includes(j)) ?? n - 1
  const v = new Array<number>(n).fill(0)
  v[free] = 1
  pivots.forEach((c, i) => { if (c !== free) v[c] = -a[i][free] })
  const length = Math.hypot(...v)
  return v.map(x => x / length)
}

/** Like `reduce`, but leaves at least one column without a pivot: the eigenvalue is only nearly exact. */
function reduceLoosely (a: number[][], n: number): number[] {
  const pivots: number[] = []
  for (let c = 0; c < n && pivots.length < n - 1; c++) {
    const top = pivots.length
    let p = top
    for (let r = top + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
    if (Math.abs(a[p][c]) < 1e-9) continue
    ;[a[p], a[top]] = [a[top], a[p]]
    const pivot = a[top][c]
    a[top] = a[top].map(v => v / pivot)
    for (let r = 0; r < n; r++) if (r !== top) { const k = a[r][c]; a[r] = a[r].map((v, j) => v - k * a[top][j]) }
    pivots.push(c)
  }
  return pivots
}

const matrices: Builtins = {
  'matrix.new': def('rows?, columns?, initial_value?', (_, [rows = 0, columns = 0, v = NA]) =>
    new PineMatrix(Array.from({ length: rows }, () => new Array<Value>(columns).fill(v)), columns)),
  'matrix.copy': mread('', m => new PineMatrix(m.rows.map(r => r.slice()), m.columns)),
  'matrix.get': mread('row, column', (m, i, j) => { inside(m, i, j); return m.rows[i][j] }),
  'matrix.rows': mread('', m => m.rows.length),
  'matrix.columns': mread('', m => m.columns),
  'matrix.elements_count': mread('', m => m.rows.length * m.columns),
  'matrix.row': mread('row', (m, i) => { inside(m, i, 0); return new PineArray(m.rows[i].slice()) }),
  'matrix.col': mread('column', (m, j) => { inside(m, 0, j); return new PineArray(column(m, j)) }),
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
  'matrix.rank': mread('', rank),
  'matrix.pinv': mread('', m => matrixOf(pseudoInverse(m))),
  'matrix.kron': def('id1, id2', (_, [id1, id2]) => {
    const a = grid(id1)
    const b = grid(id2)
    return matrixOf(a.rows.flatMap(r => b.rows.map(q => r.flatMap(v => q.map(w => v * w)))))
  }),
  'matrix.eigenvalues': mread('', m => new PineArray(eigenvalues(m))),
  'matrix.eigenvectors': mread('', m => {
    const vectors = eigenvalues(m).map(v => eigenvector(m, v))
    return matrixOf(m.rows.map((_, i) => vectors.map(v => v[i])))
  }),
  'matrix.avg': mread('', m => mean(numbers(m.rows.flat()))),
  'matrix.min': mread('', m => Math.min(...numbers(m.rows.flat()))),
  'matrix.max': mread('', m => Math.max(...numbers(m.rows.flat()))),
  'matrix.median': mread('', m => medianOf(m.rows.flat())),
  'matrix.mode': mread('', m => modeOf(m.rows.flat())),
  'matrix.transpose': mread('', m => new PineMatrix(Array.from({ length: m.columns }, (_, j) => column(m, j)), m.rows.length)),
  'matrix.submatrix': mread('from_row?, to_row?, from_column?, to_column?', (m, r0 = 0, r1 = m.rows.length, c0 = 0, c1 = m.columns) =>
    new PineMatrix(m.rows.slice(r0, r1).map(r => r.slice(c0, c1)), c1 - c0)),
  'matrix.sum': def('id1, id2', (_, [a, b]) => elementwise(grid(a), b, (x, y) => x + y)),
  'matrix.diff': def('id1, id2', (_, [a, b]) => elementwise(grid(a), b, (x, y) => x - y)),
  'matrix.mult': def('id1, id2', (_, [a, b]) => product(grid(a), b)),
  'matrix.pow': mread('power', (m, n) => {
    let out = matrixOf(Array.from({ length: square(m) }, (_, i) => Array.from({ length: m.columns }, (_v, j) => i === j ? 1 : 0)))
    for (let i = 0; i < n; i++) out = product(out, m)
    return out
  }),
  'matrix.det': mread('', m => eliminate(m).det),
  'matrix.inv': mread('', m => matrixOf(eliminate(m).inverse)),
  'matrix.trace': mread('', m => { square(m); return m.rows.reduce((sum: number, r, i) => sum + r[i], 0) }),

  'matrix.set': mwrite('row, column, value', (m, i, j, v) => { inside(m, i, j); m.rows[i][j] = v }),
  'matrix.fill': mwrite('value, from_row?, to_row?, from_column?, to_column?', (m, v, r0 = 0, r1 = m.rows.length, c0 = 0, c1 = m.columns) => {
    for (let i = r0; i < r1; i++) for (let j = c0; j < c1; j++) { inside(m, i, j); m.rows[i][j] = v }
  }),
  'matrix.add_row': mwrite('row?, array_id?', (m, i = m.rows.length, array) => {
    const line = lineFor(array, m.columns)
    if (m.rows.length > 0 && line.length !== m.columns) throw new PineError('The array needs one element for each column of the matrix')
    m.columns = line.length
    m.rows.splice(i, 0, line)
  }),
  'matrix.add_col': mwrite('column?, array_id?', (m, j = m.columns, array) => {
    const line = lineFor(array, m.rows.length)
    if (m.rows.length === 0) m.rows = line.map(() => [])
    if (line.length !== m.rows.length) throw new PineError('The array needs one element for each row of the matrix')
    m.rows.forEach((r, i) => { r.splice(j, 0, line[i]) })
    m.columns++
  }),
  'matrix.remove_row': mwrite('row?', (m, i = m.rows.length - 1) => { inside(m, i, 0); return new PineArray(m.rows.splice(i, 1)[0]) }),
  'matrix.remove_col': mwrite('column?', (m, j = m.columns - 1) => {
    inside(m, 0, j)
    m.columns--
    return new PineArray(m.rows.map(r => r.splice(j, 1)[0]))
  }),
  'matrix.swap_rows': mwrite('row1, row2', (m, a, b) => { inside(m, a, 0); inside(m, b, 0); [m.rows[a], m.rows[b]] = [m.rows[b], m.rows[a]] }),
  'matrix.swap_columns': mwrite('column1, column2', (m, a, b) => { inside(m, 0, a); inside(m, 0, b); m.rows.forEach(r => { [r[a], r[b]] = [r[b], r[a]] }) }),
  'matrix.reverse': mwrite('', m => { m.rows.reverse().forEach(r => { r.reverse() }) }),
  'matrix.sort': mwrite('column?, order?, sort_field?', (m, j = 0, order, field) => {
    const sign = order === 'order.descending' ? -1 : 1
    const key = sortKey(field)
    m.rows.sort((a, b) => sign * compare(key(a[j]), key(b[j])))
  }),
  'matrix.reshape': mwrite('rows, columns', (m, rows, columns) => {
    const all = m.rows.flat()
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
