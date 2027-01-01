/** Bars that are made from other bars: Heikin-Ashi, Renko, line break, Kagi, and point and figure. */
import { Bars } from './runtime'
import { PineError, isNa } from './values'

/** A ticker such as `renko(ATR,14,false,Close)#BINANCE:BTCUSDT`, taken apart. */
export interface Ticker { id: string, kind: string, params: string[] }

export function parseTicker (text: string): Ticker {
  const m = /^(\w+)(?:\(([^)]*)\))?#(.*)$/.exec(text)
  if (m === null) return { id: text, kind: '', params: [] }
  // Only one of them at a time: the innermost is the symbol.
  const inner = parseTicker(m[3])
  return { id: inner.id, kind: m[1], params: m[2] === undefined || m[2] === '' ? [] : m[2].split(',') }
}

/** The bars of `raw` as another kind of chart shows them. */
export function synthesize ({ kind, params }: Ticker, raw: Bars): Bars {
  switch (kind) {
    case '': return raw
    case 'heikinashi': return heikinAshi(raw)
    case 'renko': return renko(raw, boxOf(raw, params[0], Number(params[1])), params[2] === 'true', params[3])
    case 'linebreak': return lineBreak(raw, Math.max(1, Number(params[0]) || 3))
    case 'kagi': return kagi(raw, boxOf(raw, params[0], Number(params[1])))
    case 'pointfigure': return pointFigure(raw, boxOf(raw, params[1], Number(params[2])), Math.max(1, Number(params[3]) || 3), params[0] !== 'close' && params[0] !== 'Close')
  }
  throw new PineError(`There is no chart type '${kind}'`)
}

/** Size of a box: given as a price, as the average true range, or as a percentage of the last price. */
function boxOf (raw: Bars, style: string, param: number): number {
  // The bar that is still forming would change the size, and with it all bars, on every tick.
  const n = Math.max(1, raw.n - 1)
  if (raw.n === 0) return 1
  const last = raw.close[n - 1]
  let size = param
  if (style === 'PercentageLTP') size = last * param / 100
  if (style === 'ATR') {
    const length = Math.max(1, Math.trunc(param))
    size = NaN
    let sum = 0
    for (let i = 0; i < n; i++) {
      const before = i === 0 ? raw.close[0] : raw.close[i - 1]
      const range = Math.max(raw.high[i], before) - Math.min(raw.low[i], before)
      if (i < length) {
        sum += range
        size = sum / (i + 1)
      } else {
        size += (range - size) / length
      }
    }
  }
  if (!(size > 0)) throw new PineError(`A box of ${isNa(size) ? 'na' : size} is not possible; it must be larger than 0`)
  return size
}

function heikinAshi (raw: Bars): Bars {
  const out = new Bars()
  for (let i = 0; i < raw.n; i++) {
    const close = (raw.open[i] + raw.high[i] + raw.low[i] + raw.close[i]) / 4
    const open = i === 0 ? (raw.open[0] + raw.close[0]) / 2 : (out.open[i - 1] + out.close[i - 1]) / 2
    out.set(i, raw.time[i], open, Math.max(raw.high[i], open, close), Math.min(raw.low[i], open, close), close, raw.volume[i])
  }
  return out
}

/** Add a bar from `open` to `close`, and give it the volume collected so far. */
function push (out: Bars, time: number, open: number, close: number, volume: number, high = Math.max(open, close), low = Math.min(open, close)): void {
  out.set(out.n, time, open, high, low, close, volume)
}

function renko (raw: Bars, box: number, wicks: boolean, source = 'Close'): Bars {
  const out = new Bars()
  if (raw.n === 0) return out
  // Bricks sit on multiples of the box, so they do not depend on where the history starts.
  let top = Math.round(raw.close[0] / box) * box
  let bottom = top
  let volume = 0
  let high = -Infinity
  let low = Infinity
  for (let i = 0; i < raw.n; i++) {
    volume += raw.volume[i]
    high = Math.max(high, raw.high[i])
    low = Math.min(low, raw.low[i])
    const ohlc = source === 'OHLC' || source === 'HL'
    const prices = ohlc ? (raw.close[i] >= raw.open[i] ? [raw.low[i], raw.high[i], raw.close[i]] : [raw.high[i], raw.low[i], raw.close[i]]) : [raw.close[i]]
    for (const price of prices) {
      for (let guard = 0; guard < 100_000; guard++) {
        // Turning takes a move over the last brick as well.
        const up = price >= top + box
        if (!up && price > bottom - box) break
        const open = up ? top : bottom
        const close = up ? open + box : open - box
        push(out, raw.time[i], open, close, volume, wicks && !up ? Math.max(open, Math.min(high, open + box)) : Math.max(open, close), wicks && up ? Math.min(open, Math.max(low, open - box)) : Math.min(open, close))
        top = Math.max(open, close)
        bottom = Math.min(open, close)
        volume = 0
        high = -Infinity
        low = Infinity
      }
    }
  }
  return out
}

function lineBreak (raw: Bars, lines: number): Bars {
  const out = new Bars()
  let volume = 0
  for (let i = 0; i < raw.n; i++) {
    const close = raw.close[i]
    volume += raw.volume[i]
    const n = out.n
    if (n === 0) {
      if (close === raw.open[0] && i === 0) continue
      push(out, raw.time[i], raw.open[0], close, volume)
      volume = 0
      continue
    }
    const from = Math.max(0, n - lines)
    const highest = Math.max(...out.high.slice(from))
    const lowest = Math.min(...out.low.slice(from))
    if (close <= highest && close >= lowest) continue
    // A new line goes on from the last one, or from its other end when it turns.
    const rising = out.close[n - 1] > out.open[n - 1]
    push(out, raw.time[i], (close > highest) === rising ? out.close[n - 1] : out.open[n - 1], close, volume)
    volume = 0
  }
  return out
}

function kagi (raw: Bars, reversal: number): Bars {
  const out = new Bars()
  if (raw.n === 0) return out
  let start = raw.close[0]
  let end = start
  let time = raw.time[0]
  let volume = 0
  for (let i = 0; i < raw.n; i++) {
    const close = raw.close[i]
    const up = end >= start
    if (end === start ? Math.abs(close - start) < reversal : up ? close > end - reversal : close < end + reversal) {
      if (end !== start && (up ? close > end : close < end)) end = close
    } else {
      if (end !== start) {
        push(out, time, start, end, volume)
        start = end
        volume = 0
      }
      end = close
      time = raw.time[i]
    }
    volume += raw.volume[i]
  }
  // The line that is still growing.
  if (end !== start) push(out, time, start, end, volume)
  return out
}

function pointFigure (raw: Bars, box: number, reversal: number, wide: boolean): Bars {
  const out = new Bars()
  if (raw.n === 0) return out
  const down = (v: number): number => Math.floor(v / box + 1e-9) * box
  const up = (v: number): number => Math.ceil(v / box - 1e-9) * box
  let top = up(raw.close[0])
  let bottom = down(raw.close[0])
  let direction = 0
  let time = raw.time[0]
  let volume = 0
  const close = (): void => { push(out, time, direction > 0 ? bottom : top, direction > 0 ? top : bottom, volume); volume = 0 }
  for (let i = 0; i < raw.n; i++) {
    const high = wide ? raw.high[i] : raw.close[i]
    const low = wide ? raw.low[i] : raw.close[i]
    if (direction >= 0 && down(high) > top) {
      top = down(high)
      direction = 1
    } else if (direction <= 0 && up(low) < bottom) {
      bottom = up(low)
      direction = -1
    } else if (direction > 0 && up(low) <= top - reversal * box) {
      close()
      direction = -1
      top -= box
      bottom = up(low)
      time = raw.time[i]
    } else if (direction < 0 && down(high) >= bottom + reversal * box) {
      close()
      direction = 1
      bottom += box
      top = down(high)
      time = raw.time[i]
    }
    volume += raw.volume[i]
  }
  if (direction !== 0) close()
  return out
}
