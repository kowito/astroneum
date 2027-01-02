/**
 * How a strategy rounds prices, quantities and amounts of money.
 *
 * TradingView keeps prices as a number of ticks, quantities as a number of lots,
 * and rounds amounts of money to ten digits. Sums made in any other way drift away
 * from its results, by a contract here and a margin call there.
 */
import { NA, isNa } from './values'

// ---------------------------------------------------------------------------
// Decimals
// ---------------------------------------------------------------------------

/** `digits * 10 ** power`, without rounding. */
interface Decimal { digits: bigint, power: number }

const ZERO = BigInt(0)
const TEN = BigInt(10)
const tens = (n: number): bigint => TEN ** BigInt(n)

/** The number as it is written, which is the shortest text that stands for it. */
function decimal (x: number): Decimal {
  const [written, power = '0'] = String(x).split('e')
  const [whole, part = ''] = written.split('.')
  return { digits: BigInt(whole + part), power: Number(power) - part.length }
}

const plain = (d: Decimal): number => Number(`${d.digits}e${d.power}`)
const times = (a: Decimal, b: Decimal): Decimal => ({ digits: a.digits * b.digits, power: a.power + b.power })

function plus (a: Decimal, b: Decimal, sign = 1): Decimal {
  const power = Math.min(a.power, b.power)
  const digits = (d: Decimal): bigint => d.digits * tens(d.power - power)
  return { digits: digits(a) + BigInt(sign) * digits(b), power }
}

/** Power of ten of the first digit. */
const magnitude = (d: Decimal): number => String(d.digits < ZERO ? -d.digits : d.digits).length - 1 + d.power

/** Round an amount that is not negative to a power of ten. */
function roundTo (d: Decimal, power: number, halfUp = true): Decimal {
  if (d.power >= power) return d
  const unit = tens(power - d.power)
  return { digits: (d.digits + (halfUp ? unit / BigInt(2) : ZERO)) / unit, power }
}

const DIGITS = 10
const toDigits = (d: Decimal): Decimal => roundTo(d, magnitude(d) - DIGITS + 1)
const finite = (...all: number[]): boolean => all.every(Number.isFinite)

/** An amount of money, rounded to ten digits. */
export function cash (amount: number): number {
  if (amount === 0 || !finite(amount)) return amount
  return amount < 0 ? -cash(-amount) : plain(toDigits(decimal(amount)))
}

/** `a - b` as one would do it on paper. */
export const less = (a: number, b: number): number => finite(a, b) ? plain(plus(decimal(a), decimal(b), -1)) : a - b

/** `amount * part / whole`, rounded to ten digits only at the end. */
export function shareOf (amount: number, part: number, whole: number): number {
  if (amount === 0 || part === whole || !finite(amount, part, whole)) return cash(amount)
  const { digits, power } = times(decimal(amount), decimal(part))
  const by = decimal(whole)
  // More digits than needed; what is cut off behind them cannot change how the tenth is rounded.
  const extra = 2 * DIGITS + String(by.digits).length
  return plain(toDigits({ digits: digits * tens(extra) / by.digits, power: power - by.power - extra }))
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

/** A price this near to a tick, in ticks, is on it. */
const ON_TICK = 1e-4

export class Ticks {
  readonly size: number

  constructor (private readonly minmove: number, private readonly pricescale: number) {
    this.size = minmove / pricescale
  }

  private count (price: number): number { return price * this.pricescale / this.minmove }
  private at (ticks: number): number { return ticks * this.minmove / this.pricescale }

  up (price: number): number { return this.at(Math.ceil(this.count(price) - ON_TICK)) }
  down (price: number): number { return this.at(Math.floor(this.count(price) + ON_TICK)) }
  /** Up for 1, down for -1. */
  toward (price: number, side: 1 | -1): number { return side > 0 ? this.up(price) : this.down(price) }
  nearest (price: number): number { return this.at(Math.floor(this.count(price) + 0.5 + 1e-10)) }

  /** Where a price of a bar is on the grid. */
  seen (price: number): number { return this.at(Math.floor(price / this.size + 0.5)) }

  /** The price some ticks further, without the error of adding them. */
  beyond (price: number, ticks: number): number {
    return ticks === 0 || !finite(price) ? price : plain(plus(decimal(price), times(decimal(ticks), decimal(this.size))))
  }

  /** The price an order is booked at. It can be one digit at the very end off the price of the level. */
  booked (price: number): number { return Math.floor(price / this.size + 0.5) * this.size }

  /** What a percentage of the price is taken of. */
  private exact (price: number): Decimal {
    const ticks = Math.floor(price / this.size + 0.5)
    return ticks * this.size === price ? times(decimal(ticks), decimal(this.size)) : decimal(price)
  }

  percentOf (price: number, percent: number): number {
    if (!finite(price, percent)) return price * percent / 100
    return plain(times(times(this.exact(price), decimal(percent)), { digits: BigInt(1), power: -2 }))
  }
}

// ---------------------------------------------------------------------------
// Quantities
// ---------------------------------------------------------------------------

/** The finest step in which quantities are kept. */
const UNIT = 1e-8
const MOST_UNITS = 2 ** 63

export class Lots {
  /** Lots in one contract. */
  readonly per: number
  readonly size: number

  constructor (minQty: number) {
    const per = 1 / minQty
    this.per = Math.abs(per - Math.round(per)) < per * 1e-9 ? Math.round(per) : per
    this.size = 1 / this.per
  }

  private kept (qty: number): number {
    const units = qty / UNIT
    return this.per > 1e8 || !(Math.abs(units) < MOST_UNITS) ? qty : Math.round(units) * UNIT
  }

  of (lots: number): number { return this.kept(lots * this.size) }
  count (qty: number): number { return Math.round(qty * this.per) }

  add (a: number, b: number): number {
    if (this.per > 1e8) return a + b
    const [x, y] = [a * this.per, b * this.per]
    return Math.abs(x) < 2 ** 53 && Math.abs(y) < 2 ** 53 ? this.of(Math.round(x) + Math.round(y)) : this.kept(a + b)
  }

  /** Round a quantity that money was divided for. */
  bought (qty: number): number { return this.of(Math.trunc(qty * this.per)) }

  /** Round a quantity that a script gave, going by how it is written. */
  given (qty: number): number {
    if (!finite(qty)) return NA
    const rough = Math.abs(qty) * this.per
    let lots = Math.round(rough)
    if (Math.abs(rough - lots) > 1e-6 * Math.max(1, rough)) {
      lots = Math.floor(rough)
    } else if (this.size >= 1e-15) {
      // So near to a whole number of lots that only the exact sum tells on which side it is.
      const rest = plus(decimal(Math.abs(qty)), times(decimal(lots), decimal(this.size)), -1)
      if (rest.digits < ZERO) lots--
    }
    return this.of(Math.sign(qty) * lots)
  }

  /** Round a quantity that should be a whole number of lots, apart from what sums leave behind. */
  whole (qty: number): number {
    if (isNa(qty)) return NA
    const lots = Math.abs(qty) * this.per
    const near = Math.round(lots)
    return this.of(Math.sign(qty) * (Math.abs(lots - near) <= 8 * 2 ** -52 * lots + 1e-9 ? near : Math.trunc(lots)))
  }

  /** Round a percentage of `whole`, which is at least one lot. */
  percentage (qty: number, whole: number): number {
    const rounded = this.whole(qty)
    return rounded === 0 && qty !== 0 && this.whole(whole) !== 0 ? this.of(1) : rounded
  }

  /** The quantity as a whole number of something, for dividing money by it. */
  units (qty: number): number { return this.per > 1e8 ? qty : Math.round(qty / UNIT) }
}

// ---------------------------------------------------------------------------
// Margin
// ---------------------------------------------------------------------------

/** From a billion ticks on, TradingView compares amounts of money in round numbers. */
const isLarge = (money: number, tick: number): boolean => money / tick >= 1e9

/** What the account lacks to cover `margin`, or null when it does cover it. After rounding, it may lack 0. */
export function shortfall (equity: number, margin: number, tick: number): number | null {
  if (!isLarge(equity, tick)) return equity < margin ? margin - equity : null
  const needed = cash(margin)
  if (equity >= needed) return null
  const ticks = Math.floor(Math.round(equity / tick * 1e4) / 1e4 + 0.5)
  return Math.max(0, needed - plain(times(decimal(ticks), decimal(tick))))
}

/** Is the account too small for `margin` at the moment an order fills? */
export function isShort (equity: number, margin: number, tick: number): boolean {
  if (!isLarge(equity, tick)) return margin - equity > Math.abs(equity) * 1e-11
  if (!(equity < margin) || !finite(margin)) return margin > equity
  const needed = decimal(margin)
  const unit = magnitude(needed) - DIGITS + 1
  const [has, needs] = [roundTo(decimal(equity), unit), roundTo(needed, unit, false)]
  return plus(has, needs, -1).digits < ZERO
}

/**
 * Can an entry of `qty` be placed? `price` is the last one, and `expected` the one it would be filled for.
 * For large amounts the value of the position is taken a little higher when that price is not exactly on a tick,
 * and a little lower when it is.
 */
export function canPlace (equity: number, qty: number, held: number, price: number, expected: number, unit: number, ratio: number, ticks: Ticks): boolean {
  const all = qty + held
  const margin = all * price * unit * ratio
  if (!isLarge(equity, ticks.size)) return qty * expected * unit * ratio + held * price * unit * ratio <= equity
  const tick = ticks.booked(expected)
  const value = all * (tick * unit)
  const cost = all * (ticks.booked(price) * (unit * ratio))
  if (!(cost > 0) || !(value > 0) || !finite(cost, value)) return equity >= margin
  const worth = decimal(value)
  const grid = magnitude(worth) - DIGITS + 1
  const shift = times(times(decimal(all), decimal(unit)), { digits: BigInt(5), power: magnitude(decimal(tick)) - DIGITS })
  const moved = roundTo(plus(worth, shift, tick === expected ? -1 : 1), grid, false)
  const least = times(plus(moved, { digits: BigInt(5), power: grid - 1 }), decimal(ratio))
  return equity >= Math.max(cash(cost), plain(least))
}
