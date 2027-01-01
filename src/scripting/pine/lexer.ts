import { PineError } from './values'

export type TokenType = 'num' | 'str' | 'color' | 'id' | 'op' | 'nl' | 'in' | 'de' | 'eof'

export interface Token {
  t: TokenType
  v: string
  line: number
  /** First token of a line that was joined to the one before it. */
  wrapped: boolean
}

const OPS = ['=>', ':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '?', ':', '=', '(', ')', '[', ']', ',', '.']

/** A line can't end after one of these, so the next line belongs to it. */
const OPEN_ENDED = new Set([':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '?', ':', '=', ',', '.', 'and', 'or', 'not'])
/** A statement can't start with one of these, so the line belongs to the one before. */
const LEADING = /^(\?|:(?!=)|\*|%|==|!=|<|>|\/(?!\/)|(and|or)\b)/

/**
 * Split a script into tokens. Blocks become `in` / `de` tokens. Pine joins a line
 * to the previous one when it is indented by a number of spaces that is not a
 * multiple of four, or when a bracket is still open.
 */
export function tokenize (source: string): Token[] {
  const tokens: Token[] = []
  const indents = [0]
  let depth = 0
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)

  for (let n = 0; n < lines.length; n++) {
    const text = lines[n]
    const line = n + 1
    let i = 0
    let indent = 0
    while (i < text.length && /\s/.test(text[i])) {
      indent += text[i] === '\t' ? 4 : 1
      i++
    }
    if (i >= text.length || text.startsWith('//', i)) continue

    let wrapped = false
    if (tokens.length > 0) {
      wrapped = depth > 0 || indent % 4 !== 0 || OPEN_ENDED.has(tokens[tokens.length - 1].v) && tokens[tokens.length - 1].t !== 'str' || LEADING.test(text.slice(i))
      if (!wrapped) tokens.push({ t: 'nl', v: '', line: line - 1, wrapped: false })
    }
    if (!wrapped) {
      if (indent > indents[indents.length - 1]) {
        indents.push(indent)
        tokens.push({ t: 'in', v: '', line, wrapped: false })
      }
      while (indent < indents[indents.length - 1]) {
        indents.pop()
        tokens.push({ t: 'de', v: '', line, wrapped: false })
      }
      if (indent !== indents[indents.length - 1]) throw new PineError('Indentation does not match any open block', line)
    }

    const push = (t: TokenType, v: string): void => {
      tokens.push({ t, v, line, wrapped })
      wrapped = false
    }

    while (i < text.length) {
      const c = text[i]
      if (/\s/.test(c)) { i++; continue }
      if (text.startsWith('//', i)) break
      const rest = text.slice(i)

      const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(rest)
      if (num !== null) {
        push('num', num[0])
        i += num[0].length
        continue
      }
      const id = /^[A-Za-z_]\w*/.exec(rest)
      if (id !== null) {
        push('id', id[0])
        i += id[0].length
        continue
      }
      if (c === '#') {
        const color = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})\b/.exec(rest)
        if (color === null) throw new PineError('A color needs 6 or 8 hex digits, like #2962FF', line)
        push('color', (color[0].length === 7 ? color[0] + 'FF' : color[0]).toUpperCase())
        i += color[0].length
        continue
      }
      if (c === '"' || c === "'") {
        let out = ''
        let j = i + 1
        while (j < text.length && text[j] !== c) {
          if (text[j] === '\\' && j + 1 < text.length) {
            j++
            out += text[j] === 'n' ? '\n' : text[j] === 't' ? '\t' : text[j]
          } else {
            out += text[j]
          }
          j++
        }
        if (j >= text.length) throw new PineError('This string is never closed', line)
        push('str', out)
        i = j + 1
        continue
      }
      const op = OPS.find(o => rest.startsWith(o))
      if (op === undefined) throw new PineError(`Unexpected character '${c}'`, line)
      if (op === '(' || op === '[') depth++
      if (op === ')' || op === ']') depth = Math.max(0, depth - 1)
      push('op', op)
      i += op.length
    }
  }

  const last = lines.length
  if (tokens.length > 0) tokens.push({ t: 'nl', v: '', line: last, wrapped: false })
  while (indents.length > 1) {
    indents.pop()
    tokens.push({ t: 'de', v: '', line: last, wrapped: false })
  }
  tokens.push({ t: 'eof', v: '', line: last, wrapped: false })
  return tokens
}
