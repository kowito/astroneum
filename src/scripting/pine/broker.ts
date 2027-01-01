/**
 * Simulates the orders of a strategy the way TradingView's broker emulator does.
 *
 * Inside a bar the price is taken to move from the open to the nearer of high and
 * low, then to the other one, then to the close. Orders fill where that path
 * meets their level, or at the open when the price jumped over the level.
 */
import { expand } from './alerts'
import type { Runtime } from './runtime'
import { barStart } from './time'
import { NA, isNa } from './values'

export interface StrategySettings {
  /** Trades in one direction that `strategy.entry` may open; 0 works like 1. */
  pyramiding: number
  /** Run the script again after each fill. */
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
  maxRunup: number
  maxDrawdown: number
  exitId: string
  exitComment: string
  exitBar: number
  exitTime: number
  exitPrice: number
}

interface Trade extends StrategyTrade { lot: Lot }

/** An order that was filled, for the marks on the chart. */
export interface StrategyFill {
  bar: number
  price: number
  side: 1 | -1
  qty: number
  id: string
  /** What the mark says: the comment of the order, or its id. */
  text: string
  /** Its `alert_message`. */
  message: string
  /** Position after the order. */
  position: number
}

/** What was bought or sold by one entry order. Exits refer to it, whichever trades are closed for them. */
interface Lot {
  id: string
  side: 1 | -1
  price: number
  /** Bar on which its order was created. */
  created: number
  qty: number
  /** Not closed yet. */
  left: number
  exits: Map<string, ExitState>
}

/** One `strategy.exit` on one lot. */
interface ExitState { done: boolean, trailing: boolean, best: number }

export interface OrderArgs {
  id: string
  qty: number
  comment: string
  alertMessage: string
  quiet: boolean
}

interface Order extends OrderArgs {
  kind: 'entry' | 'order' | 'close'
  /** Direction; 0 for orders that close whatever is open. */
  side: 1 | -1 | 0
  limit: number
  stop: number
  /** The stop of a stop-limit order was reached. */
  armed: boolean
  oca: string
  ocaType: 'cancel' | 'reduce' | 'none'
  /** Entry to close, or null for everything. */
  from: string | null
  /** Fill at the close of this bar. */
  immediately: boolean
  seq: number
  /** Bar on which it was created. */
  bar: number
  /** Price when it was created. */
  price: number
  tick: number
}

export interface ExitArgs extends OrderArgs {
  from: string | null
  qtyPercent: number
  profit: number
  limit: number
  loss: number
  stop: number
  trailPrice: number
  trailPoints: number
  trailOffset: number
  oca: string
  commentProfit: string
  commentLoss: string
  commentTrailing: string
  alertProfit: string
  alertLoss: string
  alertTrailing: string
}

interface Exit extends ExitArgs { key: string, seq: number, bar: number, tick: number }

type Reason = 'profit' | 'loss' | 'trailing'

/** Something that happens when the price gets to `at`. */
interface Hit { at: number, seq: number, run: () => void }

interface State {
  orders: Order[]
  exits: Exit[]
  lots: Lot[]
  trades: Trade[]
  lotCopies: Lot[]
  closed: number
  fills: number
  equity: number
  n: Broker['n']
  risk: Broker['risk']
}

/** Extra executions on one bar, against orders that keep filling each other. */
const MAX_EXECUTIONS = 20
const TINY = 1e-9

export class Broker {
  private orders: Order[] = []
  private exits: Exit[] = []
  private lots: Lot[] = []
  trades: Trade[] = []
  readonly closed: StrategyTrade[] = []
  readonly fills: StrategyFill[] = []
  /** Equity at the close of each bar. */
  readonly equity: number[] = []

  /** Everything that is a plain value, so it can be saved and restored as one. */
  private readonly n = {
    seq: 0,
    tick: 0,
    price: NA,
    /** Seen so far of a bar that is forming. */
    bar: -1,
    high: NA,
    low: NA,
    net: 0,
    grossProfit: 0,
    grossLoss: 0,
    wins: 0,
    losses: 0,
    evens: 0,
    commission: 0,
    peak: NA,
    trough: NA,
    maxDrawdown: 0,
    maxDrawdownPercent: 0,
    maxRunup: 0,
    maxRunupPercent: 0,
    maxHeld: 0,
    maxHeldLong: 0,
    maxHeldShort: 0,
    entryName: '',
    halted: '' as '' | 'day' | 'forever',
    day: NA,
    dayNet: 0,
    dayPeak: NA,
    dayFills: 0,
    lossDays: 0,
    fillOfBar: 0
  }

  /** Rules of `strategy.risk.*`. */
  readonly risk = {
    direction: 0 as 1 | -1 | 0,
    maxLossDays: NA,
    maxDrawdown: NA,
    maxDrawdownPercent: false,
    maxDayFills: NA,
    maxDayLoss: NA,
    maxDayLossPercent: false,
    maxSize: NA
  }

  private executions = 0
  /** Entry that is just reversing the position. */
  private filling: Order | null = null

  constructor (
    private readonly rt: Runtime,
    readonly settings: StrategySettings,
    readonly tickSize: number,
    private readonly pointValue: number,
    /** Smallest quantity that can be traded. */
    readonly minQty: number,
    /** Value of one unit of the symbol's currency in the account's. */
    readonly rate: () => number,
    /** Bars of a lower timeframe inside the current bar, for the bar magnifier. */
    private readonly inside: () => number[][] | null
  ) {
    this.n.peak = this.n.trough = this.n.dayPeak = settings.capital
    this.n.day = this.dayOf()
    this.n.price = rt.bars.close[rt.bar]
  }

  get ticks (): boolean { return this.settings.calcOnEveryTick }
  get executesOften (): boolean { return this.settings.calcOnOrderFills || this.settings.calcOnEveryHistoryTick }

  // --- state ---------------------------------------------------------------

  save (): unknown {
    const copies = new Map(this.lots.map(l => [l, { ...l, exits: new Map(Array.from(l.exits, ([k, e]) => [k, { ...e }])) }]))
    const state: State = {
      orders: this.orders.map(o => ({ ...o })),
      exits: this.exits.map(e => ({ ...e })),
      lots: [...copies.values()],
      lotCopies: this.trades.map(t => copies.get(t.lot) ?? t.lot),
      trades: this.trades.map(t => ({ ...t })),
      closed: this.closed.length,
      fills: this.fills.length,
      equity: this.equity.length,
      n: { ...this.n },
      risk: { ...this.risk }
    }
    return state
  }

  restore (saved: unknown): void {
    const s = saved as State
    const copies = new Map(s.lots.map(l => [l, { ...l, exits: new Map(Array.from(l.exits, ([k, e]) => [k, { ...e }])) }]))
    this.orders = s.orders.map(o => ({ ...o }))
    this.exits = s.exits.map(e => ({ ...e }))
    this.lots = [...copies.values()]
    this.trades = s.trades.map((t, i) => ({ ...t, lot: copies.get(s.lotCopies[i]) ?? t.lot }))
    this.closed.length = s.closed
    this.fills.length = s.fills
    this.equity.length = s.equity
    Object.assign(this.n, s.n)
    Object.assign(this.risk, s.risk)
  }

  // --- position ------------------------------------------------------------

  /** Size of the position, negative when short. */
  get size (): number {
    let sum = 0
    for (const t of this.trades) sum += t.side * t.qty
    return Math.abs(sum) < TINY ? 0 : sum
  }

  get averagePrice (): number {
    let value = 0
    let qty = 0
    for (const t of this.trades) { value += t.entryPrice * t.qty; qty += t.qty }
    return qty === 0 ? NA : value / qty
  }

  get entryName (): string { return this.trades.length === 0 ? '' : this.n.entryName }

  /** Profit of an open trade at a price, after the commission paid to open it. */
  profitOf (t: StrategyTrade, price = this.n.price): number {
    return t.side * (price - t.entryPrice) * t.qty * this.pointValue * this.rate() - t.commission
  }

  get openProfit (): number { return this.trades.reduce((sum, t) => sum + this.profitOf(t), 0) }
  get netProfit (): number { return this.n.net }
  get equityNow (): number { return this.settings.capital + this.n.net + this.openProfit }
  get stats (): Readonly<Broker['n']> { return this.n }

  /** Money that the open position ties up. */
  get held (): number {
    const size = this.size
    return Math.abs(size) * this.n.price * this.pointValue * this.rate() * this.ratio(size > 0 ? 1 : -1)
  }

  private ratio (side: 1 | -1): number {
    return Math.max(0, side > 0 ? this.settings.marginLong : this.settings.marginShort) / 100
  }

  /** Price at which a margin call would come. */
  get liquidationPrice (): number {
    const size = this.size
    if (size === 0) return NA
    const side = size > 0 ? 1 : -1
    const ratio = this.ratio(side)
    const qty = Math.abs(size) * this.pointValue * this.rate()
    if (ratio === 0 || (side > 0 && ratio >= 1)) return NA
    const cash = this.settings.capital + this.n.net
    const price = side > 0 ? (qty * this.averagePrice - cash) / (qty * (1 - ratio)) : (cash + qty * this.averagePrice) / (qty * (1 + ratio))
    return price > 0 ? price : NA
  }

  floorQty (qty: number): number {
    const units = Math.floor(qty / this.minQty + 1e-6)
    return Number((units * this.minQty).toFixed(10))
  }

  /** Size of an entry that does not say how large it is, at a price. */
  defaultQty (price: number): number {
    const { qtyType, qtyValue, commissionType, commissionValue } = this.settings
    if (qtyType === 'fixed') return qtyValue
    const unit = price * this.pointValue * this.rate()
    if (!(unit > 0)) return 0
    if (qtyType === 'cash') return this.floorQty(qtyValue / unit)
    // All of the equity has to pay for the commission as well.
    const fee = commissionType === 'percent' ? 1 + commissionValue / 100 : 1
    return Math.max(0, this.floorQty(this.equityNow * qtyValue / 100 / (unit * fee)))
  }

  // --- orders from the script ----------------------------------------------

  /** `strategy.entry` and `strategy.order`. An order with the same id that is still waiting is replaced. */
  place (kind: 'entry' | 'order', side: 1 | -1, a: OrderArgs, limit: number, stop: number, oca: string, ocaType: Order['ocaType']): void {
    if (this.n.halted !== '') return
    const price = this.n.price
    const wanted = isNa(a.qty) ? this.defaultQty(!isNa(limit) ? limit : !isNa(stop) ? stop : price) : a.qty
    if (!(wanted > 0)) return
    if (kind === 'entry' && this.size * side > 0 && this.countTrades() >= Math.max(1, this.settings.pyramiding)) return
    const existing = this.orders.findIndex(o => o.id === a.id && o.kind === kind)
    const order: Order = {
      ...a, qty: wanted, kind, side, limit, stop, armed: false, oca, ocaType: oca === '' ? 'none' : ocaType, from: null, immediately: false, seq: ++this.n.seq, bar: this.rt.bar, price, tick: this.n.tick
    }
    if (existing >= 0) {
      const old = this.orders[existing]
      order.armed = old.armed && old.stop === stop && old.limit === limit
      this.orders[existing] = order
    } else {
      this.orders.push(order)
    }
  }

  /** `strategy.close` and `strategy.close_all`. */
  close (from: string | null, a: OrderArgs, qtyPercent: number, immediately: boolean): void {
    const open = from === null ? Math.abs(this.size) : this.openIn(from)
    if (open === 0) return
    const qty = from === null ? Infinity : !isNa(a.qty) ? a.qty : open * (isNa(qtyPercent) ? 100 : qtyPercent) / 100
    const order: Order = {
      ...a, qty, kind: 'close', side: 0, limit: NA, stop: NA, armed: false, oca: '', ocaType: 'none', from, immediately, seq: ++this.n.seq, bar: this.rt.bar, price: this.n.price, tick: this.n.tick
    }
    const existing = this.orders.findIndex(o => o.kind === 'close' && o.from === from)
    if (existing >= 0) this.orders[existing] = order
    else this.orders.push(order)
  }

  /** `strategy.exit`. Without an open or a waiting entry to exit from, it does nothing. */
  exit (a: ExitArgs): void {
    if (this.n.halted !== '') return
    const fits = (id: string): boolean => a.from === null || a.from === id
    if (!this.lots.some(l => l.left > 0 && fits(l.id)) && !this.orders.some(o => o.kind !== 'close' && fits(o.id))) return
    const key = `${a.id}\n${a.from ?? ''}`
    const existing = this.exits.findIndex(e => e.key === key)
    const exit: Exit = { ...a, key, seq: existing >= 0 ? this.exits[existing].seq : ++this.n.seq, bar: this.rt.bar, tick: this.n.tick }
    if (existing >= 0) this.exits[existing] = exit
    else this.exits.push(exit)
  }

  cancel (id: string | null): void {
    this.orders = this.orders.filter(o => id !== null && o.id !== id)
    this.exits = this.exits.filter(e => id !== null && e.id !== id)
  }

  private openIn (id: string): number { return this.lots.reduce((sum, l) => sum + (l.id === id ? l.left : 0), 0) }
  private countTrades (): number { return new Set(this.trades.map(t => t.lot)).size }

  // --- the bar -------------------------------------------------------------

  /** Fill orders along the current bar and run the script. `ticking` goes on with a bar that was seen forming. */
  bar (ticking: boolean): void {
    const { rt } = this
    const i = rt.bar
    const { bars } = rt
    this.executions = 0
    const sameDay = this.dayOf() === this.n.day
    if (!sameDay) this.newDay()
    if (ticking && this.n.bar === i) {
      const points: number[] = []
      if (bars.high[i] > this.n.high) points.push(bars.high[i])
      if (bars.low[i] < this.n.low) points.push(bars.low[i])
      for (const p of [...points, bars.close[i]]) this.slide(p)
      this.look(i)
      rt.execute()
      this.endBar()
      return
    }
    this.n.fillOfBar = 0
    const path = this.path(i)
    const developing = this.settings.calcOnEveryHistoryTick && path.length === 4 && !rt.isForming
    const [open, high, low, close, volume] = [bars.open[i], bars.high[i], bars.low[i], bars.close[i], bars.volume[i]]
    path.forEach((p, k) => {
      if (k === 0) this.jump(p)
      else this.slide(p)
      if (!developing || k === path.length - 1) return
      // Show the script the bar as it was at this point.
      const seen = path.slice(0, k + 1)
      bars.set(i, bars.time[i], open, Math.max(...seen), Math.min(...seen), p, volume * (k + 1) / 4)
      this.run()
      bars.set(i, bars.time[i], open, high, low, close, volume)
    })
    this.look(i)
    this.run()
    this.endBar()
  }

  private look (i: number): void {
    const { bars } = this.rt
    Object.assign(this.n, { bar: i, high: bars.high[i], low: bars.low[i] })
  }

  private run (): void {
    if (this.executions++ === 0) this.rt.execute()
    else this.rt.executeAgain()
  }

  /** The script ran on the close of the bar: fill what may fill there, and take stock. */
  endBar (): void {
    const { rt } = this
    const i = rt.bar
    const close = rt.bars.close[i]
    if (isNa(this.n.price)) this.n.price = close
    const now = (o: Order): boolean => this.settings.processOrdersOnClose || o.immediately
    // While a bar forms, its last price is only the close for scripts that wait for it.
    if (!(this.ticks && rt.isForming) && this.orders.some(now)) {
      const all = this.settings.processOrdersOnClose
      const later = this.orders.filter(o => !now(o))
      const { exits } = this
      const { calcOnOrderFills } = this.settings
      this.orders = this.orders.filter(now)
      if (!all) this.exits = []
      this.settings.calcOnOrderFills = false
      this.jump(close)
      this.settings.calcOnOrderFills = calcOnOrderFills
      this.orders = [...later, ...this.orders]
      if (!all) {
        this.exits = exits
        if (this.trades.length === 0) this.forgetExits()
      }
    }
    this.n.price = close
    this.mark(close)
    this.equity[i] = this.equityNow
  }

  private path (i: number): number[] {
    const inside = this.settings.barMagnifier ? this.inside() : null
    if (inside !== null && inside.length > 0) return inside.flatMap(([o, h, l, c]) => pathOf(o, h, l, c))
    const { open, high, low, close } = this.rt.bars
    return pathOf(open[i], high[i], low[i], close[i])
  }

  // --- moving the price ----------------------------------------------------

  /** The price is at `to` all of a sudden. */
  private jump (to: number): void {
    this.n.tick++
    this.move(to, to)
    this.arrive(to)
  }

  /** The price gets to `to` through everything in between. */
  private slide (to: number): void {
    this.move(this.n.price, to)
    this.n.tick++
    this.move(to, to)
    this.arrive(to)
  }

  private move (from: number, to: number): void {
    let at = from
    for (let guard = 0; guard < 10_000; guard++) {
      const hit = this.next(at, to)
      this.trail(hit === null ? to : hit.at)
      if (hit === null) break
      at = this.n.price = hit.at
      hit.run()
    }
    this.n.price = to
  }

  private arrive (price: number): void {
    this.mark(price)
    this.callMargin(price)
    this.checkRisk(price)
  }

  /** What the price meets first on its way from `from` to `to`. */
  private next (from: number, to: number): Hit | null {
    let best: Hit | null = null
    const offer = (at: number, seq: number, run: () => void): void => {
      const d = Math.abs(at - from)
      if (best === null || d < Math.abs(best.at - from) || (at === best.at && seq < best.seq)) best = { at, seq, run }
    }
    /** Where a level is met: at `from` if it was passed already, na if it is not on the way. `up` means it is met from below. */
    const meet = (level: number, up: boolean, settled: boolean): number => {
      if (isNa(level)) return NA
      if (up ? from >= level : from <= level) return settled ? from : NA
      return (up ? to >= level : to <= level) ? level : NA
    }
    const slack = this.settings.limitTicks * this.tickSize

    for (const o of this.orders) {
      const settled = o.tick < this.n.tick
      const market = isNa(o.limit) && (isNa(o.stop) || o.armed)
      if (market) {
        if (settled) offer(from, o.seq, () => { this.fill(o, from, false) })
      } else if (!isNa(o.stop) && !o.armed) {
        const at = meet(o.stop, o.side > 0, settled)
        if (isNa(at)) continue
        if (isNa(o.limit)) offer(at, o.seq, () => { this.fill(o, at, false) })
        // From here on it is a limit order.
        else offer(at, o.seq, () => { o.armed = true })
      } else {
        const level = o.limit - o.side * slack
        const at = meet(level, o.side < 0, settled)
        // Past the level already, it fills at the better price.
        if (!isNa(at)) offer(at, o.seq, () => { this.fill(o, at === level ? o.limit : at, true) })
      }
    }

    for (const lot of this.lots) {
      let free = lot.left
      for (const e of this.exits) {
        if (free <= TINY) break
        const state = lot.exits.get(e.key)
        if (state?.done === true || !this.applies(e, lot)) continue
        // Earlier exits have reserved their part of the lot.
        const qty = Math.min(free, isNa(e.qty) ? lot.qty * (isNa(e.qtyPercent) ? 100 : e.qtyPercent) / 100 : e.qty)
        const { limit, stop } = this.levels(e, lot)
        const start = this.activation(e, lot)
        if (isNa(limit) && isNa(stop) && isNa(start)) continue
        const trail = state?.trailing === true ? state.best - lot.side * e.trailOffset * this.tickSize : NA
        free -= qty
        const settled = e.tick < this.n.tick
        const up = lot.side > 0
        const level = limit + lot.side * slack
        const profitAt = meet(level, up, settled)
        if (!isNa(profitAt)) offer(profitAt, e.seq, () => { this.exitLot(e, lot, qty, profitAt === level ? limit : profitAt, 'profit') })
        const lossAt = meet(stop, !up, settled)
        if (!isNa(lossAt)) offer(lossAt, e.seq, () => { this.exitLot(e, lot, qty, lossAt, 'loss') })
        // Without any distance, the stop is hit as soon as it starts to follow.
        const trailAt = e.trailOffset === 0 && isNa(trail) ? meet(start, up, settled) : meet(trail, !up, settled)
        if (!isNa(trailAt)) offer(trailAt, e.seq, () => { this.exitLot(e, lot, qty, trailAt, 'trailing') })
      }
    }
    return best
  }

  /** Does an exit work on this lot? With a `from_entry`, only on entries ordered before the last call. */
  private applies (e: Exit, lot: Lot): boolean {
    return e.from === null || (e.from === lot.id && lot.created <= e.bar)
  }

  private levels (e: Exit, lot: Lot): { limit: number, stop: number } {
    const at = (ticks: number, sign: number): number => isNa(ticks) ? NA : lot.price + sign * lot.side * ticks * this.tickSize
    // v6 takes whichever level comes first; before that, prices went before distances.
    const pick = (price: number, other: number, nearest: (a: number, b: number) => number): number =>
      isNa(price) ? other : isNa(other) || this.rt.version < 6 ? price : nearest(price, other)
    const [near, far] = lot.side > 0 ? [Math.min, Math.max] : [Math.max, Math.min]
    return { limit: pick(e.limit, at(e.profit, 1), near), stop: pick(e.stop, at(e.loss, -1), far) }
  }

  /** Price from which a trailing stop follows, or na without one. */
  private activation (e: Exit, lot: Lot): number {
    if (isNa(e.trailOffset)) return NA
    const points = isNa(e.trailPoints) ? NA : lot.price + lot.side * e.trailPoints * this.tickSize
    if (isNa(e.trailPrice)) return points
    if (isNa(points) || this.rt.version < 6) return e.trailPrice
    return lot.side > 0 ? Math.min(e.trailPrice, points) : Math.max(e.trailPrice, points)
  }

  /** Trailing stops follow the price to `price`. */
  private trail (price: number): void {
    if (this.exits.length === 0) return
    for (const lot of this.lots) {
      for (const e of this.exits) {
        const start = this.activation(e, lot)
        if (isNa(start) || !this.applies(e, lot)) continue
        let s = lot.exits.get(e.key)
        if (s === undefined) lot.exits.set(e.key, s = { done: false, trailing: false, best: NA })
        if (!s.trailing) {
          if ((price - start) * lot.side < 0) continue
          s.trailing = true
          s.best = price
        } else if ((price - s.best) * lot.side > 0) {
          s.best = price
        }
      }
    }
  }

  // --- filling -------------------------------------------------------------

  private slipped (price: number, side: 1 | -1): number {
    return price + side * this.settings.slippage * this.tickSize
  }

  private fill (o: Order, price: number, limit: boolean): void {
    this.orders.splice(this.orders.indexOf(o), 1)
    const before = this.size
    const side = o.side === 0 ? (before > 0 ? -1 : 1) : o.side
    const at = limit ? price : this.slipped(price, side)
    const text = o.comment !== '' ? o.comment : o.id
    let filled = 0

    if (o.kind === 'close') {
      const open = o.from === null ? Math.abs(before) : this.openIn(o.from)
      filled = Math.min(o.qty, open)
      if (filled <= 0) return
      if (o.from === null) {
        this.closeLots(filled)
        this.closeTrades(filled, at, o.id, o.comment, null, filled)
      } else {
        let rest = filled
        for (const lot of this.lots.filter(l => l.id === o.from)) {
          const q = Math.min(rest, lot.left)
          if (q <= TINY) continue
          rest -= q
          lot.left -= q
          this.closeTrades(q, at, o.id, o.comment, lot, filled)
        }
      }
    } else {
      const against = before * side < 0 ? Math.abs(before) : 0
      let open = o.qty
      if (o.kind === 'order') {
        open = Math.max(0, o.qty - against)
        filled = Math.min(o.qty, against)
      } else {
        filled = against
        // Two market entries of the same bar do not get around the limit.
        if (this.risk.direction !== 0 && this.risk.direction !== side) open = 0
        else if (against === 0 && before !== 0 && isNa(o.limit) && isNa(o.stop) && this.countTrades() >= Math.max(1, this.settings.pyramiding)) open = 0
        if (!isNa(this.risk.maxSize)) open = Math.max(0, Math.min(open, this.risk.maxSize - (against > 0 ? 0 : Math.abs(before))))
      }
      if (open > 0 && !this.affords(open, o.price, side, against > 0 ? 0 : Math.abs(before))) open = 0
      const total = filled + open
      if (total <= 0) return
      if (filled > 0) {
        this.closeLots(filled)
        this.filling = o
        this.closeTrades(filled, at, o.id, o.comment, null, total)
        this.filling = null
      }
      if (open > 0) this.open(o, side, open, at, total)
      filled = total
    }
    this.reduceGroup(o.oca, o.ocaType, filled)
    this.afterFill(o, side, filled, at, text, o.alertMessage)
  }

  private exitLot (e: Exit, lot: Lot, qty: number, price: number, reason: Reason): void {
    const side = -lot.side as 1 | -1
    const at = reason === 'profit' ? price : this.slipped(price, side)
    const state = lot.exits.get(e.key)
    if (state === undefined) lot.exits.set(e.key, { done: true, trailing: false, best: NA })
    else state.done = true
    const comment = (reason === 'profit' ? e.commentProfit : reason === 'loss' ? e.commentLoss : e.commentTrailing) || e.comment
    const message = (reason === 'profit' ? e.alertProfit : reason === 'loss' ? e.alertLoss : e.alertTrailing) || e.alertMessage
    lot.left -= qty
    this.closeTrades(qty, at, e.id, comment, lot, qty)
    this.reduceGroup(e.oca, 'reduce', qty)
    this.afterFill(e, side, qty, at, comment !== '' ? comment : e.id, message)
  }

  /** Can the account pay for `qty` more? Judged by the price at the time of the order. */
  private affords (qty: number, price: number, side: 1 | -1, holding: number): boolean {
    const ratio = this.ratio(side)
    if (ratio === 0) return true
    const unit = price * this.pointValue * this.rate()
    return (qty + holding) * unit * ratio <= this.equityNow * (1 + 1e-6) + TINY
  }

  private commission (qty: number, price: number, share: number): number {
    const { commissionType, commissionValue } = this.settings
    switch (commissionType) {
      case 'percent': return qty * price * this.pointValue * this.rate() * commissionValue / 100
      case 'cash_per_contract': return qty * commissionValue
      case 'cash_per_order': return commissionValue * share
    }
  }

  private open (o: Order, side: 1 | -1, qty: number, price: number, total: number): void {
    const { rt } = this
    if (this.trades.length === 0) this.n.entryName = o.id
    const lot: Lot = { id: o.id, side, price, created: o.bar, qty, left: qty, exits: new Map() }
    const commission = this.commission(qty, price, qty / total)
    this.n.commission += commission
    this.lots.push(lot)
    this.trades.push({
      lot, entryId: o.id, entryComment: o.comment, entryBar: rt.bar, entryTime: rt.bars.time[rt.bar], entryPrice: price, side, qty, commission, profit: 0, maxRunup: 0, maxDrawdown: 0,
      exitId: '', exitComment: '', exitBar: NA, exitTime: NA, exitPrice: NA
    })
    const held = Math.abs(this.size)
    this.n.maxHeld = Math.max(this.n.maxHeld, held)
    if (side > 0) this.n.maxHeldLong = Math.max(this.n.maxHeldLong, held)
    else this.n.maxHeldShort = Math.max(this.n.maxHeldShort, held)
  }

  /** Take `qty` from the lots, oldest first. */
  private closeLots (qty: number): void {
    for (const lot of this.lots) {
      const q = Math.min(qty, lot.left)
      lot.left -= q
      qty -= q
    }
  }

  /** Close trades: the oldest ones first, or with the rule 'ANY' those of the given lot. */
  private closeTrades (qty: number, price: number, exitId: string, comment: string, lot: Lot | null, total: number): void {
    const { rt } = this
    let rest = qty
    const any = this.settings.closeRule === 'ANY' && lot !== null
    for (const t of this.trades.slice()) {
      if (rest <= TINY) break
      if (any && t.lot !== lot) continue
      const q = Math.min(rest, t.qty)
      rest -= q
      const part = q / t.qty
      const fee = this.commission(q, price, q / total)
      const open = this.profitOf(t, price)
      const closed: StrategyTrade = {
        entryId: t.entryId, entryComment: t.entryComment, entryBar: t.entryBar, entryTime: t.entryTime, entryPrice: t.entryPrice, side: t.side, qty: q,
        commission: t.commission * part + fee,
        profit: open * part - fee,
        maxRunup: Math.max(t.maxRunup, open) * part,
        maxDrawdown: Math.max(t.maxDrawdown, -open) * part,
        exitId, exitComment: comment, exitBar: rt.bar, exitTime: rt.bars.time[rt.bar], exitPrice: price
      }
      this.closed.push(closed)
      const { profit } = closed
      this.n.net += profit
      this.n.commission += fee
      if (profit > 0) { this.n.wins++; this.n.grossProfit += profit } else if (profit < 0) { this.n.losses++; this.n.grossLoss -= profit } else this.n.evens++
      if (t.qty - q <= TINY) {
        this.trades.splice(this.trades.indexOf(t), 1)
      } else {
        t.qty -= q
        for (const key of ['commission', 'maxRunup', 'maxDrawdown'] as const) t[key] *= 1 - part
      }
    }
    if (this.trades.length === 0) {
      this.lots = []
      this.forgetExits()
    } else {
      this.lots = this.lots.filter(l => l.left > TINY)
    }
  }

  /** The position is closed: exits stay only for entries that are still waiting, or the one that is just filling. */
  private forgetExits (): void {
    const waiting = this.orders.filter(o => o.kind !== 'close')
    if (this.filling !== null) waiting.push(this.filling)
    this.exits = this.exits.filter(e => waiting.some(o => o.bar <= e.bar && (e.from === null || e.from === o.id)))
  }

  private reduceGroup (oca: string, type: Order['ocaType'], qty: number): void {
    if (oca === '' || type === 'none') return
    for (const o of this.orders.slice()) {
      if (o.oca !== oca || o.ocaType !== type) continue
      if (type === 'reduce') o.qty -= qty
      if (type === 'cancel' || o.qty <= TINY) this.orders.splice(this.orders.indexOf(o), 1)
    }
  }

  private afterFill (o: OrderArgs, side: 1 | -1, qty: number, price: number, text: string, message: string): void {
    const { rt, n } = this
    const position = this.size
    this.fills.push({ bar: rt.bar, price, side, qty, id: o.id, text, message, position })
    n.dayFills++
    const key = `order#${n.fillOfBar++}`
    if (!o.quiet) {
      rt.alert(key, 'alert.freq_once_per_bar', () => ({
        kind: 'order',
        title: o.id,
        message: message !== '' ? expand(rt, message) : `Order ${side > 0 ? 'buy' : 'sell'} ${qty} filled at ${price}. New strategy position is ${position}`
      }))
    }
    if (this.settings.calcOnOrderFills && this.executions < MAX_EXECUTIONS) this.run()
  }

  // --- money ---------------------------------------------------------------

  /** Keep track of the best and worst moments. */
  private mark (price: number): void {
    const { n } = this
    for (const t of this.trades) {
      const p = this.profitOf(t, price)
      if (p > t.maxRunup) t.maxRunup = p
      if (-p > t.maxDrawdown) t.maxDrawdown = -p
    }
    const equity = this.settings.capital + n.net + this.trades.reduce((sum, t) => sum + this.profitOf(t, price), 0)
    n.peak = Math.max(n.peak, equity)
    n.trough = Math.min(n.trough, equity)
    n.dayPeak = Math.max(n.dayPeak, equity)
    if (n.peak - equity > n.maxDrawdown) n.maxDrawdown = n.peak - equity
    if (n.peak > 0) n.maxDrawdownPercent = Math.max(n.maxDrawdownPercent, (n.peak - equity) / n.peak * 100)
    if (equity - n.trough > n.maxRunup) n.maxRunup = equity - n.trough
    if (n.trough > 0) n.maxRunupPercent = Math.max(n.maxRunupPercent, (equity - n.trough) / n.trough * 100)
  }

  /** Sell part of a position the account can no longer cover. */
  private callMargin (price: number): void {
    const size = this.size
    if (size === 0) return
    const side = size > 0 ? 1 : -1
    const ratio = this.ratio(side)
    if (ratio === 0) return
    const unit = price * this.pointValue * this.rate()
    const equity = this.equityNow
    const available = equity - Math.abs(size) * unit * ratio
    if (available >= -Math.max(1, Math.abs(equity)) * 1e-6) return
    const cover = this.floorQty(-available / ratio / unit)
    const qty = Math.min(Math.abs(size), Math.max(this.minQty, cover) * 4)
    this.forceClose(qty, price, 'Margin call')
  }

  private forceClose (qty: number, price: number, id: string): void {
    const side = this.size > 0 ? -1 : 1
    this.closeLots(qty)
    this.closeTrades(qty, this.slipped(price, side), id, '', null, qty)
    this.afterFill({ id, qty, comment: '', alertMessage: '', quiet: false }, side, qty, price, id, '')
  }

  // --- risk rules ----------------------------------------------------------

  private dayOf (): number {
    const { rt } = this
    return barStart(rt.bars.time[rt.bar], { unit: 'D', n: 1 }, rt.market.timezone)
  }

  private newDay (): void {
    const { n } = this
    const profit = n.net - n.dayNet
    if (profit < 0) n.lossDays++
    else if (profit > 0) n.lossDays = 0
    Object.assign(n, { day: this.dayOf(), dayNet: n.net, dayFills: 0, dayPeak: this.equityNow })
    if (n.halted === 'day') n.halted = ''
  }

  private checkRisk (price: number): void {
    const { n, risk } = this
    if (n.halted !== '') return
    const equity = this.equityNow
    const lost = (limit: number, percent: boolean, peak: number): boolean => !isNa(limit) && (percent ? equity <= 0 || peak - equity >= peak * limit / 100 : peak - equity >= limit)
    if (lost(risk.maxDrawdown, risk.maxDrawdownPercent, n.peak)) this.halt('forever', price, 'Max drawdown')
    else if (!isNa(risk.maxLossDays) && n.lossDays >= risk.maxLossDays) this.halt('forever', price, 'Max losing days')
    else if (lost(risk.maxDayLoss, risk.maxDayLossPercent, n.dayPeak)) this.halt('day', price, 'Max intraday loss')
    else if (!isNa(risk.maxDayFills) && n.dayFills >= risk.maxDayFills) this.halt('day', price, 'Max filled orders')
  }

  private halt (until: 'day' | 'forever', price: number, why: string): void {
    this.orders = []
    this.exits = []
    this.n.halted = until
    const size = Math.abs(this.size)
    if (size > 0) this.forceClose(size, price, `Close position (${why})`)
  }
}

/** The path the price is taken to follow inside a bar. */
function pathOf (open: number, high: number, low: number, close: number): number[] {
  return high - open < open - low ? [open, high, low, close] : [open, low, high, close]
}
