/** The money of a strategy: its open and closed trades, what they cost, and how well they do. */
import { cash, less, shareOf, type Lots, type Ticks } from './money'
import type { Runtime } from './runtime'
import { NA, isNa } from './values'

export interface StrategySettings {
  /** Fill orders at the real prices on a chart that shows Heikin-Ashi bars. */
  standardFills: boolean
  /** Trades in one direction that `strategy.entry` may open; 0 works like 1. */
  pyramiding: number
  /** Run the script again after orders were filled. */
  calcOnOrderFills: boolean
  calcOnEveryTick: boolean
  calcOnEveryHistoryTick: boolean
  /** Ticks the price has to go beyond the level of a limit order to fill it. */
  limitTicks: number
  qtyType: 'fixed' | 'cash' | 'percent_of_equity'
  qtyValue: number
  capital: number
  /** Currency of the account, or '' for the one of the symbol. */
  currency: string
  /** Ticks that market and stop orders lose. */
  slippage: number
  commissionType: 'percent' | 'cash_per_contract' | 'cash_per_order'
  commissionValue: number
  processOrdersOnClose: boolean
  closeRule: 'FIFO' | 'ANY'
  /** Percentage of a position the account has to cover; 0 for no limit. */
  marginLong: number
  marginShort: number
  riskFreeRate: number
  barMagnifier: boolean
  /** All calls of `strategy.close` for one entry share one order, instead of having one each. */
  closeById: boolean
}

/** One entry, or the part of it that was closed by one order. */
export interface StrategyTrade {
  entryId: string
  entryComment: string
  entryBar: number
  entryTime: number
  entryPrice: number
  side: 1 | -1
  qty: number
  commission: number
  profit: number
  /** Profit as a percentage of `cost`. */
  profitPercent: number
  /** What was paid for it, with the commission of the entry. */
  cost: number
  maxRunup: number
  maxDrawdown: number
  exitId: string
  exitComment: string
  exitBar: number
  exitTime: number
  exitPrice: number
}

export interface Trade extends StrategyTrade {
  /** The entry it came from. */
  lot: number
}

/** The commission of one order, split over the trades that it closes and opens. */
export class Fee {
  private readonly parts: number[] = []
  private booked = 0
  private sum = 0

  /** `of` is the commission for a quantity; `whole` the one of the order, if it is not just the sum of its parts. */
  constructor (private readonly lots: Lots, private readonly of: (qty: number) => number, private readonly whole = 0) {}

  add (qty: number): number {
    const { lots, parts } = this
    parts.push(qty)
    this.sum = lots.add(this.sum, qty)
    const all = this.whole || this.sum
    const fee = this.of(all)
    if (fee === 0) return 0
    const total = parts.length === 1 && qty === all
      ? fee
      : parts.reduce((sum, part) => less(sum, -cash(fee * (lots.units(part) / lots.units(all)))), 0)
    const amount = less(total, this.booked)
    this.booked = total
    return amount
  }
}

export class Account {
  trades: Trade[] = []
  readonly closed: StrategyTrade[] = []

  /** Everything that is a plain value, so it can be saved and restored as one. */
  protected readonly n = {
    /** Last price, on the grid of ticks, and as it came. */
    price: NA,
    raw: NA,
    size: 0,
    average: NA,
    grossProfit: 0,
    grossLoss: 0,
    /** Commission paid for trades that are open. */
    openFees: 0,
    wins: 0,
    losses: 0,
    evens: 0,
    percents: 0,
    winPercents: 0,
    lossPercents: 0,
    /** Highest and lowest equity that run-ups and drawdowns are measured from. */
    peak: NA,
    trough: Infinity,
    maxDrawdown: 0,
    maxDrawdownPercent: 0,
    maxRunup: 0,
    maxRunupPercent: 0,
    maxHeldLong: 0,
    maxHeldShort: 0
  }

  constructor (
    protected readonly rt: Runtime,
    readonly settings: StrategySettings,
    readonly ticks: Ticks,
    readonly lots: Lots,
    private readonly pointValue: number,
    /** Value of one unit of the symbol's currency in the account's. */
    readonly rate: () => number
  ) {
    this.n.peak = settings.capital
  }

  // --- position ------------------------------------------------------------

  /** Size of the position, negative when short. */
  get size (): number { return this.n.size }
  get averagePrice (): number { return this.n.average }
  get entryName (): string { return this.trades.length === 0 ? '' : this.trades[0].entryId }

  /** Money that one contract makes when the price rises by 1. */
  protected get unit (): number {
    const rate = this.rate()
    return rate > 0 ? this.pointValue * rate : this.pointValue
  }

  /** Profit of an open trade, after commissions including the one for closing it. */
  profitOf (t: StrategyTrade): number {
    const { price } = this.n
    return t.side * t.qty * (price - t.entryPrice) * this.unit - t.commission - this.feeOf(t.qty, price)
  }

  get openProfit (): number { return this.openAt(this.ticks.booked(this.n.price)) }
  get netProfit (): number { return this.n.grossProfit - this.grossLoss }
  /** Losses, and what was paid for trades that are still open. */
  get grossLoss (): number { return this.n.grossLoss + this.n.openFees }
  get equityNow (): number { return this.settings.capital + this.netProfit + this.openProfit }
  get stats (): Readonly<Account['n']> { return this.n }

  private openAt (price: number): number { return this.n.size === 0 ? 0 : this.n.size * (price - this.n.average) * this.unit }
  protected equityAt (price: number): number { return this.settings.capital + this.netProfit + this.openAt(price) }

  protected ratio (side: 1 | -1): number { return Math.max(0, side > 0 ? this.settings.marginLong : this.settings.marginShort) / 100 }

  /** Money in open trades. */
  get held (): number {
    if (this.settings.marginLong === 0 && this.settings.marginShort === 0) return NA
    return this.trades.reduce((sum, t) => sum + t.qty * t.entryPrice * this.unit, 0)
  }

  /** Price at which a margin call would come. */
  get liquidationPrice (): number {
    const { size, average } = this.n
    if (size === 0) return NA
    const side = size > 0 ? 1 : -1
    const ratio = this.ratio(side)
    const qty = Math.abs(size) * this.unit
    const capital = this.settings.capital + this.netProfit
    const covered = qty * (1 - side * ratio)
    return ratio === 0 || covered === 0 ? NA : this.ticks.toward((qty * average - side * capital) / covered, -side as 1 | -1)
  }

  // --- money ---------------------------------------------------------------

  /** Commission for a quantity, before rounding. */
  private feeOf (qty: number, price: number): number {
    const { commissionType, commissionValue } = this.settings
    switch (commissionType) {
      case 'percent': return qty * price * this.unit * commissionValue * 0.01
      case 'cash_per_contract': return qty * commissionValue
      case 'cash_per_order': return commissionValue
    }
  }

  /** The commission of an order that is filled at a price. */
  protected feeFor (price: number, whole?: number): Fee {
    const { commissionType, commissionValue } = this.settings
    if (commissionType !== 'percent') return new Fee(this.lots, qty => cash(commissionType === 'cash_per_order' ? commissionValue : commissionValue * qty), whole)
    const rate = this.rate()
    const each = rate > 0 && rate !== 1
      ? cash(price * rate * (commissionValue / 100) * this.pointValue)
      : this.ticks.percentOf(price, commissionValue) * this.pointValue
    return new Fee(this.lots, qty => cash(each * qty), whole)
  }

  /** How much the default order size buys at a price, before rounding. */
  protected sizeFor (at: number): number {
    const { qtyType, qtyValue, commissionType, commissionValue } = this.settings
    if (qtyType === 'fixed') return qtyValue
    const price = this.ticks.booked(at) * this.unit
    if (qtyType === 'cash') return cash(qtyValue) / price
    const money = cash(this.equityNow * qtyValue * 0.01)
    // All of the equity has to pay for the commission as well.
    switch (commissionType) {
      case 'percent': return money / (commissionValue === 0 ? price : cash(price * (1 + commissionValue * 0.01)))
      case 'cash_per_contract': return money / (price + commissionValue)
      case 'cash_per_order': return Math.max(0, money - commissionValue) / price
    }
  }

  defaultQty (price: number): number {
    const qty = this.sizeFor(price)
    return Number.isFinite(qty) ? this.lots.bought(qty) : 0
  }

  // --- trades --------------------------------------------------------------

  /** Close parts of trades. */
  protected book (cuts: Array<[Trade, number]>, price: number, fee: Fee, exitId: string, exitComment: string): void {
    const { rt, n, lots, unit } = this
    const flat = this.settings.commissionType === 'cash_per_order'
    const all = cuts.reduce((sum, [, qty]) => lots.add(sum, qty), 0)
    const once = flat ? fee.add(all) : 0
    for (const [t, qty] of cuts) {
      const paid = shareOf(t.commission, lots.units(qty), lots.units(t.qty))
      const exitFee = flat ? once * qty / all : fee.add(qty)
      const gross = t.side * qty * (price - t.entryPrice) * unit
      const profit = flat ? gross - (paid + exitFee) : gross - paid - exitFee
      const cost = qty * t.entryPrice * unit + paid
      const percent = cost === 0 ? 0 : profit / cost * 100
      const part = qty / t.qty
      const { lot: _, ...entry } = t
      this.closed.push({
        ...entry, qty, commission: paid + exitFee, profit, profitPercent: percent, cost, maxRunup: t.maxRunup * part, maxDrawdown: t.maxDrawdown * part,
        exitId, exitComment, exitBar: rt.bar, exitTime: rt.bars.time[rt.bar], exitPrice: price
      })
      n.openFees -= paid
      n.percents += percent
      if (profit > 0) {
        n.wins++
        n.grossProfit += profit
        n.winPercents += percent
      } else if (profit < 0) {
        n.losses++
        n.grossLoss -= profit
        n.lossPercents += percent
      } else {
        n.evens++
      }
      n.size = lots.whole(lots.add(n.size, -t.side * qty))
      t.qty = lots.add(t.qty, -qty)
      t.commission = less(t.commission, paid)
      t.maxRunup *= 1 - part
      t.maxDrawdown *= 1 - part
    }
    this.trades = n.size === 0 ? [] : this.trades.filter(t => lots.whole(t.qty) > 0)
    this.average()
  }

  protected open (lot: number, id: string, comment: string, side: 1 | -1, qty: number, price: number, commission: number): void {
    const { rt, n } = this
    n.openFees += commission
    n.trough = Math.min(n.trough, this.settings.capital + this.netProfit + Math.max(0, this.openAt(price)))
    this.trades.push({
      lot, entryId: id, entryComment: comment, entryBar: rt.bar, entryTime: rt.bars.time[rt.bar], entryPrice: price, side, qty, commission,
      profit: 0, profitPercent: 0, cost: qty * price * this.unit + commission, maxRunup: 0, maxDrawdown: 0,
      exitId: '', exitComment: '', exitBar: NA, exitTime: NA, exitPrice: NA
    })
    n.size = this.lots.add(n.size, side * qty)
    n.maxHeldLong = Math.max(n.maxHeldLong, n.size)
    n.maxHeldShort = Math.max(n.maxHeldShort, -n.size)
    this.average()
  }

  private average (): void {
    const { n } = this
    n.average = n.size === 0 ? NA : this.trades.reduce((sum, t) => sum + t.entryPrice * t.qty, 0) / Math.abs(n.size)
  }

  // --- highs and lows ------------------------------------------------------

  /** The highest equity that closed trades led to. */
  protected get peak (): number { return Math.max(this.n.peak, this.settings.capital + this.netProfit) }

  /** Take stock after a bar that went from `low` to `high`. */
  protected takeStock (high: number, low: number): void {
    const { n, unit } = this
    let worst = 0
    let best = 0
    for (const t of this.trades) {
      const at = (price: number, from: number): number => t.side * t.qty * (price - from) * unit
      const [a, b] = [at(high, n.average), at(low, n.average)]
      worst -= Math.min(a, b, 0)
      best += Math.max(a, b, 0)
      const [c, d] = [at(high, t.entryPrice) - t.commission, at(low, t.entryPrice) - t.commission]
      t.maxRunup = Math.max(t.maxRunup, c, d)
      t.maxDrawdown = Math.max(t.maxDrawdown, -c, -d)
      t.cost = t.qty * t.entryPrice * unit + t.commission
    }
    const { peak } = this
    n.peak = peak
    const equity = this.settings.capital + this.netProfit
    const drawdown = peak - equity + worst
    n.maxDrawdown = Math.max(n.maxDrawdown, drawdown)
    if (peak > 0) n.maxDrawdownPercent = Math.max(n.maxDrawdownPercent, drawdown / peak * 100)
    const top = equity + best
    const runup = top - n.trough
    n.maxRunup = Math.max(n.maxRunup, runup)
    if (top > 0 && runup > 0) n.maxRunupPercent = Math.max(n.maxRunupPercent, runup / top * 100)
  }

  /** Profit of an average trade in percent, of those that won (1), lost (-1) or all (0). */
  averagePercent (which: 1 | -1 | 0): number {
    const { n } = this
    const [sum, count] = which > 0 ? [n.winPercents, n.wins] : which < 0 ? [n.lossPercents, n.losses] : [n.percents, this.closed.length]
    return count === 0 || isNa(sum) ? NA : sum / count
  }
}
