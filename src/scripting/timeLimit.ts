/**
 * Time limit for scripts that run on the main thread.
 *
 * JavaScript can't be interrupted from outside, so the script has to look at the
 * clock itself: `addTimeChecks` puts a call to `__checkTime` into every loop and
 * function of its source. A single built-in call that never ends, such as a
 * regular expression that backtracks for ever, is still out of reach.
 */

interface Token {
  kind: 'word' | 'punctuation' | 'literal'
  text: string
  start: number
  end: number
}

const WORD = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy
const NUMBER = /\.?\d[\w.]*/y
const STRING = /'(?:[^'\\\n]|\\[\s\S])*'|"(?:[^"\\\n]|\\[\s\S])*"/y
const REGEXP = /\/(?![*/])(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y
const BLANK = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y
/** Text of a template up to its end or to the next `${`. */
const TEMPLATE_TEXT = /(?:[^`\\$]|\\[\s\S]|\$(?!\{))*(?:`|\$\{)/y
const PUNCTUATION = /=>|\+\+|--|\?\.(?!\d)|[\s\S]/y

/** Words after which a slash starts a regular expression instead of dividing. */
const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof', 'yield'])

const DECLARATION = new Set(['const', 'let', 'var'])

function tokenize (source: string): Token[] {
  const tokens: Token[] = []
  /** Open braces; true for the `${` of a template. */
  const braces: boolean[] = []
  let at = 0

  const read = (pattern: RegExp): string | null => {
    pattern.lastIndex = at
    return pattern.exec(source)?.[0] ?? null
  }
  const add = (kind: Token['kind'], text: string): void => {
    tokens.push({ kind, text, start: at, end: at + text.length })
    at += text.length
  }
  const addTemplateText = (): void => {
    const text = read(TEMPLATE_TEXT) ?? source.slice(at)
    if (text.endsWith('${')) braces.push(true)
    add('literal', text)
  }
  const slashDivides = (): boolean => {
    const previous = tokens[tokens.length - 1]
    if (previous === undefined) return false
    if (previous.kind === 'word') return !BEFORE_EXPRESSION.has(previous.text)
    return previous.kind === 'literal' ? !previous.text.endsWith('${') : [')', ']', '}', '++', '--'].includes(previous.text)
  }

  while (at < source.length) {
    const blank = read(BLANK)
    if (blank !== null) {
      at += blank.length
      continue
    }
    const word = read(WORD)
    if (word !== null) {
      add('word', word)
      continue
    }
    const literal = read(NUMBER) ?? read(STRING) ?? (slashDivides() ? null : read(REGEXP))
    if (literal !== null) {
      add('literal', literal)
      continue
    }
    if (source[at] === '`') {
      at++
      addTemplateText()
      continue
    }
    const text = read(PUNCTUATION)!
    if (text === '}' && braces.pop() === true) {
      at++
      addTemplateText()
      continue
    }
    if (text === '{') braces.push(false)
    add('punctuation', text)
  }
  return tokens
}

/** For every opening bracket, the index of the token that closes it. */
function matchBrackets (tokens: Token[]): Map<number, number> {
  const closers = new Map<number, number>()
  const open: number[] = []
  tokens.forEach(({ kind, text }, i) => {
    if (kind !== 'punctuation') return
    if (text === '(' || text === '[' || text === '{') open.push(i)
    else if (text === ')' || text === ']' || text === '}') {
      const opener = open.pop()
      if (opener !== undefined) closers.set(opener, i)
    }
  })
  return closers
}

/**
 * Adds time checks to every loop and function of a script. The line numbers stay
 * the same. The script has to find the two functions of `createTimeLimit` under the
 * names `__checkTime` and `__checkEach`, which it won't use for its own variables.
 */
export function addTimeChecks (source: string): string {
  const tokens = tokenize(source)
  const closers = matchBrackets(tokens)
  const insertions: Array<{ at: number, text: string }> = []
  const insert = (at: number, text: string): void => { insertions.push({ at, text }) }
  const is = (i: number, text: string): boolean => tokens[i]?.text === text && tokens[i].kind !== 'literal'

  tokens.forEach((token, i) => {
    if (token.kind === 'literal') return

    if (token.text === '=>') {
      // An arrow function without braces is one expression, which can follow a
      // condition as it is. __checkTime() returns undefined, so it is always used.
      insert(token.end, is(i + 1, '{') ? '' : ' __checkTime() ? 0 : ')
      if (is(i + 1, '{')) insert(tokens[i + 1].end, ' __checkTime();')
      return
    }
    // `a.for` and `{ while: 1 }` are names
    if (token.kind !== 'word' || is(i - 1, '.') || is(i - 1, '?.')) return

    if (token.text === 'function') {
      let params = i + 1
      while (params < tokens.length && params <= i + 3 && !is(params, '(')) params++
      const body = (closers.get(params) ?? NaN) + 1
      if (is(params, '(') && is(body, '{')) insert(tokens[body].end, ' __checkTime();')
      return
    }

    const close = closers.get(i + 1)
    if (!is(i + 1, '(') || close === undefined) return

    if (token.text === 'while') {
      insert(tokens[i + 1].end, '__checkTime(), ')
    } else if (token.text === 'for') {
      const semicolons: number[] = []
      let of = -1
      for (let j = i + 2; j < close; j = (closers.get(j) ?? j) + 1) {
        if (is(j, ';')) semicolons.push(j)
        // The variable before it may be called `of` as well
        const isVariable = j === i + 2 || DECLARATION.has(tokens[j - 1].text)
        if (of < 0 && !isVariable && is(j, 'of')) of = j
      }
      if (semicolons.length === 2) {
        const [, last] = semicolons
        insert(tokens[last].end, last + 1 === close ? ' __checkTime()' : ' __checkTime(),')
      } else if (of >= 0) {
        // The object that is looped over may never end either
        insert(tokens[of].end, ' __checkEach(')
        insert(tokens[close].start, ')')
      }
    }
  })

  let result = ''
  let from = 0
  // Two insertions at one place keep their order
  insertions.sort((a, b) => a.at - b.at).forEach(({ at, text }) => {
    result += source.slice(from, at) + text
    from = at
  })
  return result + source.slice(from)
}

export class TimeLimitError extends Error {
  override name = 'TimeLimitError'
}

export interface TimeLimit {
  checkTime: () => void
  checkEach: <T>(items: Iterable<T>) => Iterable<T>
}

/** The clock of one run, which starts now. */
export function createTimeLimit (limitMs: number): TimeLimit {
  const deadline = performance.now() + limitMs
  let calls = 0
  let expired = false

  const checkTime = (): void => {
    // Reading the clock costs more than the work of most loops. Once the time is
    // up every call throws, or a script that catches errors would go on.
    if (!expired && (++calls & 1023) !== 0) return
    if (!expired && performance.now() < deadline) return
    expired = true
    throw new TimeLimitError(`it took more than ${limitMs / 1000} s. Is there a loop that never ends?`)
  }

  function * checkEach<T> (items: Iterable<T>): Iterable<T> {
    for (const item of items) {
      checkTime()
      yield item
    }
  }

  return { checkTime, checkEach }
}
