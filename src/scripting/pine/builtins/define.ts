import type { Runtime } from '../runtime'
import { PineError, type Value } from '../values'

export interface BuiltinParam { name: string, optional: boolean, rest: boolean }

export interface Builtin {
  /** Accepted parameter lists; the first that fits the call is used, and `fn` gets one argument for each of its names. */
  params: BuiltinParam[][]
  /** The second list takes chart.points: it is used when the first argument turns out to be one. */
  points?: boolean
  /**
   * Creates the state kept for each place the function is called from. `steady`: its arguments are the same on every bar, except for the first one.
   * `place` is the number of that place in the text of the script.
   */
  init?: (steady: boolean, place: number) => Value
  /** Called again on the same bar, as in a loop, it starts from the state it had when the bar began. */
  rewinds?: boolean
  fn: (rt: Runtime, args: Value[], state: Value) => Value
}

export type Builtins = Record<string, Builtin>

/** `'source, length?'`: names in order, `?` for optional and a leading `...` for any number more. */
export function parseParams (spec: string): BuiltinParam[] {
  return spec.split(',').map(p => p.trim()).filter(p => p !== '').map(p => ({
    name: p.replace(/^\.\.\.|\?$/g, ''),
    optional: p.endsWith('?') || p.startsWith('...'),
    rest: p.startsWith('...')
  }))
}

export function def (params: string | string[], fn: Builtin['fn'], init?: Builtin['init']): Builtin {
  return { params: ([] as string[]).concat(params).map(parseParams), fn, init }
}

/** A window length, checked the way Pine does. */
export function length (v: Value, name = 'length', least = 1): number {
  const n = Math.trunc(v as number)
  if (!(n >= least)) throw new PineError(`'${name}' must be ${least} or more, but it is ${v !== v ? 'na' : String(v)}`)
  return n
}
