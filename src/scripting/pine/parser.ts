import type { Arg, Expr, Field, Param, Stmt, SwitchCase } from './ast'
import { tokenize, type Token, type TokenType } from './lexer'
import { PineError } from './values'

const ASSIGN_OPS = new Set([':=', '+=', '-=', '*=', '/=', '%='])
const QUALIFIERS = new Set(['series', 'simple', 'const', 'input'])
const RESERVED = new Set(['if', 'else', 'for', 'while', 'switch', 'var', 'varip', 'and', 'or', 'not', 'true', 'false', 'break', 'continue', 'import', 'export'])

const BINARY: Record<string, number> = {
  or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6
}

export function parse (source: string): Stmt[] {
  return new Parser(tokenize(source)).program()
}

class Parser {
  private p = 0

  constructor (private readonly tokens: Token[]) {}

  program (): Stmt[] {
    const out: Stmt[] = []
    while (!this.at('eof')) {
      if (this.at('in')) throw new PineError('Unexpected indentation', this.cur.line)
      out.push(...this.statementLine())
    }
    return out
  }

  // --- token helpers -------------------------------------------------------

  private get cur (): Token { return this.tokens[this.p] }
  private at (t: TokenType): boolean { return this.tokens[this.p].t === t }
  private peek (n = 1): Token { return this.tokens[Math.min(this.p + n, this.tokens.length - 1)] }
  private is (v: string, tok = this.cur): boolean { return (tok.t === 'op' || tok.t === 'id') && tok.v === v }

  private eat (v: string): boolean {
    if (!this.is(v)) return false
    this.p++
    return true
  }

  private expect (v: string): void {
    if (!this.eat(v)) this.fail(`expected '${v}'`)
  }

  private fail (what: string): never {
    const { t, v, line, wrapped } = this.cur
    const found = t === 'eof' ? 'the end of the script' : t === 'nl' ? 'the end of the line' : t === 'in' || t === 'de' ? 'a change of indentation' : `'${v}'`
    const hint = wrapped ? ' (a line indented by a number of spaces that is not a multiple of 4 continues the line before it; indent blocks by 4 spaces)' : ''
    throw new PineError(`Syntax error at ${found}: ${what}${hint}`, line)
  }

  private name (): string {
    if (!this.at('id') || RESERVED.has(this.cur.v)) this.fail('expected a name')
    return this.tokens[this.p++].v
  }

  /** Run `f`; if it returns null, go back to where it started. */
  private attempt<T> (f: () => T | null): T | null {
    const start = this.p
    const r = f()
    if (r === null) this.p = start
    return r
  }

  // --- statements ----------------------------------------------------------

  /** One logical line: statements separated by commas. */
  private statementLine (): Stmt[] {
    const out = [this.statement()]
    while (this.is(',')) {
      this.p++
      out.push(this.statement())
    }
    this.endOfLine()
    return out
  }

  private endOfLine (): void {
    if (this.at('nl')) { this.p++; return }
    // A block already consumed its own line end.
    const before = this.tokens[this.p - 1].t
    if (this.at('eof') || this.at('de') || before === 'de' || before === 'nl') return
    this.fail('expected the end of the line')
  }

  private block (): Stmt[] {
    if (!this.at('nl')) {
      const out = [this.statement()]
      while (this.eat(',')) out.push(this.statement())
      if (this.at('nl')) this.p++
      return out
    }
    this.p++
    if (!this.at('in')) this.fail('expected a block indented by 4 spaces')
    this.p++
    const out: Stmt[] = []
    while (!this.at('de') && !this.at('eof')) out.push(...this.statementLine())
    if (this.at('de')) this.p++
    return out
  }

  private statement (): Stmt {
    const line = this.cur.line
    const tok = this.cur
    if (tok.t === 'id') {
      switch (tok.v) {
        case 'var': case 'varip': {
          this.p++
          const type = this.declaredType()
          const name = this.name()
          this.expect('=')
          return { k: 'decl', mode: tok.v, type, name, value: this.value(), line }
        }
        case 'break': case 'continue': this.p++; return { k: tok.v, line }
        case 'import': return this.importLine()
        case 'export': {
          this.p++
          const s = this.statement()
          if (s.k !== 'func' && s.k !== 'type' && s.k !== 'enum' && s.k !== 'decl') throw new PineError("Only functions, methods, types, enums and constants can follow 'export'", line)
          return { ...s, exported: true }
        }
        case 'once': {
          const once = this.attempt(() => {
            this.p++
            const c = this.at('nl') ? null : this.expr()
            return this.at('nl') && this.peek().t === 'in' ? { c } : null
          })
          if (once !== null) return { k: 'once', c: once.c, body: this.block(), line }
        }
      }
      if (tok.v === 'type' && this.peek().t === 'id' && this.peek(2).t === 'nl') return this.typeDef()
      if (tok.v === 'enum' && this.peek().t === 'id' && this.peek(2).t === 'nl') return this.enumDef()
      if (tok.v === 'method' && this.peek().t === 'id' && this.isFunction(this.p + 1)) {
        this.p++
        return this.func(true)
      }
      if (this.isFunction(this.p)) return this.func(false)
      const typed = this.attempt(() => {
        const type = this.type()
        if (type === null || !this.at('id') || !this.is('=', this.peek())) return null
        const name = this.name()
        this.p++
        return { type, name }
      })
      if (typed !== null) return { k: 'decl', mode: '', ...typed, value: this.value(), line }
      if (QUALIFIERS.has(tok.v) && this.peek().t === 'id' && this.is('=', this.peek(2))) this.p++
      if (this.is('=', this.peek())) {
        const name = this.name()
        this.p++
        return { k: 'decl', mode: '', type: null, name, value: this.value(), line }
      }
    }
    if (this.is('[')) {
      const names = this.attempt(() => {
        this.p++
        const list: string[] = []
        do {
          if (!this.at('id')) return null
          list.push(this.tokens[this.p++].v)
        } while (this.eat(','))
        return this.eat(']') && this.eat('=') ? list : null
      })
      if (names !== null) return { k: 'tupledecl', names, value: this.value(), line }
    }
    const x = this.value()
    if (this.at('op') && ASSIGN_OPS.has(this.cur.v)) {
      const op = this.tokens[this.p++].v
      if (x.k !== 'id' && x.k !== 'member') throw new PineError(`Only a variable or a field can be on the left of '${op}'`, line)
      return { k: 'assign', op, target: x, value: this.value(), line }
    }
    return { k: 'expr', x, line }
  }

  /** Is the token at `at` the name in `name(...) =>`? */
  private isFunction (at: number): boolean {
    if (this.tokens[at].t !== 'id' || !this.is('(', this.tokens[at + 1])) return false
    let depth = 0
    for (let i = at + 1; i < this.tokens.length; i++) {
      const tok = this.tokens[i]
      if (tok.t === 'nl' || tok.t === 'eof') return false
      if (tok.t !== 'op') continue
      if (tok.v === '(' || tok.v === '[') depth++
      if ((tok.v === ')' || tok.v === ']') && --depth === 0) return this.is('=>', this.tokens[i + 1])
    }
    return false
  }

  private func (method: boolean): Stmt {
    const line = this.cur.line
    const name = this.name()
    this.expect('(')
    const params: Param[] = []
    while (!this.is(')')) {
      params.push(this.param())
      if (!this.eat(',')) break
    }
    this.expect(')')
    this.expect('=>')
    return { k: 'func', name, params, body: this.block(), method, exported: false, line }
  }

  private param (): Param {
    const type = this.declaredType()
    const name = this.name()
    return { name, type, value: this.eat('=') ? this.expr() : null }
  }

  private typeDef (): Stmt {
    const line = this.cur.line
    this.p++
    const name = this.name()
    this.p++
    if (!this.at('in')) this.fail('expected the fields of the type, indented by 4 spaces')
    this.p++
    const fields: Field[] = []
    while (!this.at('de') && !this.at('eof')) {
      const varip = this.eat('varip')
      fields.push({ ...this.param(), varip })
      this.endOfLine()
    }
    if (this.at('de')) this.p++
    return { k: 'type', name, fields, exported: false, line }
  }

  private enumDef (): Stmt {
    const line = this.cur.line
    this.p++
    const name = this.name()
    this.p++
    if (!this.at('in')) this.fail('expected the fields of the enum, indented by 4 spaces')
    this.p++
    const fields: Array<{ name: string, title: string | null }> = []
    while (!this.at('de') && !this.at('eof')) {
      const field = this.name()
      let title: string | null = null
      if (this.eat('=')) {
        if (!this.at('str')) this.fail('expected a string as the title of the field')
        title = this.tokens[this.p++].v
      }
      if (fields.some(f => f.name === field)) throw new PineError(`'${name}' has two fields called '${field}'`, this.cur.line)
      fields.push({ name: field, title })
      this.endOfLine()
    }
    if (this.at('de')) this.p++
    return { k: 'enum', name, fields, exported: false, line }
  }

  /** `import user/library/1 as alias` */
  private importLine (): Stmt {
    const line = this.cur.line
    this.p++
    let path = ''
    while (!this.at('nl') && !this.at('eof') && !this.is(',') && !this.is('as')) path += this.tokens[this.p++].v
    const parts = path.split('/')
    if (parts.length !== 3 || parts.includes('')) throw new PineError("Write an import like 'import user/library/1 as name'", line)
    return { k: 'import', path, alias: this.eat('as') ? this.name() : parts[1], line }
  }

  /** The type in front of a name, when there is one. */
  private declaredType (): string | null {
    const type = this.attempt(() => {
      const t = this.type()
      return t !== null && this.at('id') ? t : null
    })
    // `series x`: a qualifier without a type.
    if (type === null && this.at('id') && QUALIFIERS.has(this.cur.v) && this.peek().t === 'id') this.p++
    return type
  }

  private type (): string | null {
    while (this.at('id') && QUALIFIERS.has(this.cur.v) && this.peek().t === 'id') this.p++
    if (!this.at('id') || RESERVED.has(this.cur.v)) return null
    let type = this.tokens[this.p++].v
    while (this.is('.') && this.peek().t === 'id') {
      type += '.' + this.peek().v
      this.p += 2
    }
    if (this.is('<')) {
      this.p++
      const args = this.typeList()
      if (args === null) return null
      type = type === 'array' ? `${args[0]}[]` : `${type}<${args.join(',')}>`
    }
    if (this.is('[') && this.is(']', this.peek())) {
      this.p += 2
      type += '[]'
    }
    return type
  }

  /** `int, float>` after the opening `<`. */
  private typeList (): string[] | null {
    const out: string[] = []
    do {
      const t = this.type()
      if (t === null) return null
      out.push(t)
    } while (this.eat(','))
    return this.eat('>') ? out : null
  }

  // --- expressions ---------------------------------------------------------

  /** An expression, or a structure used for its value. */
  private value (): Expr {
    const line = this.cur.line
    if (this.at('id')) {
      switch (this.cur.v) {
        case 'if': return this.ifExpr()
        case 'switch': return this.switchExpr()
        case 'for': return this.forExpr()
        case 'while': {
          this.p++
          const c = this.expr()
          return { k: 'while', c, body: this.indented(), line }
        }
      }
    }
    return this.expr()
  }

  private indented (): Stmt[] {
    if (!this.at('nl')) this.fail('expected the end of the line')
    return this.block()
  }

  private ifExpr (): Expr {
    const line = this.cur.line
    this.p++
    const c = this.expr()
    const then = this.indented()
    let otherwise: Stmt[] | null = null
    if (this.is('else')) {
      this.p++
      if (this.is('if')) {
        const elseLine = this.cur.line
        otherwise = [{ k: 'expr', x: this.ifExpr(), line: elseLine }]
      } else {
        otherwise = this.indented()
      }
    }
    return { k: 'if', c, then, else: otherwise, line }
  }

  private switchExpr (): Expr {
    const line = this.cur.line
    this.p++
    const subject = this.at('nl') ? null : this.expr()
    if (!this.at('nl') || this.peek().t !== 'in') this.fail('expected the cases of the switch, indented by 4 spaces')
    this.p += 2
    const cases: SwitchCase[] = []
    while (!this.at('de') && !this.at('eof')) {
      const test = this.is('=>') ? null : this.expr()
      this.expect('=>')
      cases.push({ test, body: this.block() })
    }
    if (this.at('de')) this.p++
    return { k: 'switch', subject, cases, line }
  }

  private forExpr (): Expr {
    const line = this.cur.line
    this.p++
    if (this.eat('[')) {
      const index = this.name()
      this.expect(',')
      const name = this.name()
      this.expect(']')
      this.expect('in')
      const of = this.expr()
      return { k: 'forin', index, name, of, body: this.indented(), line }
    }
    const name = this.name()
    if (this.eat('in')) {
      const of = this.expr()
      return { k: 'forin', index: null, name, of, body: this.indented(), line }
    }
    this.expect('=')
    const from = this.expr()
    this.expect('to')
    const to = this.expr()
    const by = this.eat('by') ? this.expr() : null
    return { k: 'for', name, from, to, by, body: this.indented(), line }
  }

  private expr (): Expr {
    const c = this.binary(1)
    if (!this.is('?')) return c
    this.p++
    const a = this.expr()
    this.expect(':')
    return { k: 'ternary', c, a, b: this.expr(), line: c.line }
  }

  private binary (min: number): Expr {
    let l = this.unary()
    for (;;) {
      const tok = this.cur
      const rank = tok.t === 'op' || tok.t === 'id' ? BINARY[tok.v] : undefined
      if (rank === undefined || rank < min) return l
      this.p++
      l = { k: 'binary', op: tok.v, l, r: this.binary(rank + 1), line: tok.line }
    }
  }

  private unary (): Expr {
    const { v, line } = this.cur
    if (this.eat('-') || this.eat('+') || this.eat('not')) return { k: 'unary', op: v, x: this.unary(), line }
    return this.postfix()
  }

  private postfix (): Expr {
    let x = this.primary()
    for (;;) {
      const line = this.cur.line
      if (this.eat('.')) {
        if (!this.at('id')) this.fail('expected a name after the dot')
        x = { k: 'member', obj: x, name: this.tokens[this.p++].v, line }
      } else if (this.is('(')) {
        x = { k: 'call', callee: x, args: this.args(), types: [], line }
      } else if (this.eat('[')) {
        const index = this.expr()
        this.expect(']')
        x = { k: 'index', obj: x, index, line }
      } else if (this.is('<') && x.k === 'member' && x.name === 'new') {
        const types = this.attempt(() => {
          this.p++
          const list = this.typeList()
          return list !== null && this.is('(') ? list : null
        })
        if (types === null) return x
        x = { k: 'call', callee: x, args: this.args(), types, line }
      } else {
        return x
      }
    }
  }

  private args (): Arg[] {
    this.expect('(')
    const out: Arg[] = []
    while (!this.is(')')) {
      let name: string | null = null
      if (this.at('id') && this.is('=', this.peek())) {
        name = this.cur.v
        this.p += 2
      }
      out.push({ name, value: this.expr() })
      if (!this.eat(',')) break
    }
    this.expect(')')
    return out
  }

  private primary (): Expr {
    const { t, v, line } = this.cur
    switch (t) {
      case 'num': this.p++; return { k: 'num', v: Number(v), int: /^\d+$/.test(v), line }
      case 'str': this.p++; return { k: 'str', v, line }
      case 'color': this.p++; return { k: 'color', v, line }
      case 'id':
        if (v === 'true' || v === 'false') { this.p++; return { k: 'bool', v: v === 'true', line } }
        if (RESERVED.has(v)) this.fail('expected a value')
        this.p++
        return { k: 'id', name: v, line }
      case 'op':
        if (this.eat('(')) {
          const x = this.expr()
          this.expect(')')
          return x
        }
        if (this.eat('[')) {
          const items: Expr[] = []
          while (!this.is(']')) {
            items.push(this.expr())
            if (!this.eat(',')) break
          }
          this.expect(']')
          return { k: 'tuple', items, line }
        }
    }
    return this.fail('expected a value')
  }
}
