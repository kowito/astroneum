import type { Arg, Expr, Field, Stmt } from './ast'
import { expand } from './alerts'
import { Broker } from './broker'
import { collections, rowOf } from './builtins/collections'
import { constants, core, floatTexts, floatsText, minQty, series, sources, tickSize, variables, withTransparency } from './builtins/core'
import { parseParams, type Builtin, type BuiltinParam, type Builtins } from './builtins/define'
import { drawingLists, drawings } from './builtins/drawing'
import { requests } from './builtins/request'
import { strategy, strategyConstants, strategySettings, strategyVariables } from './builtins/strategy'
import { isTrue, ownSeries, ta, taSeries } from './builtins/ta'
import { tiles } from './builtins/tile'
import { ALERT, ALERT_CONDITION, DECLARATIONS, INPUTS, LOWER_TF, PLOTS, SECURITY, SEED } from './declarations'
import { elementOf, fit, joined, keyOf, returnOf, variableKind, type Kind } from './kinds'
import { parse } from './parser'
import { restoreState, saveState, type Frame, type Layout, type Plan, type PlotOutput, type Runtime, type Script } from './runtime'
import type { Site } from './security'
import { formatTimeframe, parseTimeframe, timeframeSeconds } from './time'
import { SOURCES } from './sources'
import { EPSILON, EnumValue, NA, PineArray, PineError, PineMap, PineMatrix, PineObject, PlotRef, equal, fitsType, isNa, namespaceOf, type Value } from './values'
import { NEWEST, constantOf, functionName, oldParam, oldParams, variableName, versionLine, versionOf } from './versions'

/** Evaluates a piece of the script in a frame. */
type Eval = (f: Frame) => Value

export type InputType = 'int' | 'float' | 'bool' | 'string' | 'text_area' | 'enum' | 'source' | 'color' | 'timeframe' | 'session' | 'symbol' | 'price' | 'time'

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
  /** Inputs with the same text here belong on one line. */
  inline?: string
  /** Ask for the value when the script is added. */
  confirm?: boolean
  /** False when the input has no effect with the values of the others. */
  active?: boolean
}

export interface ScriptInfo {
  title?: string
  shorttitle?: string
  overlay?: boolean
  format?: string
  precision?: number
  /** Draw plots in the order of the script, whatever their kind. */
  ordered?: boolean
  /** All arguments of `indicator()` or `strategy()`, by name. */
  args: Record<string, Value>
}

export interface Program extends Script {
  kind: 'indicator' | 'strategy' | 'library'
  /** Number of `input.*()` calls. */
  inputs: number
}

/** Finds the source of a library, such as `user/library/1`. */
export type FindLibrary = (path: string) => string | undefined

export const BUILTINS: Builtins = { ...core, ...ta, ...collections, ...drawings, ...strategy, ...requests, ...tiles }
const ALL_SERIES: Record<string, (rt: Runtime, i: number) => Value> = { ...series, ...taSeries }
const ALL_VARIABLES: Record<string, (rt: Runtime) => Value> = { ...variables, ...drawingLists, ...strategyVariables }
const CONSTANTS: Record<string, Value> = { ...constants, ...strategyConstants }

const NAMESPACES = new Set([...Object.keys(BUILTINS), ...Object.keys(ALL_SERIES), ...Object.keys(ALL_VARIABLES), ...Object.keys(CONSTANTS), 'input.', 'request.']
  .filter(name => name.includes('.')).map(name => name.slice(0, name.indexOf('.'))))
const METHOD_NAMESPACES = ['array', 'map', 'matrix', 'line', 'label', 'box', 'table', 'linefill', 'polyline', 'chart.point', 'footprint', 'volume_row', 'tile.table', 'tile.chart', 'tile.chart.plot']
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
  /** It is the same on every bar: made of constants and inputs. */
  steady: boolean
  kind: Kind
  varip: boolean
  /** Declared ahead of the statement that gives it a value, which v1 and v2 allow. */
  ahead: boolean
}

interface Scope {
  vars: Map<string, Variable>
  parent: Scope | null
  layout: Layout
  /** Is this inside a loop? */
  loop?: boolean
}

interface UserFunction {
  name: string
  layout: Layout
  params: Array<{ name: string, type: string | null, value: Eval | null, variable: Variable }>
  body: Eval
  /** Type of what it returns. */
  kind: Kind
  /** Library it is from. */
  library: string | null
  /** A mistake in a library function that is only worth reporting when it is used. */
  error: PineError | null
}

interface UserType {
  /** Name the type has in values: its own name, with the library in front when it is from one. */
  id: string
  name: string
  fields: Array<Field & { kind: string | null }>
  defaults: Array<Eval | null>
  varips: string[]
}

interface UserEnum { id: string, fields: Map<string, EnumValue> }

/** What a script and the libraries it imports have in common. */
interface Shared {
  layout: Layout
  plots: number
  inputs: number
  /** Calls of built-in functions. */
  calls: number
  types: Map<string, UserType>
  enums: Map<string, UserEnum>
  libraries: Map<string, Compiler>
  /** Libraries being compiled, to notice ones that import each other. */
  open: string[]
  find: FindLibrary
  /** Variables whose earlier values the script asks for. */
  tracked: string[]
}

const newLayout = (): Layout => ({ slots: 0, sites: 0, hists: [], varips: [] })

/** `ta.sma` for the expression `ta.sma`, or null when it is not a plain dotted name. */
function dotted (x: Expr): string | null {
  if (x.k === 'id') return x.name
  if (x.k !== 'member') return null
  const left = dotted(x.obj)
  return left === null ? null : `${left}.${x.name}`
}

const rootOf = (x: Expr): Expr => x.k === 'member' ? rootOf(x.obj) : x

/** Every name used anywhere in a piece of the script. */
function namesIn (node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const n of node) namesIn(n, out)
  } else if (typeof node === 'object' && node !== null) {
    const x = node as Expr
    if (x.k === 'id') out.add(x.name)
    for (const n of Object.values(node)) namesIn(n, out)
  }
  return out
}

/** Names assigned with `:=` anywhere: they are not constants. */
function assignedIn (node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const n of node) assignedIn(n, out)
  } else if (typeof node === 'object' && node !== null) {
    const s = node as Stmt
    if (s.k === 'assign') { const root = rootOf(s.target); if (root.k === 'id') out.add(root.name) }
    for (const n of Object.values(node)) assignedIn(n, out)
  }
  return out
}

/** Names the script gives to something itself, unlike `close` or `ta`. */
function declaredIn (node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const n of node) declaredIn(n, out)
  } else if (typeof node === 'object' && node !== null) {
    const s = node as Stmt
    if (s.k === 'decl' || s.k === 'func') out.add(s.name)
    if (s.k === 'tupledecl') for (const name of s.names) out.add(name)
    if (s.k === 'func') for (const p of s.params) out.add(p.name)
    for (const n of Object.values(node)) declaredIn(n, out)
  }
  return out
}

const SECURITY_CALLS = new Set(['security', 'request.security', 'request.security_lower_tf', 'request.seed'])

type CallExpr = Expr & { k: 'call' }

const isRequest = (x: CallExpr): boolean => SECURITY_CALLS.has(dotted(x.callee) ?? '')

function callsIn (node: unknown, out: CallExpr[] = []): CallExpr[] {
  if (Array.isArray(node)) {
    for (const n of node) callsIn(n, out)
  } else if (typeof node === 'object' && node !== null) {
    const x = node as Expr
    if (x.k === 'call') out.push(x)
    for (const n of Object.values(node)) callsIn(n, out)
  }
  return out
}

/** A piece of the script that gives names their values: what it uses, and the requests it makes on the way. */
interface Source { uses: Set<string>, requests: CallExpr[], stmt: Stmt | null }

/** What the expression of a request gets its value from. */
interface Slice { needed: Set<Stmt>, nested: Set<Expr> }

/**
 * What matters when a script runs on the bars of another symbol or timeframe. It
 * only does so for the expressions of some `request.security` calls: those, and
 * what they get their values from through variables, functions and collections.
 */
class Needs {
  /** The requests that a statement makes, directly or through functions. Null stands for one in a library. */
  private readonly asking = new Map<Stmt, Set<CallExpr | null>>()
  private readonly sources = new Map<string, Source[]>()
  private readonly slices = new Map<Expr, Slice>()
  /** Functions of which a request may need only a part. */
  readonly partial = new Set<Stmt>()

  constructor (stmts: Stmt[]) {
    const functions = new Map<string, { params: string[], changes: Set<string>, asks: Set<CallExpr | null> }>()
    const aliases = new Set<string>()
    const declared = declaredIn(stmts)
    const calledIn = (x: CallExpr): string => x.callee.k === 'id' || x.callee.k === 'member' ? x.callee.name : ''
    /** Names a piece of the script may change what is behind them: `a.push(1)`, `array.push(a, 1)`, `f(a)`. */
    const changedIn = (node: unknown): Set<string> => {
      const out = assignedIn(node)
      for (const x of callsIn(node)) {
        if (x.callee.k === 'member') { const root = rootOf(x.callee.obj); if (root.k === 'id') out.add(root.name) }
        const fn = functions.get(calledIn(x))
        fn?.changes.forEach(name => out.add(name))
        // Collections and drawings are all that a built-in function can change.
        const changing = fn !== undefined ? (fn.changes.size > 0 ? x.args : []) : x.callee.k === 'member' && METHOD_NAMESPACES.includes(dotted(x.callee.obj) ?? '') ? x.args.slice(0, 1) : []
        for (const { value } of changing) if (value.k === 'id') out.add(value.name)
      }
      return out
    }
    const asksIn = (node: unknown): Set<CallExpr | null> => {
      const out = new Set<CallExpr | null>()
      for (const x of callsIn(node)) {
        if (isRequest(x)) out.add(x)
        functions.get(calledIn(x))?.asks.forEach(call => out.add(call))
        if (x.callee.k === 'member' && aliases.has(dotted(x.callee.obj) ?? '')) out.add(null)
      }
      return out
    }
    const add = (names: Iterable<string>, node: unknown, stmt: Stmt | null, other: string[] = []): void => {
      const source: Source = { uses: new Set([...namesIn(node), ...other]), requests: callsIn(node).filter(isRequest), stmt }
      for (const name of new Set(names)) if (declared.has(name)) this.sources.set(name, [...(this.sources.get(name) ?? []), source])
    }
    const addStatement = (s: Stmt): void => {
      const own = s.k === 'decl' ? [s.name] : s.k === 'tupledecl' ? s.names : []
      // Two names for one collection: what changes it under one of them counts for the other.
      const other = (s.k === 'decl' || s.k === 'assign') && s.value.k === 'id' ? [s.value.name] : []
      add([...own, ...other, ...changedIn(s)], s, s, other.length > 0 ? [...own, ...changedIn(s)] : [])
      const asks = asksIn(s)
      if (asks.size > 0) this.asking.set(s, asks)
    }
    for (const s of stmts) {
      if (s.k === 'import') aliases.add(s.alias)
      if (s.k !== 'func') { addStatement(s); continue }
      const known = functions.get(s.name)
      const asks = asksIn(s.body)
      functions.set(s.name, {
        params: [...(known?.params ?? []), ...s.params.map(p => p.name)],
        changes: new Set([...(known?.changes ?? []), ...changedIn(s.body)]),
        asks: new Set([...(known?.asks ?? []), ...asks])
      })
      add([s.name], s, s)
      if (asks.size > 0) {
        this.partial.add(s)
        s.body.forEach(addStatement)
      }
    }
    for (const x of callsIn(stmts)) {
      const fn = functions.get(calledIn(x))
      if (fn !== undefined) add(fn.params, [x.args, x.callee.k === 'member' ? x.callee.obj : null], null)
      if (isRequest(x)) this.slices.set(x, { needed: new Set(), nested: new Set() })
    }
    this.slices.forEach((slice, call) => { this.follow(call as CallExpr, slice) })
  }

  private follow ({ args }: CallExpr, { needed, nested }: Slice): void {
    const unnamed = args.filter(a => a.name === null)
    const expression = (args.find(a => a.name === 'expression') ?? unnamed.at(2))?.value
    const names = new Set<string>()
    const seen = new Set<Source>()
    const need = ({ uses, requests, stmt }: Source): void => {
      uses.forEach(name => names.add(name))
      requests.forEach(x => nested.add(x))
      if (stmt !== null) needed.add(stmt)
    }
    need({ uses: namesIn(expression), requests: callsIn(expression).filter(isRequest), stmt: null })
    // Names found on the way are visited as well.
    for (const name of names) {
      for (const source of this.sources.get(name) ?? []) {
        if (seen.has(source)) continue
        seen.add(source)
        need(source)
      }
    }
  }

  /** What to run for these requests. One in a library could depend on anything. */
  plan (calls: ReadonlySet<object>): Pick<Plan, 'statements' | 'answers'> {
    const own = [...calls].map(call => this.slices.get(call as Expr))
    const slices = own.includes(undefined) ? [...this.slices.values()] : own as Slice[]
    const statements = new Map<object, boolean>()
    this.asking.forEach((asks, s) => {
      if ([...asks].some(call => call === null ? own.includes(undefined) : calls.has(call))) statements.set(s, false)
    })
    for (const { needed } of slices) needed.forEach(s => { statements.set(s, true) })
    return { statements, answers: new Set(slices.flatMap(s => [...s.nested])) }
  }
}

/** Turn a script into a function that calculates one bar. Throws a PineError with the line of the first mistake. */
export function compile (source: string, find: FindLibrary = () => undefined): Program {
  const version = checkedVersion(source)
  const shared: Shared = {
    layout: newLayout(), plots: 0, inputs: 0, calls: 0, types: new Map(), enums: new Map(), libraries: new Map(), open: [], find, tracked: []
  }
  return new Compiler(version, shared, null).program(parse(source))
}

function checkedVersion (source: string): number {
  const version = versionOf(source) ?? 5
  if (version < 1 || version > NEWEST) throw new PineError(`There is no support for Pine Script v${version}; the newest version is v${NEWEST}`, versionLine(source))
  return version
}

class Compiler {
  private readonly layout: Layout
  private readonly globals: Scope
  private readonly functions = new Map<string, UserFunction[]>()
  private readonly methods = new Map<string, UserFunction[]>()
  private readonly types = new Map<string, UserType>()
  private readonly enums = new Map<string, UserEnum>()
  private readonly imports = new Map<string, Compiler>()
  private readonly exported = new Set<string>()
  private reassigned = new Set<string>()
  /** What matters to requests; null in a library, where anything could. */
  private needs: Needs | null = null
  private declared: Program['kind'] | null = null
  /** Name of the variable being declared: the title of an input that has none. */
  private target = ''
  /** Type of the expression compiled last. */
  private last: Kind = null
  private readonly kinds = new WeakMap<Expr, Kind>()

  constructor (private readonly version: number, private readonly shared: Shared, private readonly path: string | null) {
    this.layout = shared.layout
    this.globals = { vars: new Map(), parent: null, layout: this.layout }
  }

  program (stmts: Stmt[]): Program {
    this.reassigned = assignedIn(stmts)
    const needs = this.needs = new Needs(stmts)
    const script = this.block(stmts, this.globals, true)
    if (this.declared === null) throw new PineError('The script needs a call to indicator() or strategy()', 1)
    const { tracked } = this.shared
    const run = (f: Frame): void => {
      for (const name of tracked) f.rt.track(name, ALL_VARIABLES[name](f.rt))
      script(f)
    }
    return { layout: this.layout, run, version: this.version, kind: this.declared, inputs: this.shared.inputs, plan: calls => needs.plan(calls) }
  }

  // --- libraries -----------------------------------------------------------

  /** Compile what other scripts can use of a library, and give what has to run on each bar for it. */
  private library (stmts: Stmt[]): Eval {
    this.reassigned = assignedIn(stmts)
    const offered = (s: Stmt): boolean => s.k === 'func' || s.k === 'type' || s.k === 'enum' || s.k === 'import' || (s.k === 'decl' && s.exported === true)
    // Of the rest, which shows how to use the library, only what the functions refer to.
    const needed = namesIn(stmts.filter(offered))
    const used = new Set<Stmt>(stmts.filter(offered))
    for (let size = -1; size !== used.size;) {
      size = used.size
      for (const s of stmts) {
        if (used.has(s)) continue
        const names = s.k === 'decl' ? [s.name] : s.k === 'tupledecl' ? s.names : s.k === 'expr' && !drawsSomething(s) ? [...assignedIn(s), ...namesIn(s)] : s.k === 'assign' ? [...assignedIn(s)] : []
        if (!names.some(name => needed.has(name) && (s.k !== 'expr' || declaredBy(stmts, name)))) continue
        used.add(s)
        namesIn(s, needed)
      }
    }
    return this.block(stmts.filter(s => used.has(s)), this.globals)
  }

  private importLibrary (s: Stmt & { k: 'import' }): Eval | null {
    const { libraries, open, find } = this.shared
    let library = libraries.get(s.path)
    let run: Eval | null = null
    if (library === undefined) {
      if (open.includes(s.path)) throw new PineError(`The library '${s.path}' imports itself`, s.line)
      const source = find(s.path)
      if (source === undefined) throw new PineError(`The library '${s.path}' is not available; add its source with ScriptEngine.addLibrary('${s.path}', source)`, s.line)
      open.push(s.path)
      try {
        library = new Compiler(checkedVersion(source), this.shared, s.path)
        run = library.library(parse(source))
      } catch (e) {
        throw inLibrary(e, s.path, s.line)
      }
      open.pop()
      libraries.set(s.path, library)
    }
    this.imports.set(s.alias, library)
    for (const [name, list] of library.methods) {
      if (library.exported.has(name)) this.methods.set(name, [...(this.methods.get(name) ?? []), ...list])
    }
    return run
  }

  /** The library behind a name like `alias`, unless a variable hides it. */
  private importOf (x: Expr, scope: Scope): Compiler | null {
    return x.k === 'id' && this.lookup(x.name, scope) === null ? this.imports.get(x.name) ?? null : null
  }

  /** A type or enum by its name here, such as `Point` or `alias.Point`. */
  private find<T> (name: string, pick: (c: Compiler) => Map<string, T>): T | null {
    const own = pick(this).get(name)
    if (own !== undefined) return own
    const dot = name.indexOf('.')
    const library = dot < 0 ? undefined : this.imports.get(name.slice(0, dot))
    const member = name.slice(dot + 1)
    return library?.exported.has(member) === true ? pick(library).get(member) ?? null : null
  }

  private typeNamed (name: string): UserType | null { return this.find(name, c => c.types) }
  private enumNamed (name: string): UserEnum | null { return this.find(name, c => c.enums) }

  /** A type as values know it: types of a library carry its name. */
  private canon (type: string): string {
    if (type.endsWith('[]')) return `${this.canon(type.slice(0, -2))}[]`
    const generic = /^(array|map|matrix)<(.*)>$/.exec(type)
    if (generic !== null) {
      const comma = generic[1] === 'map' ? generic[2].indexOf(',') : -1
      const value = this.canon(generic[2].slice(comma + 1))
      return generic[1] === 'array' ? `${value}[]` : `${generic[1]}<${comma < 0 ? '' : `${this.canon(generic[2].slice(0, comma))},`}${value}>`
    }
    return this.typeNamed(type)?.id ?? this.enumNamed(type)?.id ?? type
  }

  /** Name of a type declared here, unique among all libraries. */
  private idOf (name: string): string { return this.path === null ? name : `${this.path}:${name}` }

  // --- scopes --------------------------------------------------------------

  private inner (scope: Scope, loop = false): Scope {
    return { vars: new Map(), parent: scope, layout: scope.layout, loop: scope.loop === true || loop }
  }

  private lookup (name: string, scope: Scope | null): Variable | null {
    for (let s = scope; s !== null; s = s.parent) {
      const v = s.vars.get(name)
      if (v !== undefined) return v
    }
    return null
  }

  private declare (name: string, scope: Scope, line: number, kind: Kind = null): Variable {
    const known = scope.vars.get(name)
    if (known?.ahead === true) return Object.assign(known, { ahead: false, kind })
    if (name !== '_' && known !== undefined) throw new PineError(`'${name}' is already declared; use ':=' to change it`, line)
    const v = this.variable(scope.layout, kind)
    scope.vars.set(name, v)
    return v
  }

  private variable (layout: Layout, kind: Kind): Variable {
    return { slot: layout.slots++, layout, hist: -1, constant: null, steady: false, kind, varip: false, ahead: false }
  }

  /** Declare a name on behalf of the script, such as the variable of a loop. */
  private local (name: string, scope: Scope, line: number, kind: Kind): (f: Frame, value: Value) => Value {
    return this.store(this.declare(name, scope, line, kind))
  }

  /** In v6 a bool is never na: what has no value is false. */
  private sure (kind: Kind, e: Eval): Eval {
    if (kind === 'string') return f => { const v: Value = e(f); return isNa(v) ? '' : v }
    return this.version >= 6 && kind === 'bool' ? f => { const v: Value = e(f); return v === true || (v !== false && isTrue(v)) } : e
  }

  /** What a place without a value gives. */
  private missing (kind: Kind): Value { return kind === 'string' ? '' : this.version >= 6 && kind === 'bool' ? false : NA }

  private kindOf (x: Expr): Kind { return this.kinds.get(x) ?? null }

  private is (kind: Kind, e: Eval): Eval {
    this.last = kind
    return e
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
      if (v.varip) f.rt.keep(value)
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

  /** `part` tells that this is all of the script, or a function a request may need only a part of. */
  private block (stmts: Stmt[], scope: Scope, part: Stmt | boolean = false): Eval {
    if (this.version < 3) {
      // A variable can be used above the line declaring it, as in `x = nz(x[1]) + 1`.
      for (const s of stmts) for (const name of s.k === 'decl' ? [s.name] : s.k === 'tupledecl' ? s.names : []) this.declare(name, scope, s.line).ahead = true
    }
    this.last = null
    const steps: Eval[] = []
    const lines: number[] = []
    for (const s of stmts) {
      const step = this.located(s.line, () => this.statement(s, scope))
      if (step === null) continue
      steps.push(part === false ? step : this.onlyIfNeeded(s, step, part))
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

  /** On the bars of another symbol or timeframe, leave out what the requests do not depend on. */
  private onlyIfNeeded (s: Stmt, step: Eval, part: Stmt | boolean): Eval {
    if (s.k === 'import') return step
    return f => {
      const { plan } = f.rt
      if (plan === null) return step(f)
      const matters = plan.statements.get(s)
      if (matters === true || (typeof part === 'object' && plan.statements.get(part) === true)) return step(f)
      if (matters === undefined) return NA
      // The request in it is reached this way, but what comes of its result does not matter.
      try {
        return step(f)
      } catch (e) {
        if (!(e instanceof PineError)) throw e
        f.rt.flow = 0
        return NA
      }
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

  /** Compile a statement and leave the type of its value, which is that of the block when it is the last one. */
  private statement (s: Stmt, scope: Scope): Eval | null {
    switch (s.k) {
      case 'decl': {
        if (s.exported === true) this.exported.add(s.name)
        this.target = s.name
        const read = this.expr(s.value, scope)
        this.target = ''
        const type = s.type === null ? null : this.canon(s.type)
        const kind = type ?? (this.kindOf(s.value) === 'na' ? null : this.kindOf(s.value))
        const value = this.sure(kind, read)
        const v = this.declare(s.name, scope, s.line, kind)
        if (s.mode === 'varip') {
          v.varip = true
          v.layout.varips.push(v.slot)
        }
        const store = this.store(v)
        this.last = kind
        if (s.mode !== '') return f => store(f, f.v[v.slot] === undefined ? value(f) : f.v[v.slot])
        if (!this.reassigned.has(s.name)) {
          v.constant = this.constInt(s.value, scope)
          v.steady = this.steady(s.value, scope)
        }
        return f => store(f, value(f))
      }
      case 'tupledecl': {
        const value = this.expr(s.value, scope)
        const kind = this.kindOf(s.value)
        const stores = s.names.map((name, i) => this.local(name, scope, s.line, Array.isArray(kind) ? kind[i] ?? null : null))
        this.last = kind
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
      case 'type': this.typeDef(s); return null
      case 'enum': {
        if (this.enums.has(s.name)) throw new PineError(`The enum '${s.name}' is already declared`, s.line)
        const id = this.idOf(s.name)
        const e: UserEnum = { id, fields: new Map(s.fields.map(f => [f.name, new EnumValue(id, f.name, f.title ?? f.name)])) }
        this.enums.set(s.name, e)
        this.shared.enums.set(id, e)
        if (s.exported) this.exported.add(s.name)
        return null
      }
      case 'import': return this.importLibrary(s)
      case 'once': {
        const c = s.c === null ? null : this.expr(s.c, scope)
        const body = this.block(s.body, this.inner(scope))
        const site = scope.layout.sites++
        this.last = null
        return f => {
          if (f.s[site] === true || (c !== null && !isTrue(c(f)))) return NA
          f.s[site] = true
          body(f)
          return NA
        }
      }
      case 'expr': {
        const e = this.expr(s.x, scope)
        this.last = this.kindOf(s.x)
        return e
      }
      case 'break': return f => { f.rt.flow = 1 }
      case 'continue': return f => { f.rt.flow = 2 }
    }
  }

  private typeDef (s: Stmt & { k: 'type' }): void {
    if (this.types.has(s.name)) throw new PineError(`The type '${s.name}' is already declared`, s.line)
    const id = this.idOf(s.name)
    const type: UserType = { id, name: s.name, fields: [], defaults: [], varips: s.fields.filter(p => p.varip).map(p => p.name) }
    // Known before its fields are, which can be of the type itself.
    this.types.set(s.name, type)
    this.shared.types.set(id, type)
    type.fields = s.fields.map(p => ({ ...p, kind: p.type === null ? null : this.canon(p.type) }))
    type.defaults = type.fields.map(p => p.value !== null ? this.expr(p.value, this.globals) : typeof this.missing(p.kind) !== 'number' ? () => this.missing(p.kind) : null)
    if (s.exported) this.exported.add(s.name)
  }

  private assign (s: Stmt & { k: 'assign' }, scope: Scope): Eval {
    const { target } = s
    const change = (read: Eval): Eval => {
      const value = this.expr(s.value, scope)
      return s.op === ':=' ? value : this.arithmetic(s.op[0], read, value)
    }
    if (target.k === 'id' && this.version < 3 && this.lookup(target.name, scope)?.ahead === true) throw new PineError(`'${target.name}' is not declared yet`, s.line)
    if (target.k === 'id') {
      const v = this.lookup(target.name, scope)
      if (v === null) throw new PineError(`'${target.name}' is not declared; declare it with '=' before changing it`, s.line)
      if (v.layout !== scope.layout) throw new PineError(`A function cannot change the global variable '${target.name}'`, s.line)
      const value = this.sure(v.kind, change(this.load(v, scope)))
      if (v.kind === null) v.kind = this.kindOf(s.value) === 'na' ? null : this.kindOf(s.value)
      const store = this.store(v)
      this.last = v.kind
      return f => store(f, value(f))
    }
    if (target.k !== 'member') throw new PineError('This cannot be assigned to', s.line)
    const object = this.expr(target.obj, scope)
    const { name } = target
    const kind = this.fieldKind(this.kindOf(target.obj), name)
    const value = this.sure(kind, change(f => fieldOf(object(f), name)))
    this.last = kind
    return f => {
      const o: Value = object(f)
      fieldOf(o, name)
      const v: Value = value(f)
      f.rt.touch(o)
      if (o.varips.includes(name)) f.rt.keep(v)
      return o.f[name] = v === undefined ? NA : v
    }
  }

  private func (s: Stmt & { k: 'func' }): void {
    if (s.exported) this.exported.add(s.name)
    const layout = newLayout()
    const scope: Scope = { vars: new Map(), parent: this.globals, layout }
    const fn: UserFunction = { name: s.name, layout, params: [], body: () => NA, kind: null, library: this.path, error: null }
    try {
      fn.params = s.params.map(p => {
        const type = p.type === null ? null : this.canon(p.type)
        const value = p.value === null ? null : this.expr(p.value, this.globals)
        return { name: p.name, type, value, variable: this.declare(p.name, scope, s.line, type ?? (p.value === null || this.kindOf(p.value) === 'na' ? null : this.kindOf(p.value))) }
      })
      fn.body = this.block(s.body, this.inner(scope), this.needs?.partial.has(s) === true && s)
      fn.kind = this.last
    } catch (e) {
      // Functions of a library that nobody calls may use things that are not supported.
      if (this.path === null || !(e instanceof PineError)) throw e
      fn.error = e
    }
    if (s.method && s.params.length === 0) throw new PineError('A method needs a first parameter for the object it is called on', s.line)
    // Functions of one name can have different parameters. With the same ones, the newer replaces the older.
    const same = (o: UserFunction): boolean => o.params.length === fn.params.length && o.params.every((p, i) => p.type === fn.params[i].type)
    const add = (to: Map<string, UserFunction[]>): void => { to.set(s.name, [...(to.get(s.name) ?? []).filter(o => !same(o)), fn]) }
    add(this.functions)
    if (s.method) add(this.methods)
  }

  // --- expressions ---------------------------------------------------------

  private expr (x: Expr, scope: Scope): Eval {
    return this.located(x.line, () => {
      this.last = null
      const e = this.compileExpr(x, scope)
      this.kinds.set(x, this.last)
      return e
    })
  }

  private compileExpr (x: Expr, scope: Scope): Eval {
    switch (x.k) {
      case 'num': case 'str': case 'bool': case 'color': {
        const { v } = x
        return this.is(x.k === 'num' ? (x.int ? 'int' : 'float') : x.k === 'str' ? 'string' : x.k, () => v)
      }
      case 'id': return this.identifier(x.name, scope)
      case 'member': return this.member(x, scope)
      case 'call': return this.call(x, scope)
      case 'index': return this.lookBack(x.obj, x.index, scope)
      case 'unary': {
        const v = this.expr(x.x, scope)
        if (x.op === 'not') return this.is('bool', f => !isTrue(v(f)))
        return this.is(this.kindOf(x.x), x.op === '-' ? f => -v(f) : v)
      }
      case 'binary': return this.binary(x, scope)
      case 'ternary': {
        const c = this.expr(x.c, scope)
        const a = this.expr(x.a, scope)
        const b = this.expr(x.b, scope)
        const kind = joined(this.kindOf(x.a), this.kindOf(x.b))
        return this.is(kind, this.sure(kind, f => isTrue(c(f)) ? a(f) : b(f)))
      }
      case 'tuple': {
        const items = x.items.map(i => this.expr(i, scope))
        return this.is(x.items.map(i => this.kindOf(i)), f => items.map(i => i(f)))
      }
      case 'if': {
        const c = this.expr(x.c, scope)
        const then = this.block(x.then, this.inner(scope))
        let kind = this.last
        const otherwise = x.else === null ? null : this.block(x.else, this.inner(scope))
        if (otherwise !== null) kind = joined(kind, this.last)
        const none: Value = this.missing(kind)
        return this.is(kind, f => isTrue(c(f)) ? then(f) : otherwise !== null ? otherwise(f) : none)
      }
      case 'switch': {
        const subject = x.subject === null ? null : this.expr(x.subject, scope)
        let kind: Kind = 'na'
        const cases = x.cases.map(c => {
          const test = c.test === null ? null : this.expr(c.test, scope)
          const body = this.block(c.body, this.inner(scope))
          kind = joined(kind, this.last)
          return { test, body }
        })
        const none: Value = this.missing(kind)
        return this.is(kind, f => {
          const v: Value = subject?.(f)
          for (const { test, body } of cases) {
            if (test === null || (subject === null ? isTrue(test(f)) : equal(test(f), v))) return body(f)
          }
          return none
        })
      }
      case 'for': return this.forLoop(x, scope)
      case 'forin': return this.forIn(x, scope)
      case 'while': {
        const inner = this.inner(scope, true)
        const c = this.expr(x.c, inner)
        const body = this.block(x.body, inner)
        return this.is(this.last, f => {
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
        })
      }
    }
  }

  private forLoop (x: Expr & { k: 'for' }, scope: Scope): Eval {
    const from = this.expr(x.from, scope)
    const to = this.expr(x.to, scope)
    const by = x.by === null ? null : this.expr(x.by, scope)
    const inner = this.inner(scope, true)
    const whole = this.kindOf(x.from) === 'int' && (x.by === null || this.kindOf(x.by) === 'int')
    const store = this.local(x.name, inner, x.line, whole ? 'int' : 'float')
    const body = this.block(x.body, this.inner(inner))
    const moving = this.version >= 6
    return this.is(this.last, f => {
      const { rt } = f
      const start: number = from(f)
      let end: number = to(f)
      const step: number = by === null ? 1 : Math.abs(by(f))
      if (isNa(start) || isNa(end) || isNa(step)) return NA
      if (step === 0) throw new PineError("The step after 'by' cannot be 0")
      const sign = end >= start ? 1 : -1
      const guard = rt.loopGuard()
      let value: Value = NA
      for (let i = 0; ; i++) {
        const at = start + sign * step * i
        // From v6 on, the loop can move its own end.
        if (moving && i > 0) end = to(f)
        if (!((end - at) * sign >= 0)) break
        guard(i)
        store(f, at)
        value = body(f)
        const stop = rt.flow === 1
        rt.flow = 0
        if (stop) break
      }
      return value
    })
  }

  private forIn (x: Expr & { k: 'forin' }, scope: Scope): Eval {
    const of = this.expr(x.of, scope)
    const kind = this.kindOf(x.of)
    const inner = this.inner(scope, true)
    const index = x.index === null ? null : this.local(x.index, inner, x.line, typeof kind === 'string' && kind.startsWith('map<') ? keyOf(kind) : 'int')
    const element = elementOf(kind)
    const store = this.local(x.name, inner, x.line, typeof kind === 'string' && kind.startsWith('matrix<') && typeof element === 'string' ? `${element}[]` : element)
    const body = this.block(x.body, this.inner(inner))
    return this.is(this.last, f => {
      const { rt } = f
      const list: Value = of(f)
      const guard = rt.loopGuard()
      const keys = list instanceof PineMap ? [...list.m.keys()] : null
      if (keys === null && !(list instanceof PineArray) && !(list instanceof PineMatrix)) throw new PineError(isNa(list) ? 'Cannot loop over na' : "'for ... in' needs an array, a map or a matrix")
      if (keys !== null && index === null) throw new PineError("Loop over a map with 'for [key, value] in map'")
      const size = (): number => keys !== null ? keys.length : list instanceof PineArray ? list.a.length : list.rows.length
      let value: Value = NA
      for (let i = 0; i < size(); i++) {
        guard(i)
        index?.(f, keys !== null ? keys[i] : i)
        store(f, keys !== null ? list.m.get(keys[i]) : list instanceof PineArray ? list.a[i] : rowOf(list, i))
        value = body(f)
        const stop = rt.flow === 1
        rt.flow = 0
        if (stop) break
      }
      return value
    })
  }

  private identifier (name: string, scope: Scope): Eval {
    const v = this.lookup(name, scope)
    if (v !== null) return this.is(v.kind, this.load(v, scope))
    const builtin = this.ownValue(name, scope) ?? this.builtinValue(name)
    if (builtin !== null) return builtin
    if (this.functions.has(name) || functionName(name, this.version) in BUILTINS) throw new PineError(`'${name}' is a function; call it with parentheses`)
    throw new PineError(`'${name}' is not declared`)
  }

  /** The variables that a function keeps for itself. */
  private ownValue (written: string, scope: Scope): Eval | null {
    const name = variableName(written, this.version)
    if (scope.layout === this.layout || !Object.hasOwn(ownSeries, name)) return null
    const run = this.builtinCall(name, ownSeries[name], [], false, scope)
    return this.is('float', f => run(f, undefined))
  }

  private builtinValue (written: string): Eval | null {
    const other: Value = constantOf(written, this.version)
    if (other !== undefined) return this.is(variableKind(written, other), () => other)
    const name = variableName(written, this.version)
    if (Object.hasOwn(ALL_SERIES, name)) {
      const at = ALL_SERIES[name]
      return this.is(variableKind(name, undefined), f => at(f.rt, f.rt.bar))
    }
    if (Object.hasOwn(ALL_VARIABLES, name)) {
      const read = ALL_VARIABLES[name]
      // v6 writes out the 1 of `1D`.
      const spelled = this.version >= 6 && (name === 'timeframe.period' || name === 'timeframe.main_period')
      return this.is(variableKind(name, undefined), spelled ? f => (read(f.rt) as string).replace(/^(?=\D)/, '1') : f => read(f.rt))
    }
    if (Object.hasOwn(CONSTANTS, name)) {
      const value: Value = CONSTANTS[name]
      return this.is(variableKind(name, value), () => value)
    }
    return null
  }

  /** Type of a field of a user-defined type. */
  private fieldKind (kind: Kind, name: string): Kind {
    if (kind === 'chart.point') return name === 'price' ? 'float' : 'int'
    return typeof kind === 'string' ? this.shared.types.get(kind)?.fields.find(p => p.name === name)?.kind ?? null : null
  }

  private member (x: Expr & { k: 'member' }, scope: Scope): Eval {
    const name = dotted(x)
    const root = rootOf(x)
    if (name !== null && root.k === 'id' && this.lookup(root.name, scope) === null) {
      const field = this.enumNamed(name.slice(0, name.lastIndexOf('.')))
      if (field !== null) {
        const value = field.fields.get(x.name)
        if (value === undefined) throw new PineError(`The enum has no field '${x.name}'`)
        return this.is(field.id, () => value)
      }
      const library = this.imports.get(root.name)
      if (library !== undefined && x.obj.k === 'id') {
        const v = library.exported.has(x.name) ? library.globals.vars.get(x.name) : undefined
        if (v === undefined) throw new PineError(`The library '${root.name}' exports no '${x.name}'`)
        return this.is(v.kind, this.load(v, scope))
      }
    }
    if (name !== null) {
      const builtin = this.ownValue(name, scope) ?? this.builtinValue(name)
      if (builtin !== null) return builtin
      if (root.k === 'id' && this.lookup(root.name, scope) === null && NAMESPACES.has(root.name)) {
        throw new PineError(name in BUILTINS ? `'${name}' is a function; call it with parentheses` : `'${name}' is not supported`)
      }
    }
    const object = this.expr(x.obj, scope)
    return this.is(this.fieldKind(this.kindOf(x.obj), x.name), f => fieldOf(object(f), x.name))
  }

  /** `x[n]`: the value `n` bars ago. */
  private lookBack (x: Expr, index: Expr, scope: Scope): Eval {
    const n = this.expr(index, scope)
    const offset = (f: Frame): number => {
      const v: number = n(f)
      if (v < 0) throw new PineError(`Cannot look ${-v} bars into the future with [${v}]`)
      return Math.trunc(v)
    }
    const written = dotted(x)
    const name = written === null ? null : variableName(written, this.version)
    const v = x.k === 'id' ? this.lookup(x.name, scope) : null
    if (v === null && name !== null && Object.hasOwn(ALL_SERIES, name)) {
      const at = ALL_SERIES[name]
      return this.is(variableKind(name, undefined), f => {
        const i = f.rt.bar - offset(f)
        return i >= 0 ? at(f.rt, i) : NA
      })
    }
    if (v === null && name !== null && Object.hasOwn(ALL_VARIABLES, name)) {
      const { tracked } = this.shared
      if (!tracked.includes(name)) tracked.push(name)
      const kind = variableKind(name, undefined)
      const none: Value = this.missing(kind)
      return this.is(kind, f => f.rt.tracked(name, f.rt.bar - offset(f)) ?? none)
    }
    if (v !== null) {
      const hist = this.history(v)
      const local = v.layout === scope.layout
      const none: Value = this.missing(v.kind)
      return this.is(v.kind, f => {
        const o = offset(f)
        const home = local ? f : f.g
        const value: Value = o === 0 ? home.v[v.slot] ?? NA : home.h[hist].back(f.rt.bar, o)
        return typeof none !== 'number' && isNa(value) ? none : value
      })
    }
    // Any other expression gets a hidden variable to keep its history.
    const value = this.expr(x, scope)
    const kind = this.kindOf(x)
    const none: Value = this.missing(kind)
    const hidden = this.variable(scope.layout, kind)
    const hist = this.history(hidden)
    const store = this.store(hidden)
    return this.is(kind, f => {
      const now: Value = store(f, value(f))
      const o = offset(f)
      const v: Value = o === 0 ? now : f.h[hist].back(f.rt.bar, o)
      return typeof none !== 'number' && isNa(v) ? none : v
    })
  }

  // --- operators -----------------------------------------------------------

  private binary (x: Expr & { k: 'binary' }, scope: Scope): Eval {
    const a = this.expr(x.l, scope)
    const b = this.expr(x.r, scope)
    const lazy = this.version >= 6
    switch (x.op) {
      // Before v6 both sides are evaluated, so functions on the right see every bar.
      case 'and': return this.is('bool', lazy ? f => isTrue(a(f)) && isTrue(b(f)) : f => { const l = isTrue(a(f)); const r = isTrue(b(f)); return l && r })
      case 'or': return this.is('bool', lazy ? f => isTrue(a(f)) || isTrue(b(f)) : f => { const l = isTrue(a(f)); const r = isTrue(b(f)); return l || r })
      case '==': return this.is('bool', f => equal(a(f), b(f)))
      // Comparing with na is never true.
      case '!=': return this.is('bool', f => { const l: Value = a(f); const r: Value = b(f); return !equal(l, r) && !isNa(l) && !isNa(r) })
      case '<': return this.is('bool', f => a(f) - b(f) < -EPSILON)
      case '>': return this.is('bool', f => a(f) - b(f) > EPSILON)
      case '<=': return this.is('bool', f => a(f) - b(f) <= EPSILON)
      case '>=': return this.is('bool', f => a(f) - b(f) >= -EPSILON)
    }
    const l = this.kindOf(x.l)
    const r = this.kindOf(x.r)
    if (x.op === '/') {
      // Dividing two int constants drops the remainder before v6; other ints keep it.
      const constant = this.version < 6 ? this.constInt(x, scope) : null
      if (constant !== null) return this.is('int', () => constant)
      return this.is('float', this.arithmetic(x.op, a, b))
    }
    const kind = l === 'string' || r === 'string' ? 'string' : l === 'float' || r === 'float' ? 'float' : l === 'int' && r === 'int' ? 'int' : null
    return this.is(kind, this.arithmetic(x.op, a, b))
  }

  private arithmetic (op: string, a: Eval, b: Eval): Eval {
    switch (op) {
      case '+': return f => {
        const l: Value = a(f)
        const r: Value = b(f)
        if (typeof l === 'number' && typeof r === 'number') return l + r
        // An na text is an empty one.
        return isNa(l) ? (typeof r === 'string' ? r : NA) : isNa(r) ? l : l + r
      }
      case '-': return f => a(f) - b(f)
      case '*': return f => a(f) * b(f)
      case '/': return f => a(f) / b(f)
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
          case '/': return b === 0 || (this.version >= 6 && a % b !== 0) ? null : Math.trunc(a / b)
          case '%': return b === 0 ? null : a % b
        }
      }
    }
    return null
  }

  /** Is an expression the same on every bar? */
  private steady (x: Expr, scope: Scope): boolean {
    const all = (...list: Expr[]): boolean => list.every(e => this.steady(e, scope))
    switch (x.k) {
      case 'num': case 'str': case 'bool': case 'color': return true
      case 'id': return this.lookup(x.name, scope)?.steady ?? false
      case 'member': return /^(syminfo|timeframe)\./.test(dotted(x) ?? '')
      case 'unary': return all(x.x)
      case 'binary': return all(x.l, x.r)
      case 'ternary': return all(x.c, x.a, x.b)
      case 'call': {
        const name = functionName(dotted(x.callee) ?? '', this.version)
        return name === 'input' || name.startsWith('input.') || (/^(math\.(?!sum|random)|int$|float$)/.test(name) && all(...x.args.map(a => a.value)))
      }
    }
    return false
  }

  // --- calls ---------------------------------------------------------------

  private call (x: Expr & { k: 'call' }, scope: Scope): Eval {
    const written = dotted(x.callee)
    if (written !== null) {
      if (x.callee.k === 'id') {
        const own = this.functions.get(written)
        if (own !== undefined) {
          const run = this.userCall(own, x.args, false, null, scope)
          return this.is(this.last, f => run(f, undefined))
        }
      }
      const name = functionName(written, this.version)
      const old = this.version < 5 ? this.oldCall(name, x, scope) : null
      if (old !== null) return old
      const special = this.specialCall(name, x, scope)
      if (special !== null) return special
      if (Object.hasOwn(BUILTINS, name)) {
        try {
          const run = this.builtinCall(name, BUILTINS[name], x.args, false, scope)
          const kind = returnOf(name, x.args.map(a => this.kindOf(a.value)), x.types?.map(t => this.canon(t)) ?? null)
          const filled = elementOf(kind) === 'string' && /^(array|matrix)\.(new|from)/.test(name)
          return this.is(kind, filled ? f => emptyTexts(run(f, undefined)) : this.sure(kind === 'string' ? kind : null, f => run(f, undefined)))
        } catch (e) {
          // With a variable called `label`, `label.delete()` is a method of that variable.
          const root = rootOf(x.callee)
          if (x.callee.k !== 'member' || root.k !== 'id' || this.lookup(root.name, scope) === null) throw e
        }
      }
    }
    if (x.callee.k === 'member') {
      const { obj, name } = x.callee
      const library = this.importOf(obj, scope)
      if (library !== null) {
        const fns = library.exported.has(name) ? library.functions.get(name) : undefined
        if (fns === undefined) throw new PineError(`The library '${(obj as Expr & { k: 'id' }).name}' exports no function '${name}'`)
        const run = this.userCall(fns, x.args, false, null, scope)
        return this.is(this.last, f => run(f, undefined))
      }
      const typeName = dotted(obj)
      const type = typeName === null ? null : this.typeNamed(typeName)
      if (type !== null) return this.typeCall(type, name, x.args, scope)
      const root = rootOf(x.callee)
      if (root.k !== 'id' || this.lookup(root.name, scope) !== null || !NAMESPACES.has(root.name) || this.builtinValue(dotted(obj) ?? '') !== null) return this.methodCall(obj, name, x.args, scope)
    }
    throw new PineError(written === null ? 'This cannot be called' : unknownFunction(written))
  }

  /** Functions of v4 and older that are more than another name. */
  private oldCall (name: string, x: Expr & { k: 'call' }, scope: Scope): Eval | null {
    const { args } = x
    const line = x.line
    if (name === 'offset' && args.length === 2) return this.lookBack(args[0].value, args[1].value, scope)
    if (name === 'iff' && args.length === 3) {
      const [c, a, b] = args.map(arg => this.expr(arg.value, scope))
      return this.is(joined(this.kindOf(args[1].value), this.kindOf(args[2].value)), f => { const l: Value = a(f); const r: Value = b(f); return isTrue(c(f)) ? l : r })
    }
    if (name === 'color' && args.length === 2) return this.call({ ...x, callee: { k: 'member', obj: { k: 'id', name: 'color', line }, name: 'new', line } }, scope)
    if (name === 'ta.rsi' && args.length === 2 && args[1].value.k !== 'num') {
      const [a, b] = args.map(arg => this.expr(arg.value, scope))
      // With a series in place of the length, they are averages of the gains and the losses.
      if (this.kindOf(args[1].value) === 'float') return this.is('float', f => 100 - 100 / (1 + a(f) / b(f)))
    }
    return null
  }

  /** Match the arguments of a call to parameters: for each parameter the argument, plus any extra ones. */
  private match (params: BuiltinParam[], args: Arg[], receiver: boolean): Match | string {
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
      let k = fixed.findIndex(p => p.name === name)
      if (k < 0) k = oldParam(fixed.map(p => p.name), name, this.version)
      if (k < 0) return `has no parameter '${name}'`
      if (at[k] >= 0 || (receiver && k === 0)) {
        // Older versions overlook it and use the first one.
        if (this.version < 6) continue
        return `got '${name}' twice`
      }
      at[k] = i
    }
    const missing = fixed.find((p, k) => !p.optional && at[k] < 0 && !(receiver && k === 0))
    return missing === undefined ? { at, rest } : `needs the argument '${missing.name}'`
  }

  /** Match the arguments to each of the parameter lists, in the order this version has them. */
  private matches (name: string, lists: BuiltinParam[][], args: Arg[], receiver: boolean): Array<Match | string> {
    const old = oldParams(name, this.version)?.map(parseParams)
    if (old === undefined) return lists.map(p => this.match(p, args, receiver))
    return lists.map((params, i) => {
      if (i >= old.length) return 'is called in a way this version does not know'
      const m = this.match(old[i], args, receiver)
      if (typeof m === 'string') return m
      return { at: params.filter(p => !p.rest).map(p => m.at[old[i].findIndex(o => o.name === p.name)] ?? -1), rest: m.rest }
    })
  }

  private builtinCall (name: string, builtin: Builtin, args: Arg[], receiver: boolean, scope: Scope, self: Kind = null): (f: Frame, self: Value) => Value {
    const matches = this.matches(name, builtin.params, args, receiver)
    const fits = matches.filter(m => typeof m !== 'string')
    if (fits.length === 0) throw new PineError(`${name}() ${matches[0] as string}`)
    const values = args.map(a => this.expr(a.value, scope))
    const collection = receiver ? self : args.length > 0 ? this.kindOf(args[0].value) : null
    const writes = name === 'str.format' || name.startsWith('log.') ? floatsText : name === 'array.join' ? floatTexts : null
    const plan = (m: Match): Array<Eval | null> => [...m.at, ...m.rest].map((i, k) => {
      if (i < 0) return null
      const kind = this.kindOf(args[i].value)
      if (writes !== null && kind === 'float[]') return f => writes(values[i](f))
      // In a collection of texts, na is an empty one.
      if (kind === 'na' && k > 0 && ((k === 1 && keyOf(collection)) || elementOf(collection)) === 'string') return () => ''
      return values[i]
    })
    const first = plan(fits[0])
    // With chart.points, the form of the call is only known from the value.
    const second = builtin.points === true && typeof matches[1] !== 'string' ? plan(matches[1]) : null
    const site = builtin.init === undefined ? -1 : scope.layout.sites++
    const place = ++this.shared.calls
    const { fn, init } = builtin
    const rewinds = builtin.rewinds === true
    const inLoop = scope.loop === true
    const steady = args.slice(1).every(a => this.steady(a.value, scope))
    return (f, self) => {
      let evals = first
      let head: Value
      if (receiver) head = self
      else if (first.length > 0) head = first[0]?.(f)
      if (second !== null && head instanceof PineObject) evals = second
      const all = new Array<Value>(evals.length)
      for (let i = 0; i < evals.length; i++) all[i] = i === 0 ? head : evals[i]?.(f)
      let state: Value
      if (site >= 0) {
        state = f.s[site]
        if (rewinds && (inLoop || f.looped)) {
          const { bar } = f.rt
          state ??= f.s[site] = { state: init!(steady, place), bar: -1, start: null }
          if (state.bar === bar) state.state = restoreState(state.state, state.start)
          else Object.assign(state, { bar, start: saveState(state.state) })
          state = state.state
        } else {
          state ??= f.s[site] = init!(steady, place)
        }
      }
      const result: Value = fn(f.rt, all, state)
      return result === undefined ? NA : result
    }
  }

  /** Call a function or method of the script, choosing between those of the same name. */
  private userCall (fns: UserFunction[], args: Arg[], receiver: boolean, self: Kind, scope: Scope): (f: Frame, self: Value) => Value {
    const matches = fns.map(fn => this.match(fn.params.map(p => ({ name: p.name, optional: p.value !== null, rest: false })), args, receiver))
    let fits = fns.map((fn, i) => ({ fn, m: matches[i] })).filter((c): c is { fn: UserFunction, m: Match } => typeof c.m !== 'string')
    if (fits.length === 0) throw new PineError(`${fns[0].name}() ${matches[0] as string}`)
    const values = args.map(a => this.expr(a.value, scope))
    if (fits.length > 1) {
      const score = ({ fn, m }: { fn: UserFunction, m: Match }): number => {
        const each = m.at.map((i, k) => i >= 0 ? fit(this.kindOf(args[i].value), fn.params[k].type) : receiver && k === 0 ? fit(self, fn.params[k].type) : 3)
        return each.includes(0) ? 0 : each.reduce((a: number, b) => a + b, 0) / Math.max(1, each.length)
      }
      const scores = fits.map(score)
      const best = Math.max(...scores)
      if (best > 0) fits = fits.filter((_, i) => scores[i] === best)
    }
    const broken = fits[0].fn.error
    if (broken !== null) throw inLibrary(broken, fits[0].fn.library ?? '', 0)
    const calls = fits.map(({ fn, m }) => ({ m, fn, run: this.invoke(fn, scope) }))
    const argsFor = (fn: UserFunction, m: Match, all: Value[], f: Frame, o: Value): Value[] =>
      m.at.map((i, k) => receiver && k === 0 ? o : i >= 0 ? all[i] : fn.params[k].value!(f.g))
    this.last = fits.map(c => c.fn.kind).reduce(joined)
    return (f, o) => {
      const all = values.map(v => v(f))
      if (calls.length === 1) return calls[0].run(f, argsFor(calls[0].fn, calls[0].m, all, f, o))
      const fitting = calls.find(c => argsFor(c.fn, c.m, all, f, o).every((v, k) => fitsType(v, c.fn.params[k].type))) ?? calls[0]
      return fitting.run(f, argsFor(fitting.fn, fitting.m, all, f, o))
    }
  }

  /** Run a function in a frame of its own, which stays for the next bar. */
  private invoke (fn: UserFunction, scope: Scope): (f: Frame, args: Value[]) => Value {
    const stores = fn.params.map(p => this.store(p.variable))
    const missing: Value[] = fn.params.map(p => this.missing(p.type))
    const site = scope.layout.sites++
    const foreign = fn.library !== this.path
    const inLoop = scope.loop === true
    return (f, args) => {
      const { rt } = f
      const frame: Frame = f.s[site] ??= rt.frame(fn.layout, `${f.path}/${site}`, f.g, inLoop || f.looped)
      for (let i = 0; i < stores.length; i++) stores[i](frame, isNa(args[i]) ? missing[i] : args[i])
      const { line } = rt
      let result: Value
      try {
        result = fn.body(frame)
      } catch (e) {
        if (!foreign || fn.library === null) throw e
        if (e instanceof PineError && e.line === 0) e.line = rt.line
        throw inLibrary(e, fn.library, line)
      }
      frame.commit()
      rt.line = line
      return result
    }
  }

  private typeCall (type: UserType, name: string, args: Arg[], scope: Scope): Eval {
    if (name === 'copy') {
      const run = this.builtinCall(`${type.name}.copy`, COPY, args, false, scope)
      return this.is(type.id, f => run(f, undefined))
    }
    if (name !== 'new') {
      throw new PineError(`'${type.name}.${name}' does not exist`)
    }
    const m = this.match(type.fields.map(p => ({ name: p.name, optional: true, rest: false })), args, false)
    if (typeof m === 'string') throw new PineError(`${type.name}.new() ${m}`)
    const values = m.at.map((i, k) => i < 0 ? type.defaults[k] : this.sure(type.fields[k].kind, this.expr(args[i].value, scope)))
    return this.is(type.id, f => {
      const fields: Record<string, Value> = {}
      type.fields.forEach((p, k) => {
        // Defaults are constants, so the frame they run in does not matter.
        const value: Value = values[k]?.(m.at[k] < 0 ? f.g : f)
        fields[p.name] = value === undefined ? NA : value
        if (p.varip) f.rt.keep(value)
      })
      return new PineObject(type.id, fields, type.varips)
    })
  }

  /** `object.name(args)`: which function it is depends on what the object turns out to be. */
  private methodCall (object: Expr, name: string, args: Arg[], scope: Scope): Eval {
    const self = this.expr(object, scope)
    const kind = this.kindOf(object)
    const result: Kind[] = []
    // Methods for the same type can still differ in their other parameters.
    const byType = new Map<string | null, UserFunction[]>()
    for (const fn of this.methods.get(name) ?? []) {
      const { type } = fn.params[0]
      if (fit(kind, type) > 0) byType.set(type, [...(byType.get(type) ?? []), fn])
    }
    const own = Array.from(byType, ([type, fns]) => {
      const run = this.userCall(fns, args, true, kind, scope)
      result.push(this.last)
      return { type, run }
    })
    const builtin = new Map<string, (f: Frame, self: Value) => Value>()
    let problem = ''
    for (const ns of METHOD_NAMESPACES) {
      const full = `${ns}.${name}`
      if (!Object.hasOwn(BUILTINS, full) || (ns !== 'array' && ns !== 'map' && ns !== 'matrix' && typeof kind === 'string' && kind !== 'na' && kind !== ns)) continue
      try {
        builtin.set(ns, this.builtinCall(full, BUILTINS[full], args, true, scope, kind))
        if (fit(kind, ns) > 0 || (typeof kind === 'string' && (ns === 'array' ? kind.endsWith('[]') : kind.startsWith(`${ns}<`)))) result.push(returnOf(full, [kind, ...args.map(a => this.kindOf(a.value))], null))
      } catch (e) {
        // The object may be of another kind that does take these arguments.
        problem = (e as Error).message
      }
    }
    if (own.length === 0 && builtin.size === 0 && name !== 'copy') throw new PineError(problem !== '' ? problem : `There is no method '${name}'`)
    const onlyDrawings = [...builtin.keys()].every(ns => DRAWING_NAMESPACES.has(ns))
    return this.is(name === 'copy' ? kind : result.length === 0 ? null : result.reduce(joined), f => {
      const o: Value = self(f)
      const method = own.length === 1 && builtin.size === 0 && isNa(o) ? own[0] : own.find(m => fitsType(o, m.type))
      if (method !== undefined) return method.run(f, o)
      const ns = namespaceOf(o)
      const run = ns === null ? undefined : builtin.get(ns)
      if (run !== undefined) return run(f, o)
      if (o instanceof PineObject && name === 'copy') return o.copy()
      if (isNa(o)) {
        if (onlyDrawings) return NA
        throw new PineError(`Cannot call '${name}' on na`)
      }
      throw new PineError(`There is no method '${name}' for this value`)
    })
  }

  // --- special calls -------------------------------------------------------

  private specialCall (name: string, x: Expr & { k: 'call' }, scope: Scope): Eval | null {
    if (Object.hasOwn(PLOTS, name)) return this.is('plot', this.plot(name as PlotOutput['kind'], x.args, scope))
    if (Object.hasOwn(INPUTS, name)) return this.input(name, x.args, scope)
    switch (name) {
      case 'indicator': case 'strategy': case 'library': return this.is(null, this.declaration(name, x.args, scope))
      case 'request.security': return this.security(name, SECURITY, x, scope)
      case 'request.security_lower_tf': return this.security(name, LOWER_TF, x, scope)
      case 'request.seed': return this.security(name, SEED, x, scope)
      case 'alert': {
        const named = this.named(name, ALERT, x.args, scope)
        const message = named.message!.eval
        const frequency = named.freq?.eval
        const site = scope.layout.sites++
        return this.is(null, f => {
          const text: Value = message(f)
          f.rt.alert(`${f.path}#${site}`, frequency === undefined ? 'alert.freq_once_per_bar' : frequency(f), () => ({ kind: 'alert', title: '', message: isNa(text) ? 'NaN' : String(text) }))
          return NA
        })
      }
      case 'alertcondition': {
        this.onlyGlobal(name, scope)
        const named = this.named(name, ALERT_CONDITION, x.args, scope)
        const condition = named.condition!.eval
        const site = scope.layout.sites++
        return this.is(null, f => {
          if (!isTrue(condition(f))) return NA
          const read = (key: string, fallback: string): string => { const v: Value = named[key]?.eval(f); return v === undefined || isNa(v) ? fallback : String(v) }
          // The message can name plots that come further down.
          f.rt.after.push(() => {
            f.rt.alert(`condition#${site}`, 'alert.freq_once_per_bar', () => {
              const title = read('title', 'Alert')
              return { kind: 'condition', title, message: expand(f.rt, read('message', title)) }
            })
          })
          return NA
        })
      }
    }
    return null
  }

  /** Arguments of a special call by parameter name. */
  private named (name: string, specs: string[], args: Arg[], scope: Scope): Named {
    const lists = specs.map(parseParams)
    const matches = this.matches(name, lists, args, false)
    // `input.int(1, "x", [1, 2])`: options rather than a minimum.
    const k = matches.findIndex((m, i) => typeof m !== 'string' && !lists[i].some((p, j) => p.name === 'minval' && m.at[j] >= 0 && args[m.at[j]].value.k === 'tuple'))
    const m = matches[k]
    if (k < 0 || typeof m === 'string') throw new PineError(`${name}() ${matches[0] as string}`)
    const out: Named = {}
    lists[k].forEach((p, j) => {
      if (m.at[j] >= 0) out[p.name] = { eval: this.expr(args[m.at[j]].value, scope), expr: args[m.at[j]].value }
    })
    return out
  }

  private onlyGlobal (name: string, scope: Scope): void {
    if (scope !== this.globals) throw new PineError(`${name}() can only be used at the top level of the script, not inside a block or function`)
  }

  private declaration (kind: Program['kind'], args: Arg[], scope: Scope): Eval {
    this.onlyGlobal(kind, scope)
    if (this.declared !== null) throw new PineError(`${kind}() can only be called once`)
    this.declared = kind
    const named = this.named(kind, DECLARATIONS[kind], args, scope)
    const { version } = this
    return f => {
      const { rt } = f
      if (rt.bar > 0) return NA
      const all: Record<string, Value> = {}
      for (const name in named) {
        const v: Value = named[name]!.eval(f)
        if (!isNa(v)) all[name] = v
      }
      rt.info = {
        title: all.title, shorttitle: all.shorttitle, overlay: all.overlay === true, format: all.format, precision: all.precision,
        ordered: all.explicit_plot_zorder === true, args: all
      }
      for (const [drawing, name] of [['line', 'max_lines_count'], ['label', 'max_labels_count'], ['box', 'max_boxes_count'], ['polyline', 'max_polylines_count']] as const) {
        const max: Value = all[name]
        if (max !== undefined) rt.limits[drawing] = Math.max(1, Math.min(drawing === 'polyline' ? 100 : 500, max))
      }
      // The first bar can run several times; orders placed there stay.
      if (kind === 'strategy' && rt.context === null && rt.broker === null) {
        const settings = strategySettings(all, rt.settings, version)
        const own = (rt.market.symbol?.priceCurrency ?? '').toUpperCase()
        const rate = settings.currency === '' || own === '' || settings.currency === own ? () => 1 : () => rt.host.rate(rt, own, settings.currency)
        const pointValue: Value = rt.market.symbol?.pointValue
        const { standard } = rt.host
        const quotes = settings.standardFills && standard !== null ? standard : rt.bars
        // The bars of a lower timeframe have real prices, so they only go with those.
        const inside = (): number[][] | null => standard === null || quotes === standard ? rt.host.inside(rt) : null
        rt.broker = new Broker(rt, settings, tickSize(rt), typeof pointValue === 'number' ? pointValue : 1, minQty(rt), rate, inside, quotes)
      }
      return NA
    }
  }

  private plot (kind: PlotOutput['kind'], args: Arg[], scope: Scope): Eval {
    this.onlyGlobal(kind, scope)
    const named = this.named(kind, PLOTS[kind].params, args, scope)
    const varying = PLOTS[kind].series.filter(name => named[name] !== undefined).map(name => ({ name, eval: named[name]!.eval }))
    const fixed = Object.keys(named).filter(name => !PLOTS[kind].series.includes(name)).map(name => ({ name, eval: named[name]!.eval }))
    const index = this.shared.plots++
    const ref = new PlotRef(kind === 'hline' ? 'hline' : 'plot', index)
    // Backgrounds and fills used to be see-through unless the script said otherwise.
    const see = this.version < 5 && (kind === 'bgcolor' || kind === 'fill') ? 90 : undefined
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
      const transp: Value = output.opts.transp ?? see
      for (const v of varying) {
        let value: Value = v.eval(f)
        if (transp !== undefined && v.name.startsWith('color') && typeof value === 'string' && value.endsWith('FF')) value = withTransparency(value, transp)
        output.series[v.name][rt.bar] = value
      }
      return ref
    }
  }

  private input (name: string, args: Arg[], scope: Scope): Eval {
    const fallback = this.target
    const named = this.named(name, this.version < 5 && name === 'input' ? oldParams(name, this.version)! : INPUTS[name], args, scope)
    const index = this.shared.inputs++
    const defval = named.defval!
    const sourceName = defval.expr.k === 'id' && SOURCES.includes(defval.expr.name) && this.lookup(defval.expr.name, scope) === null ? defval.expr.name : null
    const kind = this.kindOf(defval.expr)
    let type = name.slice('input.'.length) as InputType
    if (name === 'input') {
      type = sourceName !== null ? 'source' : 'string'
      if (kind === 'bool' || kind === 'color' || kind === 'int' || kind === 'float') type = kind
      // Another series of the script, as opposed to a number.
      if (kind === 'float' && this.constant(defval.expr, scope) === undefined) type = 'source'
      const old = named.type === undefined ? null : dotted(named.type.expr)
      if (old !== null) type = constantOf(old, this.version) ?? type
    }
    const choices = typeof kind === 'string' ? this.shared.enums.get(kind) : undefined

    const resolve = (f: Frame): Value => {
      const { rt } = f
      const get = (key: string): Value => named[key]?.eval(f)
      const first: Value = type === 'source' ? sourceName ?? 'close' : get('defval')
      const info: InputInfo = { type, title: fallback, defval: first instanceof EnumValue ? first.title : first }
      for (const key of ['title', 'minval', 'maxval', 'step', 'options', 'group', 'tooltip', 'inline', 'confirm', 'active'] as const) {
        const v: Value = get(key)
        if (v !== undefined && !isNa(v)) Object.assign(info, { [key]: v })
      }
      if (type === 'enum' && choices !== undefined) info.options = (info.options as EnumValue[] | undefined ?? [...choices.fields.values()]).map(o => (o).title)
      rt.inputInfo[index] = info
      const given: Value = rt.inputs[index]
      if (given === undefined || given === null || isNa(given)) return first
      if (type === 'enum') return [...choices?.fields.values() ?? []].find(o => o.title === given || o.name === given) ?? first
      return type === 'color' && given.length === 7 ? `${given}FF` : given
    }
    if (type === 'source') {
      // Another series of the script can be a source too; then it has no name to choose.
      return this.is('float', f => {
        const { rt } = f
        if (!(index in rt.inputValues)) {
          const v: Value = resolve(f)
          rt.inputValues[index] = sourceName === null && isNa(rt.inputs[index]) ? null : v
        }
        const source: Value = rt.inputValues[index]
        return source === null || !Object.hasOwn(sources, source) ? defval.eval(f) : sources[source](rt, rt.bar)
      })
    }
    return this.is(type === 'enum' || name === 'input' ? kind : type === 'int' || type === 'time' ? 'int' : type === 'float' || type === 'price' ? 'float' : type === 'bool' || type === 'color' ? type : 'string', f => {
      const { rt } = f
      if (!(index in rt.inputValues)) rt.inputValues[index] = resolve(f)
      return rt.inputValues[index]
    })
  }

  /** The value of a constant expression, or undefined when it can change or is not known. */
  private constant (x: Expr, scope: Scope): number | undefined {
    if (x.k === 'num') return x.v
    if (x.k === 'unary' && x.x.k === 'num') return x.op === '-' ? -x.x.v : x.x.v
    if (x.k === 'binary') {
      const a = this.constant(x.l, scope)
      const b = this.constant(x.r, scope)
      if (a !== undefined && b !== undefined) return 0
    }
    return this.constInt(x, scope) ?? undefined
  }

  private security (name: string, specs: string[], x: Expr & { k: 'call' }, scope: Scope): Eval {
    const lower = name === 'request.security_lower_tf'
    const named = this.named(name, specs, x.args, scope)
    const inLibrary = this.needs === null
    const symbol = named.symbol!.eval
    const source = named.source?.eval
    const timeframe = named.timeframe?.eval ?? (() => '')
    const { eval: expression, expr } = named.expression!
    const kind = this.kindOf(expr)
    const arity = Array.isArray(kind) ? kind.length : 0
    const none: Value = this.missing(kind)
    // Before v3, values showed before their bar had closed unless asked otherwise.
    const early = this.version < 3
    const is = (v: Value, ...names: Value[]): boolean => v === true || names.includes(v)
    const index = scope.layout.sites++
    return this.is(!lower ? kind : Array.isArray(kind) ? kind.map(k => typeof k === 'string' ? `${k}[]` : null) : typeof kind === 'string' ? `${kind}[]` : null, f => {
      const { rt } = f
      const gaps = is(named.gaps?.eval(f), 'barmerge.gaps_on')
      const lookahead = named.lookahead === undefined ? early : is(named.lookahead.eval(f), 'barmerge.lookahead_on')
      // The same object for the life of the frame: its key is used on every bar.
      const site: Site = f.s[index] ??= new SiteRef(
        `${f.path}#${index}`, f.path, x, expression, named.ignore_invalid_symbol?.eval(f) === true, currencyOf(named.currency?.eval(f)), Math.max(0, Math.trunc(Number(named.calc_bars_count?.eval(f))) || 0)
      )
      const { plan } = rt
      const captured = plan?.capture(site.key, rt.bar, () => expression(f))
      // Nothing that was asked for here depends on what this one gives.
      const skip = plan !== null && !inLibrary && !plan.answers.has(x)
      const id: Value = skip ? NA : source === undefined ? symbol(f) : `SEED_${source(f)}:${symbol(f)}`
      const period: Value = timeframe(f)
      if (lower && !isNa(period) && period !== '' && timeframeSeconds(parseTimeframe(period)) > rt.seconds) {
        if (plan === null && named.ignore_invalid_timeframe?.eval(f) !== true) {
          throw new PineError(`request.security_lower_tf cannot load timeframe '${period}', which is higher than the '${formatTimeframe(rt.market.timeframe)}' of the script`)
        }
        return arity === 0 ? NA : Array.from({ length: arity }, () => NA)
      }
      const context = skip ? null : rt.host.context(rt, id, period, site)
      if (context === 'self') {
        const value = captured === undefined ? expression(f) : captured.value
        return !lower ? value : arity === 0 ? new PineArray([value]) : (value as Value[]).map(v => new PineArray([v]))
      }
      if (context === null) return !lower ? none : arity === 0 ? new PineArray([]) : Array.from({ length: arity }, () => new PineArray([]))
      if (lower) return context.valuesInside(rt, site, arity)
      const value: Value = context.valueAt(rt, site, gaps, lookahead)
      return typeof none !== 'number' && isNa(value) ? none : value
    })
  }
}

interface Match { at: number[], rest: number[] }
type Named = Record<string, { eval: Eval, expr: Expr } | undefined>

/** A class rather than a plain object, so that saving call-site state leaves it alone. */
class SiteRef implements Site {
  constructor (
    readonly key: string,
    readonly path: string,
    readonly call: object,
    readonly expression: Eval,
    readonly ignoreInvalid: boolean,
    readonly currency: string,
    readonly limit: number
  ) {}
}

/** The code of a currency, or '' for none. */
const currencyOf = (v: Value): string => isNa(v) || v === undefined || v === 'NONE' ? '' : String(v).toUpperCase()

/** A new collection of texts starts with empty ones. */
function emptyTexts (v: Value): Value {
  for (const list of v instanceof PineMatrix ? v.rows : [v.a as Value[]]) list.forEach((x, i) => { if (isNa(x)) list[i] = '' })
  return v
}

const COPY: Builtin = {
  params: [parseParams('object')],
  fn: (_, [o]) => {
    if (!(o instanceof PineObject)) throw new PineError('Cannot copy na')
    return o.copy()
  }
}

/** Does the statement put something on the chart or ask for input? Demonstrations in a library do, its setup does not. */
function drawsSomething (s: Stmt): boolean {
  const callsIn = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(callsIn)
    if (typeof node !== 'object' || node === null) return false
    const x = node as Expr
    if (x.k === 'call') {
      const name = dotted(x.callee) ?? ''
      if (Object.hasOwn(PLOTS, name) || Object.hasOwn(INPUTS, name) || name === 'library' || /^(line|label|box|table|linefill|polyline|strategy|alert|alertcondition|log)\b/.test(name)) return true
    }
    return Object.values(node).some(callsIn)
  }
  return callsIn(s)
}

const declaredBy = (stmts: Stmt[], name: string): boolean => stmts.some(s => s.k === 'decl' ? s.name === name : s.k === 'tupledecl' && s.names.includes(name))

/** An error inside a library, as the line of the script that uses it. */
function inLibrary (e: unknown, path: string, line: number): unknown {
  return e instanceof PineError && !e.message.startsWith('In the library') ? new PineError(`In the library '${path}', line ${e.line}: ${e.message}`, line) : e
}

function fieldOf (o: Value, name: string): Value {
  if (!(o instanceof PineObject)) throw new PineError(isNa(o) ? `Cannot read '${name}' of na` : `This value has no field '${name}'`)
  if (!Object.hasOwn(o.f, name)) throw new PineError(`The type '${o.type}' has no field '${name}'`)
  return o.f[name]
}

function unknownFunction (name: string): string {
  const now = functionName(name, 4)
  if (now !== name) return `There is no function '${name}'; since Pine Script v5 it is '${now}'`
  const ns = name.slice(0, name.indexOf('.'))
  return name.includes('.') && NAMESPACES.has(ns) ? `'${name}' is not supported` : `There is no function '${name}'`
}
