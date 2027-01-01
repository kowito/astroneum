import type { Arg, Expr, Param, Stmt } from './ast'
import { collections } from './builtins/collections'
import { SOURCES, constants, core, series, variables, withTransparency } from './builtins/core'
import { def, parseParams, type Builtin, type BuiltinParam, type Builtins } from './builtins/define'
import { drawingLists, drawings } from './builtins/drawing'
import { isTrue, ta, taSeries } from './builtins/ta'
import { parse } from './parser'
import type { Frame, Layout, PlotOutput, Runtime } from './runtime'
import type { Site } from './security'
import { NA, PineArray, PineError, PineMap, PineMatrix, PineObject, PlotRef, fitsType, isNa, namespaceOf, type Value } from './values'

/** Evaluates a piece of the script in a frame. */
type Eval = (f: Frame) => Value

export type InputType = 'int' | 'float' | 'bool' | 'string' | 'text_area' | 'source' | 'color' | 'timeframe' | 'session' | 'symbol' | 'price' | 'time'

/** An `input.*()` call of a script, for a settings form. */
export interface InputInfo {
  type: InputType
  title: string
  defval: number | string | boolean
  minval?: number
  maxval?: number
  step?: number
  options?: Array<number | string>
  group?: string
  tooltip?: string
}

export interface ScriptInfo {
  title?: string
  shorttitle?: string
  overlay?: boolean
  format?: string
  precision?: number
}

export interface Program {
  layout: Layout
  run: (f: Frame) => void
}

const BUILTINS: Builtins = { ...core, ...ta, ...collections, ...drawings }
const ALL_SERIES: Record<string, (rt: Runtime, i: number) => Value> = { ...series, ...taSeries }
const ALL_VARIABLES: Record<string, (rt: Runtime) => Value> = { ...variables, ...drawingLists }

// ---------------------------------------------------------------------------
// Calls that need more than their argument values
// ---------------------------------------------------------------------------

const PLOT_TAIL = 'display?, format?, precision?, force_overlay?, transp?'

/** Parameters of the plotting functions, and which of them vary from bar to bar. */
const PLOTS: Record<PlotOutput['kind'], { params: string[], series: string[] }> = {
  plot: {
    params: [`series, title?, color?, linewidth?, style?, trackprice?, histbase?, offset?, join?, editable?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'color']
  },
  plotshape: {
    params: [`series, title?, style?, location?, color?, offset?, text?, textcolor?, editable?, size?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'color', 'textcolor']
  },
  plotchar: {
    params: [`series, title?, char?, location?, color?, offset?, text?, textcolor?, editable?, size?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'color', 'textcolor']
  },
  plotarrow: {
    params: [`series, title?, colorup?, colordown?, offset?, minheight?, maxheight?, editable?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'colorup', 'colordown']
  },
  plotcandle: {
    params: [`open, high, low, close, title?, color?, wickcolor?, editable?, show_last?, bordercolor?, ${PLOT_TAIL}`],
    series: ['open', 'high', 'low', 'close', 'color', 'wickcolor', 'bordercolor']
  },
  plotbar: {
    params: [`open, high, low, close, title?, color?, editable?, show_last?, ${PLOT_TAIL}`],
    series: ['open', 'high', 'low', 'close', 'color']
  },
  hline: { params: ['price, title?, color?, linestyle?, linewidth?, editable?, display?'], series: [] },
  bgcolor: { params: ['color, offset?, editable?, show_last?, title?, display?, force_overlay?, transp?'], series: ['color'] },
  barcolor: { params: ['color, offset?, editable?, show_last?, title?, display?, transp?'], series: ['color'] },
  fill: {
    params: [
      'plot1, plot2, color?, title?, editable?, show_last?, fillgaps?, display?, transp?',
      'hline1, hline2, color?, title?, editable?, fillgaps?, display?, transp?',
      'plot1, plot2, top_value, bottom_value, top_color, bottom_color, title?, display?, fillgaps?, editable?'
    ],
    series: ['color', 'top_value', 'bottom_value', 'top_color', 'bottom_color']
  }
}

const INPUT_TAIL = 'tooltip?, inline?, group?, confirm?, display?'
const NUMBER_INPUT = [`defval, title?, minval?, maxval?, step?, ${INPUT_TAIL}`, `defval, title?, options?, ${INPUT_TAIL}`]
const CHOICE_INPUT = [`defval, title?, options?, ${INPUT_TAIL}`]
const PLAIN_INPUT = [`defval, title?, ${INPUT_TAIL}`]
const INPUTS: Record<string, string[]> = {
  input: [`defval, title?, ${INPUT_TAIL.replace('confirm?, ', '')}`],
  'input.int': NUMBER_INPUT,
  'input.float': NUMBER_INPUT,
  'input.string': CHOICE_INPUT,
  'input.timeframe': CHOICE_INPUT,
  'input.session': CHOICE_INPUT,
  'input.bool': PLAIN_INPUT,
  'input.source': PLAIN_INPUT,
  'input.color': PLAIN_INPUT,
  'input.symbol': PLAIN_INPUT,
  'input.price': PLAIN_INPUT,
  'input.time': PLAIN_INPUT,
  'input.text_area': PLAIN_INPUT
}

const INDICATOR = ['title, shorttitle?, overlay?, format?, precision?, scale?, max_bars_back?, timeframe?, timeframe_gaps?, explicit_plot_zorder?, max_lines_count?, max_labels_count?, max_boxes_count?, max_polylines_count?, calc_bars_count?, dynamic_requests?, behind_chart?']
const SECURITY = ['symbol, timeframe, expression, gaps?, lookahead?, ignore_invalid_symbol?, currency?, calc_bars_count?']
const LOWER_TF = ['symbol, timeframe, expression, ignore_invalid_symbol?, currency?, ignore_invalid_timeframe?, calc_bars_count?']

const NAMESPACES = new Set([...Object.keys(BUILTINS), ...Object.keys(ALL_SERIES), ...Object.keys(ALL_VARIABLES), ...Object.keys(constants), 'input.', 'request.', 'strategy.', 'earnings.', 'dividends.', 'splits.']
  .filter(name => name.includes('.')).map(name => name.slice(0, name.indexOf('.'))))
const METHOD_NAMESPACES = ['array', 'map', 'matrix', 'line', 'label', 'box', 'table', 'linefill', 'polyline']
const DRAWING_NAMESPACES = new Set(['line', 'label', 'box', 'table', 'linefill', 'polyline'])

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

interface Variable {
  slot: number
  layout: Layout
  /** Index of its history buffer, or -1 while nothing looks back at it. */
  hist: number
  /** Its value when it is an int constant. */
  constant: number | null
}

interface Scope {
  vars: Map<string, Variable>
  parent: Scope | null
  layout: Layout
}

interface UserFunction {
  name: string
  layout: Layout
  params: Array<{ name: string, type: string | null, value: Eval | null, variable: Variable }>
  body: Eval
}

interface UserType { name: string, fields: Param[], defaults: Array<Eval | null> }

const newLayout = (): Layout => ({ slots: 0, sites: 0, hists: [] })

/** `ta.sma` for the expression `ta.sma`, or null when it is not a plain dotted name. */
function dotted (x: Expr): string | null {
  if (x.k === 'id') return x.name
  if (x.k !== 'member') return null
  const left = dotted(x.obj)
  return left === null ? null : `${left}.${x.name}`
}

const rootOf = (x: Expr): Expr => x.k === 'member' ? rootOf(x.obj) : x

/** Turn a script into a function that calculates one bar. Throws a PineError with the line of the first mistake. */
export function compile (source: string): Program {
  return new Compiler().program(parse(source))
}

class Compiler {
  private readonly layout = newLayout()
  private readonly globals: Scope = { vars: new Map(), parent: null, layout: this.layout }
  private readonly functions = new Map<string, UserFunction>()
  private readonly methods = new Map<string, UserFunction[]>()
  private readonly types = new Map<string, UserType>()
  private readonly reassigned = new Set<string>()
  private plots = 0
  private inputs = 0
  private declared = false
  /** Name of the variable being declared: the title of an input that has none. */
  private target = ''

  program (stmts: Stmt[]): Program {
    this.findReassigned(stmts)
    const run = this.block(stmts, this.globals)
    if (!this.declared) throw new PineError('The script needs a call to indicator()', 1)
    return { layout: this.layout, run }
  }

  /** Names assigned with `:=` anywhere: they are not constants. */
  private findReassigned (node: unknown): void {
    if (Array.isArray(node)) { node.forEach(n => { this.findReassigned(n) }); return }
    if (typeof node !== 'object' || node === null) return
    const s = node as Stmt
    if (s.k === 'assign' && s.target.k === 'id') this.reassigned.add(s.target.name)
    Object.values(node).forEach(n => { this.findReassigned(n) })
  }

  // --- scopes --------------------------------------------------------------

  private inner (scope: Scope): Scope {
    return { vars: new Map(), parent: scope, layout: scope.layout }
  }

  private lookup (name: string, scope: Scope | null): Variable | null {
    for (let s = scope; s !== null; s = s.parent) {
      const v = s.vars.get(name)
      if (v !== undefined) return v
    }
    return null
  }

  private declare (name: string, scope: Scope, line: number): Variable {
    if (name !== '_' && scope.vars.has(name)) throw new PineError(`'${name}' is already declared; use ':=' to change it`, line)
    const v: Variable = { slot: scope.layout.slots++, layout: scope.layout, hist: -1, constant: null }
    scope.vars.set(name, v)
    return v
  }

  private history (v: Variable): number {
    if (v.hist < 0) v.hist = v.layout.hists.push(v.slot) - 1
    return v.hist
  }

  /** Store a value in the frame `v` belongs to. */
  private store (v: Variable): (f: Frame, value: Value) => Value {
    const { slot } = v
    return (f, value) => {
      if (value === undefined) value = NA
      f.v[slot] = value
      if (v.hist >= 0) f.seen[v.hist] = true
      return value
    }
  }

  private load (v: Variable, scope: Scope): Eval {
    const { slot } = v
    // A script can name a variable before the block declaring it ran.
    if (v.layout === scope.layout) return f => f.v[slot] ?? NA
    return f => f.g.v[slot] ?? NA
  }

  // --- statements ----------------------------------------------------------

  private block (stmts: Stmt[], scope: Scope): Eval {
    const steps: Eval[] = []
    const lines: number[] = []
    for (const s of stmts) {
      const step = this.located(s.line, () => this.statement(s, scope))
      if (step === null) continue
      steps.push(step)
      lines.push(s.line)
    }
    const n = steps.length
    return f => {
      const { rt } = f
      let value: Value = NA
      for (let i = 0; i < n; i++) {
        rt.line = lines[i]
        value = steps[i](f)
        if (rt.flow !== 0) break
      }
      return value === undefined ? NA : value
    }
  }

  /** Add the line to errors that do not have one. */
  private located<T> (line: number, f: () => T): T {
    try {
      return f()
    } catch (e) {
      if (e instanceof PineError && e.line === 0) e.line = line
      throw e
    }
  }

  private statement (s: Stmt, scope: Scope): Eval | null {
    switch (s.k) {
      case 'decl': {
        this.target = s.name
        const value = this.expr(s.value, scope)
        this.target = ''
        const v = this.declare(s.name, scope, s.line)
        const store = this.store(v)
        if (s.mode !== '') {
          // Live bars are always recalculated as a whole, so varip works like var.
          return f => store(f, f.v[v.slot] === undefined ? value(f) : f.v[v.slot])
        }
        if (!this.reassigned.has(s.name)) v.constant = this.constInt(s.value, scope)
        return f => store(f, value(f))
      }
      case 'tupledecl': {
        const value = this.expr(s.value, scope)
        const stores = s.names.map(name => this.store(this.declare(name, scope, s.line)))
        return f => {
          const values: Value = value(f)
          const all = Array.isArray(values)
          if (all && values.length !== stores.length) throw new PineError(`There are ${stores.length} names for ${values.length} values`)
          stores.forEach((store, i) => { store(f, all ? values[i] : NA) })
          return values
        }
      }
      case 'assign': return this.assign(s, scope)
      case 'func': this.func(s); return null
      case 'type': {
        if (this.types.has(s.name)) throw new PineError(`The type '${s.name}' is already declared`, s.line)
        this.types.set(s.name, { name: s.name, fields: s.fields, defaults: s.fields.map(p => p.value === null ? null : this.expr(p.value, this.globals)) })
        return null
      }
      case 'expr': return this.expr(s.x, scope)
      case 'break': return f => { f.rt.flow = 1 }
      case 'continue': return f => { f.rt.flow = 2 }
    }
  }

  private assign (s: Stmt & { k: 'assign' }, scope: Scope): Eval {
    const { target } = s
    const change = (read: Eval): Eval => {
      const value = this.expr(s.value, scope)
      return s.op === ':=' ? value : this.arithmetic(s.op[0], read, value)
    }
    if (target.k === 'id') {
      const v = this.lookup(target.name, scope)
      if (v === null) throw new PineError(`'${target.name}' is not declared; declare it with '=' before changing it`, s.line)
      if (v.layout !== scope.layout) throw new PineError(`A function cannot change the global variable '${target.name}'`, s.line)
      const value = change(this.load(v, scope))
      const store = this.store(v)
      return f => store(f, value(f))
    }
    if (target.k !== 'member') throw new PineError('This cannot be assigned to', s.line)
    const object = this.expr(target.obj, scope)
    const { name } = target
    const value = change(f => fieldOf(object(f), name))
    return f => {
      const o: Value = object(f)
      fieldOf(o, name)
      const v: Value = value(f)
      f.rt.touch(o)
      return o.f[name] = v === undefined ? NA : v
    }
  }

  private func (s: Stmt & { k: 'func' }): void {
    const layout = newLayout()
    const scope: Scope = { vars: new Map(), parent: this.globals, layout }
    const params = s.params.map(p => ({
      name: p.name,
      type: p.type,
      value: p.value === null ? null : this.expr(p.value, this.globals),
      variable: this.declare(p.name, scope, s.line)
    }))
    const fn: UserFunction = { name: s.name, layout, params, body: this.block(s.body, this.inner(scope)) }
    if (s.method) {
      if (params.length === 0) throw new PineError('A method needs a first parameter for the object it is called on', s.line)
      this.methods.set(s.name, [...(this.methods.get(s.name) ?? []), fn])
    }
    if (!s.method || !this.functions.has(s.name)) this.functions.set(s.name, fn)
  }

  // --- expressions ---------------------------------------------------------

  private expr (x: Expr, scope: Scope): Eval {
    return this.located(x.line, () => this.compileExpr(x, scope))
  }

  private compileExpr (x: Expr, scope: Scope): Eval {
    switch (x.k) {
      case 'num': case 'str': case 'bool': case 'color': {
        const { v } = x
        return () => v
      }
      case 'id': return this.identifier(x.name, scope)
      case 'member': return this.member(x, scope)
      case 'call': return this.call(x, scope)
      case 'index': return this.lookBack(x.obj, x.index, scope)
      case 'unary': {
        const v = this.expr(x.x, scope)
        if (x.op === 'not') return f => !isTrue(v(f))
        return x.op === '-' ? f => -v(f) : v
      }
      case 'binary': return this.binary(x, scope)
      case 'ternary': {
        const c = this.expr(x.c, scope)
        const a = this.expr(x.a, scope)
        const b = this.expr(x.b, scope)
        return f => isTrue(c(f)) ? a(f) : b(f)
      }
      case 'tuple': {
        const items = x.items.map(i => this.expr(i, scope))
        return f => items.map(i => i(f))
      }
      case 'if': {
        const c = this.expr(x.c, scope)
        const then = this.block(x.then, this.inner(scope))
        const otherwise = x.else === null ? null : this.block(x.else, this.inner(scope))
        return f => isTrue(c(f)) ? then(f) : otherwise !== null ? otherwise(f) : NA
      }
      case 'switch': {
        const subject = x.subject === null ? null : this.expr(x.subject, scope)
        const cases = x.cases.map(c => ({
          test: c.test === null ? null : this.expr(c.test, scope),
          body: this.block(c.body, this.inner(scope))
        }))
        return f => {
          const v: Value = subject?.(f)
          for (const { test, body } of cases) {
            if (test === null || (subject === null ? isTrue(test(f)) : test(f) === v)) return body(f)
          }
          return NA
        }
      }
      case 'for': return this.forLoop(x, scope)
      case 'forin': return this.forIn(x, scope)
      case 'while': {
        const c = this.expr(x.c, scope)
        const body = this.block(x.body, this.inner(scope))
        return f => {
          const { rt } = f
          const guard = rt.loopGuard()
          let value: Value = NA
          for (let i = 0; isTrue(c(f)); i++) {
            guard(i)
            value = body(f)
            const stop = rt.flow === 1
            rt.flow = 0
            if (stop) break
          }
          return value
        }
      }
    }
  }

  private forLoop (x: Expr & { k: 'for' }, scope: Scope): Eval {
    const from = this.expr(x.from, scope)
    const to = this.expr(x.to, scope)
    const by = x.by === null ? null : this.expr(x.by, scope)
    const inner = this.inner(scope)
    const store = this.store(this.declare(x.name, inner, x.line))
    const body = this.block(x.body, this.inner(inner))
    return f => {
      const { rt } = f
      const start: number = from(f)
      const end: number = to(f)
      const step: number = by === null ? 1 : Math.abs(by(f))
      if (isNa(start) || isNa(end) || isNa(step)) return NA
      if (step === 0) throw new PineError("The step after 'by' cannot be 0")
      const sign = end >= start ? 1 : -1
      const guard = rt.loopGuard()
      let value: Value = NA
      for (let i = 0; ; i++) {
        const at = start + sign * step * i
        if ((end - at) * sign < 0) break
        guard(i)
        store(f, at)
        value = body(f)
        const stop = rt.flow === 1
        rt.flow = 0
        if (stop) break
      }
      return value
    }
  }

  private forIn (x: Expr & { k: 'forin' }, scope: Scope): Eval {
    const of = this.expr(x.of, scope)
    const inner = this.inner(scope)
    const index = x.index === null ? null : this.store(this.declare(x.index, inner, x.line))
    const store = this.store(this.declare(x.name, inner, x.line))
    const body = this.block(x.body, this.inner(inner))
    return f => {
      const { rt } = f
      const list: Value = of(f)
      const guard = rt.loopGuard()
      const keys = list instanceof PineMap ? [...list.m.keys()] : null
      if (keys === null && !(list instanceof PineArray) && !(list instanceof PineMatrix)) throw new PineError(isNa(list) ? 'Cannot loop over na' : "'for ... in' needs an array, a map or a matrix")
      if (keys !== null && index === null) throw new PineError("Loop over a map with 'for [key, value] in map'")
      let value: Value = NA
      for (let i = 0; i < (keys !== null ? keys.length : list instanceof PineArray ? list.a.length : list.rows.length); i++) {
        guard(i)
        index?.(f, keys !== null ? keys[i] : i)
        store(f, keys !== null ? list.m.get(keys[i]) : list instanceof PineArray ? list.a[i] : new PineArray(list.rows[i].slice()))
        value = body(f)
        const stop = rt.flow === 1
        rt.flow = 0
        if (stop) break
      }
      return value
    }
  }

  private identifier (name: string, scope: Scope): Eval {
    const v = this.lookup(name, scope)
    if (v !== null) return this.load(v, scope)
    const builtin = this.builtinValue(name)
    if (builtin !== null) return builtin
    if (this.functions.has(name) || name in BUILTINS) throw new PineError(`'${name}' is a function; call it with parentheses`)
    throw new PineError(`'${name}' is not declared`)
  }

  private builtinValue (name: string): Eval | null {
    if (Object.hasOwn(ALL_SERIES, name)) {
      const at = ALL_SERIES[name]
      return f => at(f.rt, f.rt.bar)
    }
    if (Object.hasOwn(ALL_VARIABLES, name)) {
      const read = ALL_VARIABLES[name]
      return f => read(f.rt)
    }
    if (Object.hasOwn(constants, name)) {
      const value: Value = constants[name]
      return () => value
    }
    return null
  }

  private member (x: Expr & { k: 'member' }, scope: Scope): Eval {
    const name = dotted(x)
    const root = rootOf(x)
    if (name !== null) {
      const builtin = this.builtinValue(name)
      if (builtin !== null) return builtin
      if (root.k === 'id' && this.lookup(root.name, scope) === null && NAMESPACES.has(root.name)) {
        throw new PineError(name in BUILTINS ? `'${name}' is a function; call it with parentheses` : `'${name}' is not supported`)
      }
    }
    const object = this.expr(x.obj, scope)
    return f => fieldOf(object(f), x.name)
  }

  /** `x[n]`: the value `n` bars ago. */
  private lookBack (x: Expr, index: Expr, scope: Scope): Eval {
    const n = this.expr(index, scope)
    const offset = (f: Frame): number => {
      const v: number = n(f)
      if (v < 0) throw new PineError(`Cannot look ${-v} bars into the future with [${v}]`)
      return Math.trunc(v)
    }
    const name = dotted(x)
    const v = x.k === 'id' ? this.lookup(x.name, scope) : null
    if (v === null && name !== null && Object.hasOwn(ALL_SERIES, name)) {
      const at = ALL_SERIES[name]
      return f => {
        const i = f.rt.bar - offset(f)
        return i >= 0 ? at(f.rt, i) : NA
      }
    }
    if (v !== null) {
      const hist = this.history(v)
      const local = v.layout === scope.layout
      return f => {
        const o = offset(f)
        const home = local ? f : f.g
        return o === 0 ? home.v[v.slot] ?? NA : home.h[hist].back(o)
      }
    }
    // Any other expression gets a hidden variable to keep its history.
    const value = this.expr(x, scope)
    const hidden: Variable = { slot: scope.layout.slots++, layout: scope.layout, hist: -1, constant: null }
    const hist = this.history(hidden)
    const store = this.store(hidden)
    return f => {
      const now: Value = store(f, value(f))
      const o = offset(f)
      return o === 0 ? now : f.h[hist].back(o)
    }
  }

  // --- operators -----------------------------------------------------------

  private binary (x: Expr & { k: 'binary' }, scope: Scope): Eval {
    const a = this.expr(x.l, scope)
    const b = this.expr(x.r, scope)
    switch (x.op) {
      // v5 evaluates both sides, so functions on the right see every bar.
      case 'and': return f => { const l = isTrue(a(f)); const r = isTrue(b(f)); return l && r }
      case 'or': return f => { const l = isTrue(a(f)); const r = isTrue(b(f)); return l || r }
      case '==': return f => a(f) === b(f)
      // Comparing with na is never true.
      case '!=': return f => { const l: Value = a(f); const r: Value = b(f); return l !== r && !isNa(l) && !isNa(r) }
      case '<': return f => a(f) < b(f)
      case '>': return f => a(f) > b(f)
      case '<=': return f => a(f) <= b(f)
      case '>=': return f => a(f) >= b(f)
      case '/': {
        // Dividing two int constants drops the remainder in v5; other ints keep it.
        const constant = this.constInt(x, scope)
        if (constant !== null) return () => constant
      }
    }
    return this.arithmetic(x.op, a, b)
  }

  private arithmetic (op: string, a: Eval, b: Eval): Eval {
    switch (op) {
      case '+': return f => {
        const l: Value = a(f)
        const r: Value = b(f)
        if (typeof l === 'number' && typeof r === 'number') return l + r
        return isNa(l) || isNa(r) ? NA : l + r
      }
      case '-': return f => a(f) - b(f)
      case '*': return f => a(f) * b(f)
      case '/': return f => {
        const r: number = b(f)
        const q: number = a(f) / r
        return r === 0 ? NA : q
      }
      case '%': return f => a(f) % b(f)
    }
    throw new PineError(`Unknown operator '${op}'`)
  }

  /** The value of an expression made of int constants only. */
  private constInt (x: Expr, scope: Scope): number | null {
    switch (x.k) {
      case 'num': return x.int ? x.v : null
      case 'id': return this.lookup(x.name, scope)?.constant ?? null
      case 'unary': {
        const v = this.constInt(x.x, scope)
        return v === null || x.op === 'not' ? null : x.op === '-' ? -v : v
      }
      case 'binary': {
        const a = this.constInt(x.l, scope)
        const b = this.constInt(x.r, scope)
        if (a === null || b === null) return null
        switch (x.op) {
          case '+': return a + b
          case '-': return a - b
          case '*': return a * b
          case '/': return b === 0 ? null : Math.trunc(a / b)
          case '%': return b === 0 ? null : a % b
        }
      }
    }
    return null
  }

  // --- calls ---------------------------------------------------------------

  private call (x: Expr & { k: 'call' }, scope: Scope): Eval {
    const name = dotted(x.callee)
    if (name !== null) {
      if (x.callee.k === 'id') {
        const fn = this.functions.get(name)
        if (fn !== undefined) {
          const run = this.userCall(fn, x.args, false, scope)
          return f => run(f, undefined)
        }
      }
      const special = this.specialCall(name, x, scope)
      if (special !== null) return special
      if (Object.hasOwn(BUILTINS, name)) {
        try {
          const run = this.builtinCall(name, BUILTINS[name], x.args, false, scope)
          return f => run(f, undefined)
        } catch (e) {
          // With a variable called `label`, `label.delete()` is a method of that variable.
          const root = rootOf(x.callee)
          if (x.callee.k !== 'member' || root.k !== 'id' || this.lookup(root.name, scope) === null) throw e
        }
      }
    }
    if (x.callee.k === 'member') {
      const type = x.callee.obj.k === 'id' ? this.types.get(x.callee.obj.name) : undefined
      if (type !== undefined) return this.typeCall(type, x.callee.name, x.args, scope)
      const root = rootOf(x.callee)
      if (root.k !== 'id' || this.lookup(root.name, scope) !== null || !NAMESPACES.has(root.name)) return this.methodCall(x.callee.obj, x.callee.name, x.args, scope)
    }
    throw new PineError(name === null ? 'This cannot be called' : unknownFunction(name))
  }

  /** Match the arguments of a call to parameters: for each parameter the argument, plus any extra ones. */
  private match (params: BuiltinParam[], args: Arg[], receiver: boolean): { at: number[], rest: number[] } | string {
    const fixed = params.filter(p => !p.rest)
    const hasRest = fixed.length < params.length
    const at = new Array<number>(fixed.length).fill(-1)
    const rest: number[] = []
    // The object a method is called on fills the first parameter.
    let next = receiver ? 1 : 0
    for (let i = 0; i < args.length; i++) {
      const { name } = args[i]
      if (name === null) {
        if (next < fixed.length) at[next++] = i
        else if (hasRest) rest.push(i)
        else return `takes ${fixed.length} argument${fixed.length === 1 ? '' : 's'} at most`
        continue
      }
      const k = fixed.findIndex(p => p.name === name)
      if (k < 0) return `has no parameter '${name}'`
      if (at[k] >= 0 || (receiver && k === 0)) return `got '${name}' twice`
      at[k] = i
    }
    const missing = fixed.find((p, k) => !p.optional && at[k] < 0 && !(receiver && k === 0))
    return missing === undefined ? { at, rest } : `needs the argument '${missing.name}'`
  }

  private builtinCall (name: string, builtin: Builtin, args: Arg[], receiver: boolean, scope: Scope): (f: Frame, self: Value) => Value {
    const matches = builtin.params.map(p => this.match(p, args, receiver))
    const fits = matches.filter(m => typeof m !== 'string')
    if (fits.length === 0) throw new PineError(`${name}() ${matches[0] as string}`)
    const values = args.map(a => this.expr(a.value, scope))
    const plan = (m: { at: number[], rest: number[] }): Array<Eval | null> => [...m.at, ...m.rest].map(i => i < 0 ? null : values[i])
    const first = plan(fits[0])
    // With chart.points, the form of the call is only known from the value.
    const second = builtin.points === true && typeof matches[1] !== 'string' ? plan(matches[1]) : null
    const site = builtin.init === undefined ? -1 : scope.layout.sites++
    const { fn, init } = builtin
    return (f, self) => {
      let evals = first
      let head: Value
      if (receiver) head = self
      else if (first.length > 0) head = first[0]?.(f)
      if (second !== null && head instanceof PineObject) evals = second
      const all = new Array<Value>(evals.length)
      for (let i = 0; i < evals.length; i++) all[i] = i === 0 ? head : evals[i]?.(f)
      let state: Value
      if (site >= 0) state = f.s[site] ??= init!()
      const result: Value = fn(f.rt, all, state)
      return result === undefined ? NA : result
    }
  }

  private userCall (fn: UserFunction, args: Arg[], receiver: boolean, scope: Scope): (f: Frame, self: Value) => Value {
    const params = fn.params.map(p => ({ name: p.name, optional: p.value !== null, rest: false }))
    const m = this.match(params, args, receiver)
    if (typeof m === 'string') throw new PineError(`${fn.name}() ${m}`)
    const values = m.at.map(i => i < 0 ? null : this.expr(args[i].value, scope))
    const stores = fn.params.map(p => this.store(p.variable))
    const site = scope.layout.sites++
    return (f, self) => {
      const { rt } = f
      const all = values.map((v, i) => receiver && i === 0 ? self : v !== null ? v(f) : fn.params[i].value!(f.g))
      const frame: Frame = f.s[site] ??= rt.frame(fn.layout, `${f.path}/${site}`, f.g)
      for (let i = 0; i < stores.length; i++) stores[i](frame, all[i])
      const { line } = rt
      const result: Value = fn.body(frame)
      frame.commit()
      rt.line = line
      return result
    }
  }

  private typeCall (type: UserType, name: string, args: Arg[], scope: Scope): Eval {
    if (name === 'copy') {
      const run = this.builtinCall(`${type.name}.copy`, COPY, args, false, scope)
      return f => run(f, undefined)
    }
    if (name !== 'new') {
      throw new PineError(`'${type.name}.${name}' does not exist`)
    }
    const m = this.match(type.fields.map(p => ({ name: p.name, optional: true, rest: false })), args, false)
    if (typeof m === 'string') throw new PineError(`${type.name}.new() ${m}`)
    const values = m.at.map((i, k) => i < 0 ? type.defaults[k] : this.expr(args[i].value, scope))
    return f => {
      const fields: Record<string, Value> = {}
      type.fields.forEach((p, k) => {
        // Defaults are constants, so the frame they run in does not matter.
        const value: Value = values[k]?.(m.at[k] < 0 ? f.g : f)
        fields[p.name] = value === undefined ? NA : value
      })
      return new PineObject(type.name, fields)
    }
  }

  /** `object.name(args)`: which function it is depends on what the object turns out to be. */
  private methodCall (object: Expr, name: string, args: Arg[], scope: Scope): Eval {
    const self = this.expr(object, scope)
    const own = (this.methods.get(name) ?? []).map(fn => ({ type: fn.params[0].type, run: this.userCall(fn, args, true, scope) }))
    const builtin = new Map<string, (f: Frame, self: Value) => Value>()
    let problem = ''
    for (const ns of METHOD_NAMESPACES) {
      const full = `${ns}.${name}`
      if (!Object.hasOwn(BUILTINS, full)) continue
      try {
        builtin.set(ns, this.builtinCall(full, BUILTINS[full], args, true, scope))
      } catch (e) {
        // The object may be of another kind that does take these arguments.
        problem = (e as Error).message
      }
    }
    if (own.length === 0 && builtin.size === 0 && name !== 'copy') throw new PineError(problem !== '' ? problem : `There is no method '${name}'`)
    const onlyDrawings = [...builtin.keys()].every(ns => DRAWING_NAMESPACES.has(ns))
    return f => {
      const o: Value = self(f)
      const method = own.find(m => fitsType(o, m.type))
      if (method !== undefined) return method.run(f, o)
      const ns = namespaceOf(o)
      const run = ns === null ? undefined : builtin.get(ns)
      if (run !== undefined) return run(f, o)
      if (o instanceof PineObject && name === 'copy') return new PineObject(o.type, { ...o.f })
      if (isNa(o)) {
        if (onlyDrawings) return NA
        throw new PineError(`Cannot call '${name}' on na`)
      }
      throw new PineError(`There is no method '${name}' for this value`)
    }
  }

  // --- special calls -------------------------------------------------------

  private specialCall (name: string, x: Expr & { k: 'call' }, scope: Scope): Eval | null {
    if (Object.hasOwn(PLOTS, name)) return this.plot(name as PlotOutput['kind'], x.args, scope)
    if (Object.hasOwn(INPUTS, name)) return this.input(name, x.args, scope)
    switch (name) {
      case 'indicator': return this.indicator(x.args, scope)
      case 'strategy': throw new PineError('Strategies are not supported, only indicators: there is no order simulation behind strategy()')
      case 'library': throw new PineError('Libraries are not supported')
      case 'request.security': return this.security(x.args, scope, false)
      case 'request.security_lower_tf': return this.security(x.args, scope, true)
    }
    return null
  }

  /** Arguments of a special call by parameter name. */
  private named (name: string, specs: string[], args: Arg[], scope: Scope): Record<string, { eval: Eval, expr: Expr } | undefined> {
    const lists = specs.map(parseParams)
    const matches = lists.map(p => this.match(p, args, false))
    // `input.int(1, "x", [1, 2])`: options rather than a minimum.
    const k = matches.findIndex((m, i) => typeof m !== 'string' && !lists[i].some((p, j) => p.name === 'minval' && m.at[j] >= 0 && args[m.at[j]].value.k === 'tuple'))
    const m = matches[k]
    if (k < 0 || typeof m === 'string') throw new PineError(`${name}() ${matches[0] as string}`)
    const out: Record<string, { eval: Eval, expr: Expr } | undefined> = {}
    lists[k].forEach((p, j) => {
      if (m.at[j] >= 0) out[p.name] = { eval: this.expr(args[m.at[j]].value, scope), expr: args[m.at[j]].value }
    })
    return out
  }

  private onlyGlobal (name: string, scope: Scope): void {
    if (scope !== this.globals) throw new PineError(`${name}() can only be used at the top level of the script, not inside a block or function`)
  }

  private indicator (args: Arg[], scope: Scope): Eval {
    this.onlyGlobal('indicator', scope)
    if (this.declared) throw new PineError('indicator() can only be called once')
    this.declared = true
    const named = this.named('indicator', INDICATOR, args, scope)
    return f => {
      const { rt } = f
      if (rt.bar > 0) return NA
      const get = (name: string): Value => {
        const v: Value = named[name]?.eval(f)
        return isNa(v) ? undefined : v
      }
      rt.info = { title: get('title'), shorttitle: get('shorttitle'), overlay: get('overlay'), format: get('format'), precision: get('precision') }
      const timeframe: Value = get('timeframe')
      if (timeframe !== undefined && timeframe !== '') throw new PineError("indicator(timeframe = ...) is not supported; use request.security() for other timeframes")
      for (const [kind, name] of [['line', 'max_lines_count'], ['label', 'max_labels_count'], ['box', 'max_boxes_count'], ['polyline', 'max_polylines_count']] as const) {
        const max: Value = get(name)
        if (max !== undefined) rt.limits[kind] = Math.max(1, Math.min(kind === 'polyline' ? 100 : 500, max))
      }
      return NA
    }
  }

  private plot (kind: PlotOutput['kind'], args: Arg[], scope: Scope): Eval {
    this.onlyGlobal(kind, scope)
    const named = this.named(kind, PLOTS[kind].params, args, scope)
    const varying = PLOTS[kind].series.filter(name => named[name] !== undefined).map(name => ({ name, eval: named[name]!.eval }))
    const fixed = Object.keys(named).filter(name => !PLOTS[kind].series.includes(name)).map(name => ({ name, eval: named[name]!.eval }))
    const index = this.plots++
    const ref = new PlotRef(kind === 'hline' ? 'hline' : 'plot', index)
    return f => {
      const { rt } = f
      if (rt.context !== null) {
        // Nothing shows from another context, but functions in the arguments keep their state.
        varying.forEach(v => { v.eval(f) })
        return ref
      }
      const output = rt.plots[index] ??= {
        kind,
        opts: Object.fromEntries(fixed.map(o => [o.name, o.eval(f)])),
        series: Object.fromEntries(varying.map(v => [v.name, []]))
      }
      const transp: Value = output.opts.transp
      for (const v of varying) {
        let value: Value = v.eval(f)
        if (transp !== undefined && v.name === 'color' && typeof value === 'string' && value.endsWith('FF')) value = withTransparency(value, transp)
        output.series[v.name][rt.bar] = value
      }
      return ref
    }
  }

  private input (name: string, args: Arg[], scope: Scope): Eval {
    const fallback = this.target
    const named = this.named(name, INPUTS[name], args, scope)
    const index = this.inputs++
    const defval = named.defval!
    const sourceName = defval.expr.k === 'id' && SOURCES.includes(defval.expr.name) && this.lookup(defval.expr.name, scope) === null ? defval.expr.name : null
    let type = name.slice('input.'.length) as InputType
    if (name === 'input') {
      const e = defval.expr
      type = sourceName !== null ? 'source' : 'string'
      if (e.k === 'bool') type = 'bool'
      else if (e.k === 'color' || (dotted(e.k === 'call' ? e.callee : e) ?? '').startsWith('color.')) type = 'color'
      else if (this.constInt(e, scope) !== null) type = 'int'
      else if (e.k === 'num' || (e.k === 'unary' && e.x.k === 'num')) type = 'float'
    }

    const resolve = (f: Frame): Value => {
      const { rt } = f
      const get = (key: string): Value => named[key]?.eval(f)
      const info: InputInfo = { type, title: fallback, defval: type === 'source' ? sourceName ?? 'close' : get('defval') }
      for (const key of ['title', 'minval', 'maxval', 'step', 'options', 'group', 'tooltip'] as const) {
        const v: Value = get(key)
        if (v !== undefined && !isNa(v)) Object.assign(info, { [key]: v })
      }
      rt.inputInfo[index] = info
      const given: Value = rt.inputs[index]
      if (given === undefined || given === null || isNa(given)) return undefined
      return type === 'color' && given.length === 7 ? `${given}FF` : given
    }
    if (type === 'source') {
      // Another series of the script can be a source too; then it has no name to choose.
      return f => {
        const { rt } = f
        if (!(index in rt.inputValues)) rt.inputValues[index] = resolve(f) ?? sourceName
        const source: Value = rt.inputValues[index]
        return source === null || !Object.hasOwn(series, source) ? defval.eval(f) : series[source](rt, rt.bar)
      }
    }
    return f => {
      const { rt } = f
      if (!(index in rt.inputValues)) rt.inputValues[index] = resolve(f) ?? rt.inputInfo[index].defval
      return rt.inputValues[index]
    }
  }

  private security (args: Arg[], scope: Scope, lower: boolean): Eval {
    const name = lower ? 'request.security_lower_tf' : 'request.security'
    const named = this.named(name, lower ? LOWER_TF : SECURITY, args, scope)
    const symbol = named.symbol!.eval
    const timeframe = named.timeframe!.eval
    const { eval: expression, expr } = named.expression!
    const arity = expr.k === 'tuple' ? expr.items.length : 0
    const index = scope.layout.sites++
    return f => {
      const { rt } = f
      const gaps = named.gaps?.eval(f) === 'barmerge.gaps_on'
      const lookahead = named.lookahead?.eval(f) === 'barmerge.lookahead_on'
      const ignoreInvalid = named.ignore_invalid_symbol?.eval(f) === true
      // The same object for the life of the frame: its key is used on every bar.
      const site: Site = f.s[index] ??= new SiteRef(`${f.path}#${index}`, f.path, expression, ignoreInvalid)
      const context = rt.host.context(rt, symbol(f), timeframe(f), site)
      if (context === 'self') {
        const value: Value = expression(f)
        if (rt.captured !== null) {
          let list = rt.captured.get(site.key)
          if (list === undefined) rt.captured.set(site.key, list = [])
          list[rt.bar] = value
        }
        return !lower ? value : arity === 0 ? new PineArray([value]) : (value as Value[]).map(v => new PineArray([v]))
      }
      if (context === null) return !lower ? NA : arity === 0 ? new PineArray([]) : Array.from({ length: arity }, () => new PineArray([]))
      return lower ? context.valuesInside(rt, site, arity) : context.valueAt(rt, site, gaps, lookahead)
    }
  }
}

/** A class rather than a plain object, so that saving call-site state leaves it alone. */
class SiteRef implements Site {
  constructor (readonly key: string, readonly path: string, readonly expression: Eval, readonly ignoreInvalid: boolean) {}
}

const COPY: Builtin = def('object', (_, [o]) => {
  if (!(o instanceof PineObject)) throw new PineError('Cannot copy na')
  return new PineObject(o.type, { ...o.f })
})

function fieldOf (o: Value, name: string): Value {
  if (!(o instanceof PineObject)) throw new PineError(isNa(o) ? `Cannot read '${name}' of na` : `This value has no field '${name}'`)
  if (!Object.hasOwn(o.f, name)) throw new PineError(`The type '${o.type}' has no field '${name}'`)
  return o.f[name]
}

function unknownFunction (name: string): string {
  if (name === 'study') return 'study() is from older versions of Pine Script; v5 uses indicator()'
  if (name === 'security') return 'security() is from older versions of Pine Script; v5 uses request.security()'
  const v5 = ['ta', 'math', 'str'].map(ns => `${ns}.${name}`).find(full => Object.hasOwn(BUILTINS, full))
  if (v5 !== undefined) return `There is no function '${name}'; in Pine Script v5 it is '${v5}'`
  const ns = name.slice(0, name.indexOf('.'))
  return name.includes('.') && NAMESPACES.has(ns) ? `'${name}' is not supported` : `There is no function '${name}'`
}
