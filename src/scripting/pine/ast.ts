/** Syntax tree produced by the Pine Script parser. */

export interface Arg { name: string | null, value: Expr }
export interface Param { name: string, type: string | null, value: Expr | null }
export interface SwitchCase { test: Expr | null, body: Stmt[] }

export type Expr = { line: number } & (
  | { k: 'num', v: number, int: boolean }
  | { k: 'str', v: string }
  | { k: 'bool', v: boolean }
  | { k: 'color', v: string }
  | { k: 'id', name: string }
  | { k: 'member', obj: Expr, name: string }
  | { k: 'call', callee: Expr, args: Arg[], types: string[] }
  | { k: 'index', obj: Expr, index: Expr }
  | { k: 'unary', op: string, x: Expr }
  | { k: 'binary', op: string, l: Expr, r: Expr }
  | { k: 'ternary', c: Expr, a: Expr, b: Expr }
  | { k: 'tuple', items: Expr[] }
  | { k: 'if', c: Expr, then: Stmt[], else: Stmt[] | null }
  | { k: 'switch', subject: Expr | null, cases: SwitchCase[] }
  | { k: 'for', name: string, from: Expr, to: Expr, by: Expr | null, body: Stmt[] }
  | { k: 'forin', index: string | null, name: string, of: Expr, body: Stmt[] }
  | { k: 'while', c: Expr, body: Stmt[] }
)

export type Stmt = { line: number } & (
  | { k: 'decl', mode: '' | 'var' | 'varip', type: string | null, name: string, value: Expr }
  | { k: 'tupledecl', names: string[], value: Expr }
  | { k: 'assign', op: string, target: Expr, value: Expr }
  | { k: 'func', name: string, params: Param[], body: Stmt[], method: boolean }
  | { k: 'type', name: string, fields: Param[] }
  | { k: 'expr', x: Expr }
  | { k: 'break' }
  | { k: 'continue' }
)
