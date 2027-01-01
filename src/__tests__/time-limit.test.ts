import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import ScriptEngine from '../scripting/ScriptEngine'
import { TimeLimitError, addTimeChecks, createTimeLimit } from '../scripting/timeLimit'
import type { CandleData } from '../types'

function run (source: string, limitMs: number): unknown {
  const { checkTime, checkEach } = createTimeLimit(limitMs)
  return new Function('__checkTime', '__checkEach', `"use strict"; ${addTimeChecks(source)}`)(checkTime, checkEach)
}

describe('addTimeChecks', () => {
  const sources = {
    'loops of every kind': `
      const out = []
      for (let i = 0; i < 3; i++) out.push(i)
      for (let i = 0, j = 5; i < j; i++, j--) { if (i === 1) continue; out.push(i * j) }
      let n = 0
      for (;;) { if (++n > 4) break }
      for (;n < 9;) n += 2
      outer: for (const a of [1, 2, 3]) { for (const b of [1, 2]) { if (b === 2) continue outer; if (a === 3) break outer; out.push([a, b]) } }
      for (const [k, v] of Object.entries({ x: 1, y: 2 })) out.push(k + v)
      for (const key in { p: 1, q: 2 }) out.push(key)
      for (let of of [7, 8]) out.push(of)
      while (n-- > 5) out.push(n)
      do { n++ } while (n < 7)
      do n++; while (n < 9)
      return [out, n]`,
    'functions of every kind': `
      function fib (n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }
      const double = x => x * 2, pair = (a, b = 2) => ({ a, b }), nested = a => b => c => a + b + c
      const block = x => { return x ? 'yes' : 'no' }
      let last
      const assign = x => last = x, choose = x => x ? 'a' : 'b', either = (a, b) => a || b, comma = [x => x, 5]
      const named = function inner (n) { return n > 0 ? inner(n - 1) : 'done' }
      function * count () { let i = 0; while (true) yield i++ }
      const firsts = []
      for (const i of count()) { if (i > 3) break; firsts.push(i) }
      assign(4)
      return [fib(10), double(3), pair(1), nested(1)(2)(3), block(0), last, choose(0), either(0, 9), comma[0](1), comma.length, named(3), firsts]`,
    'names that look like loops': `
      const o = { for: 1, while: x => x, function: 2, of: 3, do (x) { return x } }
      return [o.for, o.while(4), o?.while(5), o.function, o.of, o.do(6), Symbol.for('s') === Symbol.for('s')]`,
    'strings, templates and comments': `
      // while (true) { it's "fine" }
      /* for (;;) => { */
      const s = 'while (1) "x"', d = "for (;;) { '", t = \`while (\${[1, 2].map(x => \`<\${x}>\`).join('}')}) => {\`
      return [s, d, t, 'it\\'s', \`\\\`$ {\${ { a: '}' }.a }\`]`,
    'slashes that divide or start a pattern': `
      let i = 8
      const a = i++ / 2 / 1, b = (i + 1) / 2, c = [6][0] / 3
      const words = 'a/b while (x) c'.split(/[/ ]|while \\(x\\)/).filter(w => /\\w/.test(w))
      return [a, b, c, words, 'x"y'.replace(/"/g, '/'), /=>/.test('=>')]`
  }
  Object.entries(sources).forEach(([name, source]) => {
    it(`doesn't change ${name}`, () => {
      const expected = new Function(`"use strict"; ${source}`)()
      assert.deepEqual(run(source, 60_000), expected)
      assert.equal(addTimeChecks(source).split('\n').length, source.split('\n').length)
    })
  })

  const endless = {
    while: 'while (true) {}',
    'do while': 'do {} while (true)',
    for: 'for (;;) {}',
    'for with a counter': 'for (let i = 0; i >= 0; i++) ;',
    'for of a generator': 'function * g () { while (true) yield 1 }\nfor (const x of g()) {}',
    'for of an iterator without a loop': 'const it = { [Symbol.iterator]: () => ({ next: () => ({ value: 1, done: false }) }) }\nfor (const x of it) {}',
    'slow recursion': 'const f = n => n < 2 ? n : f(n - 1) + f(n - 2)\nf(80)',
    'slow callbacks': 'new Array(1e6).fill(0).map((_, i, all) => all.indexOf(i + 1))',
    'a loop that catches the error': 'while (true) { try { while (true) {} } catch {} }'
  }
  Object.entries(endless).forEach(([name, source]) => {
    it(`stops ${name}`, () => {
      const start = performance.now()
      assert.throws(() => run(source, 20), TimeLimitError)
      assert.ok(performance.now() - start < 1_500)
    })
  })
})

describe('ScriptEngine time limit', () => {
  const bars = (length: number): CandleData[] =>
    Array.from({ length }, (_, i) => ({ timestamp: i, open: 1, high: 2, low: 0, close: 1, volume: 1 }))

  it('reports a script that never ends when it is compiled', () => {
    assert.throws(() => ScriptEngine.getInstance().compile("study('UNIT_ENDLESS')\nwhile (true) {}\nplot(close)"), /Script stopped: it took more than 2 s/)
  })

  it('still reports syntax errors as they were typed', () => {
    assert.throws(() => ScriptEngine.getInstance().compile("study('UNIT_SYNTAX')\nfor (let i = 0; i < 3; i++ {}"), /Script syntax error: (?!.*__check)/)
  })

  it('does not run a script again on bars that it took too long for', () => {
    const error = mock.method(console, 'error', () => {})
    try {
      // Fine on the 300 sample bars of the compiler, endless on more
      const template = ScriptEngine.getInstance().compile("study('UNIT_SLOW')\nwhile (close.length > 300) {}\nplot(close)")
      const long = bars(301)
      const calc = (list: CandleData[]): unknown[] => template.calc(list, template as never) as unknown[]
      assert.deepEqual(calc(long)[0], {})
      const start = performance.now()
      assert.equal(calc(long).length, 301)
      assert.ok(performance.now() - start < 200)
      assert.equal(error.mock.callCount(), 1)
      assert.deepEqual(calc(bars(2)), [{ plot1: 1 }, { plot1: 1 }])
    } finally {
      error.mock.restore()
    }
  })
})
