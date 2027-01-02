/**
 * Inverses, singular values and eigenvalues of matrices. Results depend on the
 * order of the steps: signs and sizes of eigenvectors do, and the last digits
 * of everything. These are the steps of the well-known routines of EISPACK and
 * JAMA (both in the public domain) in the form that gives TradingView's results.
 */
import { PineError } from '../values'

export type Grid = number[][]

const { abs, max, min, sqrt } = Math
/** Distance from 1 to the next number, and half of it. */
const EPS = 2 ** -52
const HALF_EPS = 2 ** -53
const TINY = 2 ** -966
const SPLIT = 1e-12

const zeros = (rows: number, columns: number): Grid => Array.from({ length: rows }, () => new Array<number>(columns).fill(0))
const copy = (a: Grid): Grid => a.map(r => r.slice())
export const identity = (n: number): Grid => zeros(n, n).map((r, i) => { r[i] = 1; return r })
export const turned = (a: Grid): Grid => (a[0] ?? []).map((_, j) => a.map(r => r[j]))
const hypot = (x: number, y: number): number => sqrt(x * x + y * y)

/** The product of two matrices. With `block`, so many terms are added up at a time. */
export function times (a: Grid, b: Grid, block = Infinity): Grid {
  return a.map(r => (b[0] ?? []).map((_, j) => {
    let total = 0
    let part = 0
    for (let k = 0; k < b.length; k++) {
      if (k > 0 && k % block === 0) { total += part; part = 0 }
      part += r[k] * b[k][j]
    }
    return total + part
  }))
}

/**
 * Bring a square matrix into upper triangular form, and do the same to `b`.
 * Gives the determinant, or 0 when there is a pivot below `least`.
 */
function eliminate (a: Grid, b: Grid, least: number): number {
  const n = a.length
  let det = 1
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (abs(a[r][c]) > abs(a[p][c])) p = r
    if (abs(a[p][c]) < least || a[p][c] === 0) return 0
    if (p !== c) {
      for (const g of [a, b]) [g[p], g[c]] = [g[c], g[p]]
      det = -det
    }
    const pivot = a[c][c]
    det *= pivot
    for (let r = c + 1; r < n; r++) {
      const k = a[r][c] / pivot
      for (let j = c + 1; j < n; j++) a[r][j] -= k * a[c][j]
      for (let j = 0; j < b[r].length; j++) b[r][j] -= b[c][j] * k
    }
  }
  return det
}

export const determinant = (a: Grid): number => eliminate(copy(a), a.map(() => []), 0)

/** The inverse of a square matrix, or null when there is none. */
export function inverse (m: Grid): Grid | null {
  const a = copy(m)
  const b = identity(a.length)
  if (eliminate(a, b, 1e-11) === 0) return null
  for (let c = a.length - 1; c >= 0; c--) {
    b[c] = b[c].map(v => v / a[c][c])
    for (let r = 0; r < c; r++) for (let j = 0; j < a.length; j++) b[r][j] -= b[c][j] * a[r][c]
  }
  return b
}

/** The Moore-Penrose inverse. */
export function pseudoInverse (a: Grid): Grid {
  const rows = a.length
  const columns = a[0]?.length ?? 0
  if (rows === 0 || columns === 0) return zeros(columns, rows)
  if (rows === columns) {
    const exact = inverse(a)
    if (exact !== null) return exact
  } else if (rows < columns) {
    const t = turned(a)
    const middle = inverse(times(a, t))
    if (middle !== null) return times(t, middle)
  }
  // Of a wide matrix, take the one on its side; its vectors then change places.
  const wide = rows < columns
  const { s, u: left, v: right } = singular(wide ? turned(a) : copy(a))
  const [u, v] = wide ? [right, left] : [left, right]
  const least = max(max(rows, columns) * s[0] * EPS, 2 ** -511)
  const scaled = turned(u).map((r, i) => r.map(x => x * (s[i] > least ? 1 / s[i] : 0)))
  return times(v, scaled, v.length * s.length > 4096 ? 52 : Infinity)
}

/** Reflect column `j` by the vector in column `k`, both from row `from` on. */
function reflect (g: Grid, k: number, j: number, from: number): void {
  let t = 0
  for (let i = from; i < g.length; i++) t += g[i][k] * g[i][j]
  t = -t / g[from][k]
  for (let i = from; i < g.length; i++) g[i][j] += t * g[i][k]
}

/** Turn the plane of two columns. */
function rotate (g: Grid, i: number, j: number, cs: number, sn: number): void {
  for (const r of g) {
    const t = cs * r[i] + sn * r[j]
    r[j] = -sn * r[i] + cs * r[j]
    r[i] = t
  }
}

const swap = (g: Grid, i: number, j: number): void => { for (const r of g) [r[i], r[j]] = [r[j], r[i]] }

/** Singular values, largest first, and the vectors of both sides. There are at least as many rows as columns. */
function singular (a: Grid): { s: number[], u: Grid, v: Grid } {
  const m = a.length
  const n = a[0].length
  const s = new Array<number>(n).fill(0)
  const e = new Array<number>(n).fill(0)
  const u = zeros(m, n)
  const v = zeros(n, n)

  // Two diagonals are all that is left after reflecting columns and rows in turn.
  const downs = min(m - 1, n)
  const acrosses = max(0, n - 2)
  for (let k = 0; k < max(downs, acrosses); k++) {
    if (k < downs) {
      for (let i = k; i < m; i++) s[k] = hypot(s[k], a[i][k])
      if (s[k] !== 0) {
        if (a[k][k] < 0) s[k] = -s[k]
        for (let i = k; i < m; i++) a[i][k] /= s[k]
        a[k][k] += 1
      }
      s[k] = -s[k]
    }
    for (let j = k + 1; j < n; j++) {
      if (k < downs && s[k] !== 0) reflect(a, k, j, k)
      e[j] = a[k][j]
    }
    if (k < downs) for (let i = k; i < m; i++) u[i][k] = a[i][k]
    if (k >= acrosses) continue
    e[k] = 0
    for (let i = k + 1; i < n; i++) e[k] = hypot(e[k], e[i])
    if (e[k] !== 0) {
      if (e[k + 1] < 0) e[k] = -e[k]
      for (let i = k + 1; i < n; i++) e[i] /= e[k]
      e[k + 1] += 1
    }
    e[k] = -e[k]
    if (e[k] !== 0) {
      const sums = a.map((r, i) => { let t = 0; if (i > k) for (let j = k + 1; j < n; j++) t += e[j] * r[j]; return t })
      for (let j = k + 1; j < n; j++) {
        const t = -e[j] / e[k + 1]
        for (let i = k + 1; i < m; i++) a[i][j] += t * sums[i]
      }
    }
    for (let i = k + 1; i < n; i++) v[i][k] = e[i]
  }
  if (downs < n) s[downs] = a[downs][downs]
  if (acrosses + 1 < n) e[acrosses] = a[acrosses][n - 1]
  e[n - 1] = 0

  for (let k = n - 1; k >= 0; k--) {
    if (k < downs && s[k] !== 0) {
      for (let j = k + 1; j < n; j++) reflect(u, k, j, k)
      for (let i = k; i < m; i++) u[i][k] = -u[i][k]
      u[k][k] = 1 + u[k][k]
    } else {
      for (const r of u) r[k] = 0
      u[k][k] = 1
    }
    if (k < acrosses && e[k] !== 0) for (let j = k + 1; j < n; j++) reflect(v, k, j, k + 1)
    for (const r of v) r[k] = 0
    v[k][k] = 1
  }

  for (let p = n; p > 0;) {
    // Look for a value next to the diagonal, or on it, that is as good as zero.
    let k = p - 2
    for (; k >= 0; k--) if (!(abs(e[k]) > TINY + EPS * (abs(s[k]) + abs(s[k + 1])))) { e[k] = 0; break }
    let ks = p - 1
    if (k < p - 2) {
      for (; ks > k; ks--) {
        const t = abs(e[ks]) + (ks !== k + 1 ? abs(e[ks - 1]) : 0)
        if (abs(s[ks]) <= TINY + EPS * t) { s[ks] = 0; break }
      }
    }
    if (k === p - 2) {
      // One more value is done: make it positive and move it to its place.
      k++
      if (s[k] <= 0) {
        s[k] = s[k] < 0 ? -s[k] : 0
        for (const r of v) r[k] = -r[k]
      }
      for (; k < n - 1 && !(s[k] >= s[k + 1]); k++) {
        [s[k], s[k + 1]] = [s[k + 1], s[k]]
        swap(v, k, k + 1)
        swap(u, k, k + 1)
      }
      p--
    } else if (ks === k) {
      k++
      const scale = max(abs(s[p - 1]), abs(s[p - 2]), abs(e[p - 2]), abs(s[k]), abs(e[k]))
      const [sp, before, ep, sk, ek] = [s[p - 1], s[p - 2], e[p - 2], s[k], e[k]].map(x => x / scale)
      const b = ((before + sp) * (before - sp) + ep * ep) / 2
      const c = (sp * ep) * (sp * ep)
      let shift = 0
      if (b !== 0 || c !== 0) {
        shift = sqrt(b * b + c)
        shift = c / (b + (b < 0 ? -shift : shift))
      }
      let f = (sk + sp) * (sk - sp) + shift
      let g = sk * ek
      for (let j = k; j < p - 1; j++) {
        let t = hypot(f, g)
        let cs = f / t
        let sn = g / t
        if (j !== k) e[j - 1] = t
        f = cs * s[j] + sn * e[j]
        e[j] = cs * e[j] - sn * s[j]
        g = sn * s[j + 1]
        s[j + 1] = cs * s[j + 1]
        rotate(v, j, j + 1, cs, sn)
        t = hypot(f, g)
        cs = f / t
        sn = g / t
        s[j] = t
        f = cs * e[j] + sn * s[j + 1]
        s[j + 1] = -sn * e[j] + cs * s[j + 1]
        g = sn * e[j + 1]
        e[j + 1] = cs * e[j + 1]
        rotate(u, j, j + 1, cs, sn)
      }
      e[p - 2] = f
    } else if (ks === p - 1) {
      let f = e[p - 2]
      e[p - 2] = 0
      for (let j = p - 2; j > k; j--) {
        const t = hypot(s[j], f)
        const cs = s[j] / t
        const sn = f / t
        s[j] = t
        if (j !== k + 1) {
          f = -sn * e[j - 1]
          e[j - 1] = cs * e[j - 1]
        }
        rotate(v, j, p - 1, cs, sn)
      }
    } else {
      let f = e[ks]
      e[ks] = 0
      for (let j = ks + 1; j < p; j++) {
        const t = hypot(s[j], f)
        const cs = s[j] / t
        const sn = f / t
        s[j] = t
        f = -sn * e[j]
        e[j] = cs * e[j]
        rotate(u, j, ks, cs, sn)
      }
    }
  }
  return { s, u, v }
}

/** The eigenvalues of a square matrix, of complex ones the real part, and the eigenvectors in columns. */
export function eigen (a: Grid): { values: number[], vectors: Grid } {
  const n = a.length
  const close = 10 * n * n * HALF_EPS
  const symmetric = a.every((r, i) => r.every((x, j) => abs(x - a[j][i]) <= max(abs(x), abs(a[j][i])) * close))
  return symmetric ? symmetricEigen(copy(a)) : generalEigen(copy(a))
}

const lost = (): PineError => new PineError('The eigenvalues of this matrix cannot be found')

/** Set numbers to zero that are nothing next to the largest one. */
function cleared (lists: number[][], orEqual: boolean): void {
  const least = HALF_EPS * max(0, ...lists.flat().map(abs))
  for (const list of lists) list.forEach((x, i) => { if (abs(x) < least || (orEqual && abs(x) === least)) list[i] = 0 })
}

/** Largest eigenvalue first. */
function symmetricEigen (h: Grid): { values: number[], vectors: Grid } {
  const n = h.length
  const d = h.map((r, i) => r[i])
  const e = new Array<number>(n).fill(0)
  // Reflect the matrix until only the diagonal and the ones next to it are left.
  for (let k = 0; k < n - 1; k++) {
    const v = h[k]
    d[k] = v[k]
    let size = 0
    for (let j = k + 1; j < n; j++) size += v[j] * v[j]
    const alpha = v[k + 1] > 0 ? -sqrt(size) : sqrt(size)
    e[k] = alpha
    if (alpha === 0) continue
    v[k + 1] -= alpha
    const beta = -1 / (alpha * v[k + 1])
    const z = new Array<number>(n).fill(0)
    let gamma = 0
    for (let i = k + 1; i < n; i++) {
      let above = 0
      for (let j = k + 1; j < i; j++) above += h[j][i] * v[j]
      let rest = h[i][i] * v[i]
      for (let j = i + 1; j < n; j++) rest += h[i][j] * v[j]
      z[i] = beta * (above + rest)
      gamma += z[i] * v[i]
    }
    gamma *= beta / 2
    for (let i = k + 1; i < n; i++) z[i] -= gamma * v[i]
    for (let i = k + 1; i < n; i++) for (let j = i; j < n; j++) h[i][j] -= v[i] * z[j] + z[i] * v[j]
  }
  d[n - 1] = h[n - 1][n - 1]

  const q = zeros(n, n)
  for (let k = n - 1; k > 0; k--) {
    const v = h[k - 1]
    q[k][k] = 1
    if (v[k] === 0) continue
    const inv = 1 / (e[k - 1] * v[k])
    let beta = 1 / e[k - 1]
    q[k][k] = 1 + beta * v[k]
    for (let i = k + 1; i < n; i++) q[i][k] = beta * v[i]
    for (let j = k + 1; j < n; j++) {
      beta = 0
      for (let i = k + 1; i < n; i++) beta += q[i][j] * v[i]
      beta *= inv
      q[k][j] = beta * v[k]
      for (let i = k + 1; i < n; i++) q[i][j] += beta * v[i]
    }
  }
  q[0][0] = 1
  cleared([d, e], true)

  // Turn planes until the numbers next to the diagonal are gone.
  for (let j = 0; j < n; j++) {
    for (let round = 0; ; round++) {
      let m = j
      for (; m < n - 1; m++) { const near = abs(d[m]) + abs(d[m + 1]); if (abs(e[m]) + near === near) break }
      if (m === j) break
      if (round === 30) throw lost()
      let g = (d[j + 1] - d[j]) / (2 * e[j])
      let t = sqrt(1 + g * g)
      g = d[m] - d[j] + e[j] / (g < 0 ? g - t : g + t)
      let u = 0
      let s = 1
      let c = 1
      let i = m - 1
      for (; i >= j; i--) {
        const p = s * e[i]
        const b = c * e[i]
        if (abs(p) >= abs(g)) {
          c = g / p
          t = sqrt(c * c + 1)
          e[i + 1] = p * t
          s = 1 / t
          c *= s
        } else {
          s = p / g
          t = sqrt(s * s + 1)
          e[i + 1] = g * t
          c = 1 / t
          s *= c
        }
        if (e[i + 1] === 0) {
          d[i + 1] -= u
          e[m] = 0
          break
        }
        g = d[i + 1] - u
        t = (d[i] - g) * s + 2 * c * b
        u = s * t
        d[i + 1] = g + u
        g = c * t - b
        for (const r of q) {
          const x = r[i + 1]
          r[i + 1] = s * r[i] + c * x
          r[i] = c * r[i] - s * x
        }
      }
      if (t === 0 && i >= j) continue
      d[j] -= u
      e[j] = g
      e[m] = 0
    }
  }
  for (let i = 0; i < n; i++) {
    let k = i
    for (let j = i + 1; j < n; j++) if (d[j] > d[k]) k = j
    if (k === i) continue
    ;[d[i], d[k]] = [d[k], d[i]]
    swap(q, i, k)
  }
  cleared([d], false)
  return { values: d, vectors: q }
}

/** Reflect a matrix until there is nothing below the numbers under the diagonal. `p` gets the reflections. */
function hessenberg (h: Grid): Grid {
  const n = h.length
  const ort = new Array<number>(n).fill(0)
  for (let m = 1; m < n - 1; m++) {
    let scale = 0
    for (let i = m; i < n; i++) scale += abs(h[i][m - 1])
    if (!(scale > 5e-324)) continue
    let size = 0
    for (let i = n - 1; i >= m; i--) {
      ort[i] = h[i][m - 1] / scale
      size += ort[i] * ort[i]
    }
    const g = ort[m] > 0 ? -sqrt(size) : sqrt(size)
    size -= ort[m] * g
    ort[m] -= g
    for (let j = m; j < n; j++) {
      let f = 0
      for (let i = n - 1; i >= m; i--) f += ort[i] * h[i][j]
      f /= size
      for (let i = m; i < n; i++) h[i][j] -= f * ort[i]
    }
    for (let i = 0; i < n; i++) {
      let f = 0
      for (let j = n - 1; j >= m; j--) f += ort[j] * h[i][j]
      f /= size
      for (let j = m; j < n; j++) h[i][j] -= f * ort[j]
    }
    ort[m] = scale * ort[m]
    h[m][m - 1] = scale * g
  }
  const p = identity(n)
  for (let m = n - 2; m > 0; m--) {
    if (h[m][m - 1] === 0) continue
    for (let i = m + 1; i < n; i++) ort[i] = h[i][m - 1]
    for (let j = m; j < n; j++) {
      let g = 0
      for (let i = m; i < n; i++) g += ort[i] * p[i][j]
      g = g / ort[m] / h[m][m - 1]
      for (let i = m; i < n; i++) p[i][j] += g * ort[i]
    }
  }
  h.forEach((r, i) => { for (let j = 0; j < i - 1; j++) r[j] = 0 })
  return p
}

const normOf = (t: Grid): number => {
  let sum = 0
  t.forEach((r, i) => { for (let j = max(0, i - 1); j < r.length; j++) sum += abs(r[j]) })
  return sum
}

/** Bring a matrix into blocks of one or two on the diagonal with nothing below them. Gives the turns it took. */
function schur (t: Grid): Grid {
  const n = t.length
  const p = hessenberg(t)
  const norm = normOf(t)
  let moved = 0
  let round = 0
  for (let iu = n - 1; iu >= 0;) {
    let il = iu
    for (; il > 0; il--) {
      let s = abs(t[il - 1][il - 1]) + abs(t[il][il])
      if (s === 0) s = norm
      if (abs(t[il][il - 1]) < HALF_EPS * s) break
    }
    if (il === iu) {
      t[iu][iu] += moved
      iu--
      round = 0
      continue
    }
    if (il === iu - 1) {
      const half = (t[iu - 1][iu - 1] - t[iu][iu]) / 2
      const square = half * half + t[iu][iu - 1] * t[iu - 1][iu]
      t[iu][iu] += moved
      t[iu - 1][iu - 1] += moved
      if (square >= 0) {
        // Two real values: turn the block so that there is a zero below the diagonal.
        const z = half >= 0 ? half + sqrt(square) : half - sqrt(square)
        const x = t[iu][iu - 1]
        const s = abs(x) + abs(z)
        const r = sqrt(x / s * (x / s) + z / s * (z / s))
        const sn = x / s / r
        const cs = z / s / r
        for (let j = iu - 1; j < n; j++) {
          const w = t[iu - 1][j]
          t[iu - 1][j] = cs * w + sn * t[iu][j]
          t[iu][j] = cs * t[iu][j] - sn * w
        }
        for (const r of [...t.slice(0, iu + 1), ...p]) {
          const w = r[iu - 1]
          r[iu - 1] = cs * w + sn * r[iu]
          r[iu] = cs * r[iu] - sn * w
        }
      }
      iu -= 2
      round = 0
      continue
    }

    let x = t[iu][iu]
    let y = t[iu - 1][iu - 1]
    let w = t[iu][iu - 1] * t[iu - 1][iu]
    if (round === 10) {
      // Against going round in circles: shift by something else.
      moved += x
      for (let i = 0; i <= iu; i++) t[i][i] -= x
      const s = abs(t[iu][iu - 1]) + abs(t[iu - 1][iu - 2])
      x = y = 0.75 * s
      w = -0.4375 * s * s
    }
    if (round === 30) {
      let s = (y - x) / 2
      s = s * s + w
      if (s > 0) {
        s = y < x ? -sqrt(s) : sqrt(s)
        s = x - w / ((y - x) / 2 + s)
        for (let i = 0; i <= iu; i++) t[i][i] -= s
        moved += s
        x = y = w = 0.964
      }
    }
    if (++round > 100) throw lost()

    let im = iu - 2
    let h: number[] = []
    for (; ; im--) {
      const z = t[im][im]
      const r = x - z
      const s = y - z
      h = [(r * s - w) / t[im + 1][im] + t[im][im + 1], t[im + 1][im + 1] - z - r - s, t[im + 2][im + 1]]
      if (im === il) break
      if (abs(t[im][im - 1]) * (abs(h[1]) + abs(h[2])) < HALF_EPS * (abs(h[0]) * (abs(t[im - 1][im - 1]) + abs(z) + abs(t[im + 1][im + 1])))) break
    }
    sweep(t, p, il, im, iu, h)
  }
  return p
}

/** One sweep with two shifts over the rows `il` to `iu`. */
function sweep (t: Grid, p: Grid, il: number, im: number, iu: number, h: number[]): void {
  let [f, q, r] = h
  for (let k = im; k < iu; k++) {
    const three = k !== iu - 1
    let x = 0
    if (k !== im) {
      f = t[k][k - 1]
      q = t[k + 1][k - 1]
      r = three ? t[k + 2][k - 1] : 0
      x = abs(f) + abs(q) + abs(r)
      if (x <= HALF_EPS) continue
      f /= x
      q /= x
      r /= x
    }
    const s = f < 0 ? -sqrt(f * f + q * q + r * r) : sqrt(f * f + q * q + r * r)
    if (s === 0) continue
    if (k !== im) t[k][k - 1] = -s * x
    else if (il !== im) t[k][k - 1] = -t[k][k - 1]
    f += s
    x = f / s
    const y = q / s
    const z = r / s
    q /= f
    r /= f
    for (let j = k; j < t.length; j++) {
      let sum = t[k][j] + q * t[k + 1][j]
      if (three) {
        sum += r * t[k + 2][j]
        t[k + 2][j] -= sum * z
      }
      t[k][j] -= sum * x
      t[k + 1][j] -= sum * y
    }
    for (const row of [...t.slice(0, min(iu, k + 3) + 1), ...p]) {
      let sum = x * row[k] + y * row[k + 1]
      if (three) {
        sum += z * row[k + 2]
        row[k + 2] -= sum * r
      }
      row[k] -= sum
      row[k + 1] -= sum * q
    }
  }
  for (let i = im + 2; i <= iu; i++) {
    t[i][i - 2] = 0
    if (i > im + 2) t[i][i - 3] = 0
  }
}

/** (a + bi) / (c + di). */
function divide (a: number, b: number, c: number, d: number): [number, number] {
  if (abs(c) < abs(d)) {
    const q = c / d
    const by = c * q + d
    return [(a * q + b) / by, (b * q - a) / by]
  }
  const q = d / c
  const by = d * q + c
  return [(b * q + a) / by, (b - a * q) / by]
}

/** Eigenvalues in the order they are on the diagonal at the end. */
function generalEigen (t: Grid): { values: number[], vectors: Grid } {
  const n = t.length
  const p = schur(t)
  const re = new Array<number>(n).fill(0)
  const im = new Array<number>(n).fill(0)
  for (let i = 0; i < n; i++) {
    if (i === n - 1 || abs(t[i + 1][i]) <= SPLIT) {
      re[i] = t[i][i]
      continue
    }
    const x = t[i + 1][i + 1]
    const half = 0.5 * (t[i][i] - x)
    const z = sqrt(abs(half * half + t[i + 1][i] * t[i][i + 1]))
    re[i] = re[i + 1] = x + half
    im[i] = z
    im[++i] = -z
  }
  const norm = normOf(t)
  if (!(norm > SPLIT)) throw lost()

  // Vectors of the matrix in blocks, from the last row up. They go in the columns of `t`.
  const shrink = (size: number, from: number, to: number, columns: number[]): void => {
    if (HALF_EPS * size * size > 1) for (let j = from; j <= to; j++) for (const c of columns) t[j][c] /= size
  }
  let r = 0
  let s = 0
  let z = 0
  for (let k = n - 1; k >= 0; k--) {
    const value = re[k]
    const q = im[k]
    if (q === 0) {
      let last = k
      t[k][k] = 1
      for (let i = k - 1; i >= 0; i--) {
        const w = t[i][i] - value
        r = 0
        for (let j = last; j <= k; j++) r += t[i][j] * t[j][k]
        if (im[i] < -SPLIT) {
          z = w
          s = r
          continue
        }
        last = i
        if (im[i] === 0) t[i][k] = w !== 0 ? -r / w : -r / (HALF_EPS * norm)
        else {
          const x = t[i][i + 1]
          const y = t[i + 1][i]
          const by = (re[i] - value) * (re[i] - value) + im[i] * im[i]
          const first = (x * s - z * r) / by
          t[i][k] = first
          t[i + 1][k] = abs(x) > abs(z) ? (-r - w * first) / x : (-s - y * first) / z
        }
        shrink(abs(t[i][k]), i, k, [k])
      }
    } else if (q < 0) {
      // The columns before and at k are the real and the imaginary part.
      const j0 = k - 1
      let last = j0
      ;[t[j0][j0], t[j0][k]] = abs(t[k][j0]) > abs(t[j0][k])
        ? [q / t[k][j0], -(t[k][k] - value) / t[k][j0]]
        : divide(0, -t[j0][k], t[j0][j0] - value, q)
      t[k][j0] = 0
      t[k][k] = 1
      for (let i = k - 2; i >= 0; i--) {
        let ra = 0
        let sa = 0
        for (let j = last; j <= k; j++) {
          ra += t[i][j] * t[j][j0]
          sa += t[i][j] * t[j][k]
        }
        const w = t[i][i] - value
        if (im[i] < -SPLIT) {
          z = w
          r = ra
          s = sa
          continue
        }
        last = i
        if (im[i] === 0) [t[i][j0], t[i][k]] = divide(-ra, -sa, w, q)
        else {
          const x = t[i][i + 1]
          const y = t[i + 1][i]
          let vr = (re[i] - value) * (re[i] - value) + im[i] * im[i] - q * q
          const vi = (re[i] - value) * 2 * q
          if (vr === 0 && vi === 0) vr = HALF_EPS * norm * (abs(w) + abs(q) + abs(x) + abs(y) + abs(z))
          const [a, b] = divide(x * r - z * ra + q * sa, x * s - z * sa - q * ra, vr, vi)
          t[i][j0] = a
          t[i][k] = b
          ;[t[i + 1][j0], t[i + 1][k]] = abs(x) > abs(z) + abs(q)
            ? [(-ra - w * a + q * b) / x, (-sa - w * b - q * a) / x]
            : divide(-r - y * a, -s - y * b, z, q)
        }
        shrink(max(abs(t[i][j0]), abs(t[i][k])), i, k, [j0, k])
      }
    }
  }
  const vectors = p.map(row => row.map((_, j) => { let sum = 0; for (let k = 0; k <= j; k++) sum += row[k] * t[k][j]; return sum }))
  return { values: re, vectors }
}
