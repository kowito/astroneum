/**
 * Simulates the orders of a strategy the way TradingView's broker emulator does.
 *
 * Inside a bar the price is taken to move from the open to the nearer of high and
 * low, then to the other one, then to the close. Orders fill where that path
 * meets their level, or at the open when the price jumped over the level.
 */
import { Account, type StrategySettings, type Trade } from './account'
import { expand } from './alerts'
import { Lots, Ticks, canPlace, isShort, shortfall } from './money'
import type { Bars, Runtime } from './runtime'
import { NA, isNa } from './values'

export type { StrategySettings, StrategyTrade } from './account'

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
  seq: number
  id: string
  side: 1 | -1
  price: number
  qty: number
  /** Not closed yet. */
  left: number
  /** Number of the last `strategy.exit` for it. */
  stated: number
}

export interface OrderArgs {
  id: string
  qty: number
  comment: string
  alertMessage: string
  quiet: boolean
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

type OcaType = 'cancel' | 'reduce' | 'none'
type Side = 1 | -1

interface Order extends OrderArgs {
  kind: 'entry' | 'order' | 'close' | 'exit'
  side: Side
  limit: number
  stop: number
  /** The stop of a stop-limit order was reached: it is a limit order now. */
  armed: boolean
  oca: string
  ocaType: OcaType
  /** Entry to close, or null for everything. */
  from: string | null
  market: boolean
  /** Bar on which it was created. */
  bar: number
  /** Number of the call that created it. */
  call: number
  /** Orders with the same level fill in the order of these. A new level or size means a new place. */
  places: { issued: number, limit: number, stop: number, trail: number, base: number }
  /** Filled, cancelled or replaced. */
  gone: boolean
  /** Part of what is filling right now: it fills with this quantity, whatever happens to its entry meanwhile. */
  locked: boolean
  /** The account was found to have enough for it. */
  settled: boolean
  /** Does not work, because the entry that would have reversed its position was refused. */
  detached: boolean
}

interface EntryOrder extends Order {
  kind: 'entry' | 'order'
  /** Given a second time on the same bar: it neither reverses nor counts trades. */
  raw: boolean
  /** Equity, and the margin of the position it adds to, when it was placed. */
  funds: { equity: number, margin: number, held: number } | null
}

interface CloseOrder extends Order {
  kind: 'close'
  /** Calls at different places in the script do not replace each other. */
  site: number
  /** The entries it was meant for, if they were more than one. */
  group: number[] | null
  /** What it was meant for is closed already, so it closes whatever is open. */
  outlived: boolean
  immediately: boolean
  /** The trade that a margin call closes. */
  trade: Trade | null
}

/** One `strategy.exit` on one lot. */
interface Leg extends Order {
  kind: 'exit'
  from: string
  args: ExitArgs
  lot: number
  /** Legs that came first have the first pick of the lot. */
  rank: number
  /** Part of the lot that it has reserved. */
  share: number
  /** A spent leg was filled and does not come back; an idle one has nothing to close for now. */
  state: 'live' | 'idle' | 'spent'
  /** Idle because of another order that closed a part of the position. */
  withdrawn: boolean
  /** Price from which the stop follows, or na. */
  activation: number
  offset: number
  trail: number
}

/** A `strategy.exit` that also applies to entries still to come. */
interface ExitCall { no: number, args: ExitArgs }

type Reason = 'profit' | 'loss' | 'trailing'
type How = 'jump' | 'slide' | 'close'

/** An order whose level was reached. */
interface Hit { order: Order, reason: Reason, price: number, distance: number, level: number, place: 'limit' | 'stop' | 'trail' }

/** A point that the price is known to pass. */
interface Point {
  /** On the grid of ticks, and as it came. */
  at: number
  raw: number
  /** 0 for an open, 1 and 2 for high and low, 3 for a close. */
  node: number
  /** What was traded in the bar so far. */
  volume: number
  /** The price got here without passing what is in between. */
  jump: boolean
}

/** The position as it will be after the market orders that were looked at so far. */
interface Plan {
  size: number
  equity: number
  lots: Array<{ seq: number, id: string, left: number }>
  startSize: number
  startEquity: number
  /** Something was closed. */
  closed: boolean
  /** Direction of the last entry. */
  entered: Side | 0
  /** Entries of which nothing is left. */
  gone: Set<string>
  wasFlat: boolean
  marked: boolean
}

interface State {
  orders: Order[]
  legs: Leg[]
  lots: Lot[]
  trades: Trade[]
  named: ExitCall[]
  unnamed: ExitCall[]
  echoes: Broker['echoes']
  closed: number
  fills: number
  equity: number
  n: object
  risk: object
  b: Broker['b']
}

const same = (a: number, b: number): boolean => a === b || (isNa(a) && isNa(b))
const sideOf = (size: number): Side => size > 0 ? 1 : -1
const isLeg = (o: Order): o is Leg => o.kind === 'exit'
const isClose = (o: Order): o is CloseOrder => o.kind === 'close'
const isEntry = (o: Order): o is EntryOrder => o.kind === 'entry' || o.kind === 'order'
const isPriced = (o: Order): boolean => !isNa(o.limit) || !isNa(o.stop) || (isLeg(o) && !isNa(o.activation))

export class Broker extends Account {
  /** Orders of all kinds but exits; market orders in the order in which they fill. */
  private orders: Order[] = []
  private legs: Leg[] = []
  private entries: Lot[] = []
  private named: ExitCall[] = []
  private unnamed: ExitCall[] = []
  /** With the rule 'ANY', a margin call goes on to cut every trade opened later. */
  private echoes: Array<{ qty: number, done: number[] }> = []
  readonly fills: StrategyFill[] = []
  /** Equity at the close of each bar. */
  readonly equity: number[] = []

  private readonly b = {
    /** Last numbers given out. */
    lot: 0,
    place: 0,
    call: 0,
    rank: 0,
    filled: 0,
    /** Price of the last fill, before the next one. */
    last: NA,
    /** The position when the last jump began. */
    startSize: 0,
    startEquity: 0,
    /** The bar as far as it was seen. */
    bar: -1,
    open: NA,
    high: NA,
    low: NA,
    /** What a margin call still has to sell at the next point, and on which side. */
    follow: 0,
    /** A margin call for a short position that the account could not pay for. */
    refused: null as { bar: number, qty: number, left: number, equity: number } | null,
    halted: '' as '' | 'day' | 'forever',
    /** Close everything at the end of this stretch. */
    drawn: false,
    day: NA,
    dayEquity: 0,
    dayFills: 0,
    lossDays: 0,
    fillOfBar: 0
  }

  /** Rules of `strategy.risk.*`. */
  readonly risk = {
    direction: 0 as Side | 0,
    maxLossDays: NA,
    maxDrawdown: NA,
    maxDrawdownPercent: false,
    maxDayFills: NA,
    maxDayLoss: NA,
    maxDayLossPercent: false,
    maxSize: NA
  }

  /** Where the price is while orders fill, and where it is going. */
  private at = NA
  private ahead: Point | null = null
  /** Lots with a higher number were opened at the moment that is being settled. */
  private before = Infinity

  constructor (
    rt: Runtime,
    settings: StrategySettings,
    tick: { minmove: number, pricescale: number },
    pointValue: number,
    /** Smallest quantity that can be traded. */
    minQty: number,
    rate: () => number,
    /** Bars of a lower timeframe inside the current bar, for the bar magnifier. */
    private readonly inside: () => number[][] | null,
    /** Prices at which orders fill. */
    private readonly quotes: Bars = rt.bars
  ) {
    super(rt, settings, new Ticks(tick.minmove, tick.pricescale), new Lots(minQty), pointValue, rate)
    this.b.dayEquity = settings.capital
    this.b.day = rt.tradingDay()
    this.mark(this.onEveryPoint ? quotes.open[rt.bar] : quotes.close[rt.bar])
    if (this.onEveryPoint) this.show(this.path(rt.bar), 0)
  }

  get halted (): boolean { return this.b.halted !== '' }
  /** Should the script run on every tick of a bar that is forming? */
  get onTicks (): boolean { return this.settings.calcOnEveryTick }
  get executesOften (): boolean { return this.settings.calcOnOrderFills || this.settings.calcOnEveryHistoryTick }

  // --- state ---------------------------------------------------------------

  save (): unknown {
    const state: State = {
      orders: this.orders.map(copyOrder),
      legs: this.legs.map(copyOrder),
      lots: this.entries.map(l => ({ ...l })),
      trades: this.trades.map(t => ({ ...t })),
      named: this.named.slice(),
      unnamed: this.unnamed.slice(),
      echoes: this.echoes.map(e => ({ qty: e.qty, done: e.done.slice() })),
      closed: this.closed.length,
      fills: this.fills.length,
      equity: this.equity.length,
      n: { ...this.n },
      risk: { ...this.risk },
      b: { ...this.b }
    }
    return state
  }

  restore (saved: unknown): void {
    const s = saved as State
    this.orders = s.orders.map(copyOrder)
    this.legs = s.legs.map(copyOrder)
    this.entries = s.lots.map(l => ({ ...l }))
    this.trades = s.trades.map(t => ({ ...t }))
    this.named = s.named.slice()
    this.unnamed = s.unnamed.slice()
    this.echoes = s.echoes.map(e => ({ qty: e.qty, done: e.done.slice() }))
    this.closed.length = s.closed
    this.fills.length = s.fills
    this.equity.length = s.equity
    Object.assign(this.n, s.n)
    Object.assign(this.risk, s.risk)
    Object.assign(this.b, s.b)
  }

  private mark (raw: number): void {
    this.n.raw = raw
    this.n.price = this.ticks.seen(raw)
  }

  // --- entries from the script ---------------------------------------------

  /** `strategy.entry` and `strategy.order`. An order with the same id that is still waiting is replaced. */
  place (kind: 'entry' | 'order', side: Side, a: OrderArgs, limitAt: number, stopAt: number, oca: string, ocaType: OcaType): void {
    if (this.halted || (kind === 'entry' && this.dayIsFull)) return
    const { lots, ticks, settings, rt } = this
    const { price } = this.n
    const limit = isNa(limitAt) ? NA : ticks.toward(limitAt, -side as Side)
    const stop = isNa(stopAt) ? NA : ticks.toward(stopAt, side)
    const market = isNa(limit) && isNa(stop)
    const further = (p: number, to: number): number => isNa(to) ? p : side > 0 ? Math.max(to, p) : Math.min(to, p)
    const nearer = (p: number, to: number): number => isNa(to) ? p : side > 0 ? Math.min(to, p) : Math.max(to, p)
    const slip = side * settings.slippage

    let qty = a.qty
    let least: number
    if (isNa(qty)) {
      const expected = nearer(further(price, stop), limit)
      qty = this.sizeFor(market ? ticks.beyond(expected, slip) : expected)
      if (!(qty >= 0 && qty < Infinity)) return
      least = lots.bought(qty)
      // A stop order loses ticks, and buys less for the same money.
      qty = !market && isNa(limit) && slip !== 0 ? lots.bought(this.sizeFor(ticks.beyond(expected, slip))) : least
    } else {
      if (!(qty >= 0 && qty < Infinity)) return
      qty = least = lots.given(qty)
    }

    const old = this.orders.find((o): o is EntryOrder => isEntry(o) && o.id === a.id)
    const drop = (): void => { if (old !== undefined) this.remove(old) }
    const { size } = this
    const raw = kind === 'entry' && market && old?.bar === rt.bar
    if (least === 0 && (kind === 'order' || raw || size * side >= 0)) {
      drop()
      return
    }

    let funds: EntryOrder['funds'] = null
    const ratio = this.ratio(side)
    if (kind === 'entry' && ratio > 0) {
      const equity = this.equityNow
      const held = size * side > 0 ? Math.abs(size) : 0
      if (held > 0) funds = { equity, margin: held * price * this.unit * ratio, held }
      if (least > 0 && !canPlace(equity, least, held, price, market ? ticks.beyond(price, slip) : price, this.unit, ratio, ticks)) {
        // What it would have closed is still closed.
        if (!market || size * side >= 0) return
        qty = 0
      }
    }

    let unflipped = raw
    if (kind === 'entry' && !raw && (qty > 0 || least === 0)) {
      const expected = this.expectedSize()
      if (expected * side > 0) {
        if (settings.pyramiding <= this.expectedTrades()) {
          drop()
          return
        }
        if (market && size * side < 0) unflipped = true
      } else if (!market) {
        qty = lots.add(qty, Math.abs(expected))
      }
    }

    const order: EntryOrder = {
      ...a, ...this.fresh(), qty, kind, side, limit, stop, market, oca, ocaType: oca === '' ? 'none' : ocaType, from: null, raw: unflipped, funds
    }
    if (old !== undefined) {
      const keeps = same(old.limit, limit) && same(old.stop, stop)
      order.armed = keeps && old.armed
      if (keeps && old.qty === qty && old.side === side) order.places = { ...old.places, issued: order.places.issued }
    }
    this.queue(order, old, old !== undefined && old.market === market && (!market || (old.kind === kind && old.bar === rt.bar && old.qty === qty && old.side === side)))
  }

  /** What every new order starts with. */
  private fresh (): Pick<Order, 'bar' | 'call' | 'places' | 'armed' | 'gone' | 'locked' | 'settled' | 'detached'> {
    const place = ++this.b.place
    return {
      bar: this.rt.bar, call: ++this.b.call, places: { issued: place, limit: place, stop: place, trail: place, base: place },
      armed: false, gone: false, locked: false, settled: false, detached: false
    }
  }

  private queue (order: Order, old: Order | undefined, inPlace: boolean): void {
    if (old === undefined) {
      this.orders.push(order)
    } else if (inPlace) {
      old.gone = true
      this.orders[this.orders.indexOf(old)] = order
    } else {
      this.remove(old)
      this.orders.push(order)
    }
  }

  /** Size of the position after the market orders that are waiting. */
  private expectedSize (): number {
    const { lots } = this
    let { size } = this
    for (const o of this.orders) {
      if (!o.market) continue
      if (o.kind === 'close') size = size * o.side < 0 ? size + o.side * Math.min(o.qty, Math.abs(size)) : size
      else if (o.kind === 'order' || size * o.side >= 0) size = lots.add(size, o.side * o.qty)
      else size = o.side * o.qty
    }
    return size
  }

  /** Entries still open after the market orders that are waiting to close some. */
  private expectedTrades (): number {
    const side = sideOf(this.size)
    const left = new Map(this.entries.map(l => [l, l.left]))
    for (const o of this.orders) {
      if (!o.market || !(o.kind === 'close' || (o.kind === 'order' && o.side !== side))) continue
      let { qty } = o
      for (const [l, open] of left) {
        if (o.kind === 'close' && o.from !== null && l.id !== o.from) continue
        const cut = Math.min(open, qty)
        left.set(l, open - cut)
        qty -= cut
      }
    }
    return Array.from(left.values()).filter(open => this.lots.whole(open) > 0).length
  }

  // --- closing from the script ---------------------------------------------

  /** `strategy.close` and `strategy.close_all`. `site` tells calls at different places in the script apart. */
  close (from: string | null, a: OrderArgs, qtyPercent: number, immediately: boolean, site: number): void {
    const { size, lots } = this
    if (size === 0) return
    let qty = Math.abs(size)
    const meant = from === null ? [] : this.entries.filter(l => l.id === from)
    const slot = this.settings.closeById && from !== null ? 0 : site
    const old = this.orders.find((o): o is CloseOrder => isClose(o) && o.from === from && o.site === slot)
    if (from !== null) {
      const open = meant.reduce((sum, l) => lots.add(sum, l.left), 0)
      const given = Math.abs(a.qty)
      if (lots.given(given) > 0) {
        qty = given < open ? lots.given(given) : lots.whole(open)
      } else if (!isNa(qtyPercent)) {
        const part = qtyPercent * 0.01
        const all = meant.reduce((sum, l) => lots.add(sum, l.qty), 0)
        qty = lots.percentage(this.settings.closeRule === 'ANY' ? Math.min(all * part, open) : open * part, open)
      } else {
        qty = lots.whole(open)
      }
      if (this.settings.closeById && old !== undefined && old.bar === this.rt.bar) qty = Math.min(qty, lots.whole(open - old.qty))
      if (!(qty > 0)) return
    }
    const order: CloseOrder = {
      ...a, ...this.fresh(), qty, kind: 'close', side: -sideOf(size) as Side, limit: NA, stop: NA, market: true, oca: '', ocaType: 'none', from,
      site: slot, group: meant.length > 1 ? meant.map(l => l.seq) : null, outlived: false, immediately, trade: null
    }
    this.queue(order, old, old?.bar === order.bar && old.qty === order.qty && old.side === order.side)
  }

  /** `strategy.exit`. Without an open or a waiting entry to exit from, it does nothing. */
  exit (a: ExitArgs): void {
    if (a.qty < 0) return
    const { from } = a
    const waiting = this.orders.filter(isEntry)
    const list = from !== null ? this.named : this.unnamed
    const at = list.findIndex(c => c.args.id === a.id && c.args.from === from)
    const lots = from !== null ? this.entries.filter(l => l.id === from) : this.byId()
    if (lots.length === 0 && !waiting.some(o => from === null || o.id === from)) return
    const call: ExitCall = { no: at >= 0 ? list[at].no : ++this.b.rank, args: a }
    if (at >= 0) list[at] = call
    else list.push(call)
    for (const lot of lots) {
      lot.stated = ++this.b.call
      if (this.issue(a, lot, false)) this.deal(lot)
    }
  }

  cancel (id: string | null): void {
    if (id === null) {
      this.clear()
      return
    }
    const mine = this.legs.filter(l => l.id === id && l.state !== 'spent')
    this.named = this.named.filter(c => c.args.id !== id)
    this.unnamed = this.unnamed.filter(c => c.args.id !== id)
    this.dropLegs(l => mine.includes(l))
    for (const lot of this.byId()) if (mine.some(l => l.lot === lot.seq)) this.deal(lot)
    const order = this.orders.find(o => isEntry(o) && o.id === id)
    if (order === undefined) return
    this.remove(order)
    if (order.ocaType === 'cancel') this.cancelGroup(order)
  }

  private clear (): void {
    for (const o of [...this.orders, ...this.legs]) o.gone = true
    this.orders = []
    this.legs = []
    this.named = []
    this.unnamed = []
  }

  private remove (o: Order): void {
    o.gone = true
    if (isLeg(o)) this.legs = this.legs.filter(l => l !== o)
    else this.orders = this.orders.filter(x => x !== o)
  }

  /** The open lots in the order in which exits without an entry go through them: that of a hash map of the ids. */
  private byId (): Lot[] {
    const ids = [...new Set(this.entries.map(l => l.id))]
    if (ids.length < 2) return this.entries.slice()
    let buckets = 16
    while (ids.length > buckets * 0.75) buckets *= 2
    const bucket = (id: string): number => {
      let hash = 0
      for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0
      return (hash ^ (hash >>> 16)) & (buckets - 1)
    }
    const sorted = ids.map(id => ({ id, at: bucket(id) })).sort((a, b) => a.at - b.at)
    return sorted.flatMap(({ id }) => this.entries.filter(l => l.id === id))
  }

  // --- exits ---------------------------------------------------------------

  /** Part of a lot for one exit, of what others have left of it. */
  private shareOf ({ qty, qtyPercent }: ExitArgs, all: number, left: number): number {
    const { lots } = this
    if (!isNa(qty)) {
      const given = lots.given(qty)
      return given > 0 && qty < left ? given : lots.whole(left)
    }
    return isNa(qtyPercent) ? lots.whole(left) : lots.percentage(Math.min(all * (qtyPercent * 0.01), left), left)
  }

  /** Put an exit on a lot, or change it. Returns whether others get another share because of that. */
  private issue (args: ExitArgs, lot: Lot, born: boolean): boolean {
    const { lots, ticks } = this
    const mine = this.legs.filter(l => l.lot === lot.seq)
    const old = mine.find(l => l.id === args.id)
    if (old?.state === 'spent') {
      old.args = args
      return false
    }
    const rank = old?.rank ?? ++this.b.rank
    const left = mine.reduce((sum, l) => l.rank < rank && l.state !== 'spent' ? lots.add(sum, -l.share) : sum, lot.left)
    const share = this.shareOf(args, lot.qty, Math.max(0, left))
    const changed = share !== (old?.share ?? 0) || mine.some(l => l.withdrawn)

    const { side } = lot
    const at = (distance: number, sign: number, round: number): number => isNa(distance) ? NA : ticks.toward(lot.price + sign * side * distance * ticks.size, round * side as Side)
    const on = (price: number, round: number): number => isNa(price) ? NA : ticks.toward(price, round * side as Side)
    // v6 takes whichever level comes first; before that, prices went before distances.
    const pick = (price: number, other: number, high: boolean): number =>
      isNa(price) ? other : isNa(other) || this.rt.version < 6 ? price : high === side > 0 ? Math.max(price, other) : Math.min(price, other)
    const leg: Leg = {
      ...args, ...this.fresh(), qty: share, kind: 'exit', side: -side as Side, from: lot.id, args, lot: lot.seq, market: false,
      limit: pick(on(args.limit, 1), at(args.profit, 1, 1), false),
      stop: pick(on(args.stop, -1), at(args.loss, -1, -1), true),
      activation: pick(on(args.trailPrice, 1), at(args.trailPoints, 1, 1), false),
      offset: isNa(args.trailOffset) ? 0 : Math.max(0, Math.trunc(args.trailOffset)),
      trail: NA, ocaType: args.oca === '' ? 'none' : 'reduce', rank, share, state: share > 0 ? 'live' : 'idle', withdrawn: false
    }
    if (old?.state === 'live' && leg.state === 'live') this.carryOver(old, leg)
    if (old === undefined) {
      this.legs.push(leg)
    } else {
      old.gone = true
      this.legs[this.legs.indexOf(old)] = leg
    }
    if (!born && leg.state === 'live') this.follow(leg, this.n.price, this.n.raw)
    return changed
  }

  /** An exit that is given again keeps its places in the queue, and its trailing stop, as far as it did not change. */
  private carryOver (old: Leg, leg: Leg): void {
    const { ticks } = this
    const [a, b] = [old.args, leg.args]
    const sameTrail = isNa(b.trailPoints) ? isNa(a.trailPoints) && same(a.trailPrice, b.trailPrice) : a.trailPoints === b.trailPoints
    if (sameTrail) leg.trail = isNa(old.trail) ? NA : ticks.nearest(old.trail - leg.side * (old.offset - leg.offset) * ticks.size)
    if (old.qty !== leg.qty) return
    const round = (p: number): number => ticks.nearest(p)
    if (same(round(a.limit), round(b.limit)) && same(a.profit, b.profit)) leg.places.limit = old.places.limit
    if (same(round(a.stop), round(b.stop)) && same(a.loss, b.loss)) leg.places.stop = old.places.stop
    if (sameTrail && old.offset === leg.offset) {
      leg.places.trail = old.places.trail
      leg.places.base = old.places.base
    }
  }

  /** A new lot gets the exits that were waiting for it, those for its id first. */
  private cover (lot: Lot): void {
    const named = this.named.filter(c => c.args.from === lot.id).sort((a, b) => a.no - b.no)
    const others = this.unnamed.filter(c => !named.some(n => n.args.id === c.args.id))
    for (const c of [...named, ...others]) this.issue(c.args, lot, true)
  }

  /** Divide a lot among its exits again. With `anew`, those that keep their share lose their place. */
  private deal (lot: Lot, anew = false): void {
    const { lots } = this
    let { left } = lot
    for (const leg of this.legs.filter(l => l.lot === lot.seq && l.state !== 'spent').sort((a, b) => a.rank - b.rank)) {
      const share = this.shareOf(leg.args, lot.qty, left)
      left = Math.max(0, lots.add(left, -share))
      if (share === leg.share && !leg.withdrawn) {
        if (anew && leg.state === 'live' && !leg.locked) this.requeue(leg)
      } else if (leg.state === 'idle') {
        leg.share = share
        if (share > 0) this.revive(leg)
      } else if (!leg.locked) {
        leg.share = share
        if (share <= 0) {
          leg.state = 'idle'
        } else if (leg.qty !== share) {
          leg.qty = share
          this.requeue(leg)
        }
      }
    }
  }

  private revive (leg: Leg): void {
    if (!leg.withdrawn) leg.trail = NA
    leg.state = 'live'
    leg.withdrawn = false
    leg.qty = leg.share
    leg.bar = this.rt.bar
    this.requeue(leg)
  }

  private requeue (o: Order): void {
    // A stop that moves on this stretch gets a new place anyway.
    if (isLeg(o) && this.ahead !== null && this.trailAt(o, this.ahead.at, this.ahead.raw) !== null) return
    o.places.limit = o.places.stop = o.places.trail = ++this.b.place
  }

  private dropLegs (which: (leg: Leg) => boolean): void {
    this.legs = this.legs.filter(leg => {
      if (!which(leg)) return true
      leg.gone = true
      return false
    })
  }

  /** Where the trailing stop of an exit moves when the price is at `price`, or null if it stays. */
  private trailAt (leg: Leg, price: number, raw: number): number | null {
    const { ticks } = this
    const side = -leg.side
    const { activation, trail } = leg
    if (isNa(activation) || (isNa(trail) && (price - activation) * side < 0)) return null
    let best = ticks.toward(raw, leg.side)
    if (isNa(trail)) best = side > 0 ? Math.max(best, activation) : Math.min(best, activation)
    const stop = ticks.nearest(best - side * leg.offset * ticks.size)
    return !isNa(trail) && (stop - trail) * side <= 0 ? null : stop
  }

  private follow (leg: Leg, price: number, raw: number): boolean {
    const stop = this.trailAt(leg, price, raw)
    if (stop !== null) leg.trail = stop
    return stop !== null
  }

  /** Trailing stops follow the price to a point. */
  private trailTo ({ at, raw }: Point): void {
    const moved = this.legs.filter(l => !l.detached && (l.state === 'live' || l.withdrawn) && this.follow(l, at, raw))
    for (const leg of moved.sort((a, b) => a.places.base - b.places.base)) {
      if (leg.withdrawn) this.revive(leg)
      leg.places.trail = ++this.b.place
    }
  }

  // --- the bar -------------------------------------------------------------

  /** Fill orders along the current bar and run the script. `ticking` goes on with a bar that was seen forming. */
  bar (ticking: boolean): void {
    const { rt, b } = this
    const i = rt.bar
    const { quotes } = this
    const goesOn = ticking && b.bar === i
    if (!goesOn) {
      b.fillOfBar = 0
      b.follow = 0
    }
    const path = goesOn ? this.news(i) : this.path(i)
    if (!goesOn) Object.assign(b, { bar: i, open: path[0].at })
    b.high = this.ticks.seen(quotes.high[i])
    b.low = this.ticks.seen(quotes.low[i])
    if (rt.tradingDay() !== b.day) this.newDay(path[0])
    if (!goesOn) b.refused = b.refused?.bar === i - 1 ? b.refused : null

    this.walk(path, 0, goesOn)
  }

  /** `strategy()` ran for the first time, on the first bar. */
  begin (): void {
    if (!this.onEveryPoint) {
      this.endBar()
      return
    }
    const { rt, ticks, quotes } = this
    const { bar } = rt
    rt.bars.complete()
    const path = this.path(bar)
    Object.assign(this.b, { bar, open: path[0].at, high: ticks.seen(quotes.high[bar]), low: ticks.seen(quotes.low[bar]) })
    this.mark(path[0].raw)
    this.jump(path[0])
    this.walk(path, 1, false)
  }

  /** Does the script run on every point that the price is taken to pass in a finished bar? */
  private get onEveryPoint (): boolean { return this.settings.calcOnEveryHistoryTick && !this.rt.isForming }

  /** Let the script see the bar as it was at a point of its path. */
  private show (path: Point[], k: number): void {
    const { rt, quotes } = this
    // Bars of another chart type are not made of these prices.
    if (quotes !== rt.bars) return
    const seen = path.slice(0, k + 1).map(p => p.raw)
    quotes.rewind(rt.bar, Math.max(...seen), Math.min(...seen), path[k].raw, path[k].volume)
  }

  /**
   * Follow the path of a bar from one of its points on. A script that runs on every point sees the bar grow.
   * One that runs after a fill sees the whole bar each time, as on TradingView.
   */
  private walk (path: Point[], start: number, goesOn: boolean): void {
    const { rt, b, settings, onEveryPoint } = this
    let ran = start
    let { filled } = b
    for (let k = start; k < path.length; k++) {
      const point = path[k]
      if (point.jump) this.jump(point)
      else this.slide(point, k === 1)
      if (k === path.length - 1 || goesOn || !(onEveryPoint || (settings.calcOnOrderFills && b.filled !== filled))) continue
      filled = b.filled
      this.mark(point.raw)
      if (onEveryPoint) this.show(path, k)
      this.run(ran++ === 0)
      rt.bars.complete()
      // What the script ordered meets this price at once.
      this.jump(point)
    }
    this.finish()
    this.mark(this.quotes.close[rt.bar])
    if (goesOn) rt.execute()
    else this.run(ran === 0)
    this.endBar()
  }

  private run (first: boolean): void {
    if (first) this.rt.execute()
    else this.rt.executeAgain()
  }

  /** The script ran on the close of the bar: fill what may fill there, and take stock. */
  endBar (): void {
    const { rt, b, ticks, quotes } = this
    const i = rt.bar
    if (b.bar !== i) Object.assign(b, { bar: i, open: ticks.seen(quotes.open[i]), high: ticks.seen(quotes.high[i]), low: ticks.seen(quotes.low[i]) })
    const { price, raw } = this.n
    this.at = price
    for (const o of this.orders.filter((x): x is CloseOrder => isClose(x) && x.immediately)) {
      if (this.size !== 0) this.fill(o, this.slipped(price, o.side), null)
      this.remove(o)
    }
    this.checkMargin(price, true)
    // While a bar forms, its last price is only the close for scripts that wait for it.
    if (this.settings.processOrdersOnClose && !(this.onTicks && rt.isForming)) {
      this.settle(price, raw, this.orders.filter(o => o.market && o.bar === i), 'close')
      this.echo(price)
      this.stopDrawdown(price)
    }
    this.equity[i] = this.equityNow
  }

  private path (i: number): Point[] {
    const inside = this.settings.barMagnifier ? this.inside() : null
    const { open, high, low, close, volume } = this.quotes
    const list = inside !== null && inside.length > 0 ? inside : [[open[i], high[i], low[i], close[i], volume[i]]]
    let traded = 0
    return list.flatMap(([o, h, l, c, v]) => this.pathOf(o, h, l, c, v, (traded += v) - v))
  }

  /** What is new on a bar that was seen before. */
  private news (i: number): Point[] {
    const { high, low, close } = this.quotes
    const { ticks, b } = this
    const c = close[i]
    return this.pathOf(c, ticks.seen(high[i]) > b.high ? high[i] : c, ticks.seen(low[i]) < b.low ? low[i] : c, c)
  }

  /** The path the price is taken to follow inside a bar. */
  private pathOf (o: number, h: number, l: number, c: number, volume = 0, before = 0): Point[] {
    const way = h - o < o - l ? [o, h, l, c] : [o, l, h, c]
    return way.map((raw, node) => ({ at: this.ticks.seen(raw), raw, node, volume: before + volume * (node + 1) / 4, jump: node === 0 }))
  }

  // --- moving the price ----------------------------------------------------

  /** The price is at a point all of a sudden. */
  private jump (point: Point): void {
    const { b } = this
    const { at } = point
    this.at = at
    b.startSize = this.size
    b.startEquity = this.equityNow
    if (this.orders.length > 0 || this.legs.length > 0) this.settle(at, point.raw, this.orders.filter(o => o.market), 'jump')
    const { refused } = b
    b.refused = null
    if (refused !== null && refused.bar === this.rt.bar - 1 && this.size < 0) {
      const price = this.slipped(at, 1)
      if (!isShort(refused.equity, refused.left * price * this.unit * this.ratio(-1), this.ticks.size)) this.callMargin(refused.qty, at, price)
    }
    this.mark(point.raw)
    this.checkMargin(at, true)
    if (this.legs.length > 0) {
      this.trailTo(point)
      // A stop without any distance is at the price now.
      if (this.legs.some(l => l.state === 'live' && !l.detached && l.trail === at)) this.settle(at, point.raw, [], 'jump')
    }
    this.stopDrawdown(at)
  }

  /** The price gets to a point through everything in between. */
  private slide (point: Point, first: boolean): void {
    const { b } = this
    const { at } = point
    const { filled } = b
    const from = this.n.price
    this.at = from
    if ((this.orders.length > 0 || this.legs.length > 0) && from !== at) {
      const dir = sideOf(at - from)
      this.ahead = point
      // Stops that start to follow on this stretch, and are hit at once, queue behind what waits already.
      const starting = this.legs.filter(l => l.state === 'live' && l.side !== dir && l.offset === 0 && isNa(l.trail) && (at - l.activation) * dir >= 0)
      for (const leg of starting.sort((a, b) => a.places.base - b.places.base)) leg.places.trail = ++b.place
      for (let guard = 0; guard < 10_000; guard++) {
        const level = this.next(at, dir)
        if (isNa(level)) break
        this.at = this.n.price = this.n.raw = level
        this.settle(level, level, [], 'slide', dir)
      }
      this.ahead = null
    }
    this.at = at
    this.mark(point.raw)
    if (this.legs.length > 0) this.trailTo(point)
    this.stopDrawdown(at)
    if (point.node !== 1 && point.node !== 2) return
    if (this.size * (at - from) < 0) {
      this.checkMargin(at, !first)
      this.checkDayLoss(at, this.slipped(at, -sideOf(this.size) as Side))
    } else {
      this.checkMargin(at, true, b.filled === filled ? NA : b.last)
    }
  }

  /** The next level that the price meets on its way to `to`, or na. */
  private next (to: number, dir: Side): number {
    let best = NA
    const offer = (level: number): void => {
      if (isNa(level) || (level - this.at) * dir < 0 || (to - level) * dir < 0) return
      if (isNa(best) || (best - level) * dir > 0) best = level
    }
    for (const o of this.orders) {
      if (o.market || o.detached) continue
      if (o.side !== dir) { if (isNa(o.stop) || o.armed) offer(this.limitTrigger(o)) } else if (!o.armed) offer(o.stop)
    }
    for (const l of this.legs) {
      if (l.state !== 'live' || l.detached) continue
      if (l.side !== dir) {
        offer(this.limitTrigger(l))
        // Without any distance, the stop is hit as soon as it starts to follow.
        if (l.offset === 0 && isNa(l.trail)) offer(l.activation)
      } else {
        offer(l.stop)
        offer(l.trail)
      }
    }
    return best
  }

  /** Price at which a limit order fills. */
  private limitTrigger (o: Order): number {
    const { limitTicks } = this.settings
    return limitTicks === 0 || isNa(o.limit) ? o.limit : this.ticks.nearest(o.limit - o.side * limitTicks * this.ticks.size)
  }

  /** Is a level of the order met at `price`? With a direction only if the price just came to it, otherwise also if it is beyond. */
  private met (o: Order, price: number, dir: Side | 0): Omit<Hit, 'order'> | null {
    const { side } = o
    const isStop = (level: number): boolean => !isNa(level) && (dir === 0 ? (price - level) * side >= 0 : dir === side && price === level)
    const isLimit = (level: number): boolean => !isNa(level) && (dir === 0 ? (level - price) * side >= 0 : dir !== side && price === level)
    const hit = (reason: Reason, level: number, place: Hit['place']): Omit<Hit, 'order'> => ({ reason, price, distance: Math.abs(this.at - level), level, place })
    const trigger = this.limitTrigger(o)
    if (isLeg(o)) {
      const { trail, stop, activation } = o
      if (isStop(trail) && !(isStop(stop) && (stop - trail) * side < 0)) return hit('trailing', trail, 'trail')
      if (isStop(stop)) return hit('loss', stop, 'stop')
      if (dir !== 0 && o.offset === 0 && isNa(trail) && isLimit(activation) && !(isLimit(trigger) && (trigger - activation) * side >= 0)) return hit('trailing', price, 'trail')
    } else if (!isNa(o.stop) && !o.armed) {
      if (!isStop(o.stop)) return null
      if (isNa(o.limit)) return hit('loss', o.stop, 'stop')
      // From here on it is a limit order, which may fill at the same moment.
      o.armed = true
      return (trigger - price) * side >= 0 ? hit('profit', o.limit, 'limit') : null
    }
    return isLimit(trigger) ? hit('profit', o.limit, 'limit') : null
  }

  // --- filling at one price ------------------------------------------------

  /**
   * Fill whatever fills at one price: first market orders and stops, purchases before sales, then limits.
   * Exits of entries that are filled here take part as well.
   */
  private settle (at: number, raw: number, market: Order[], how: How, dir: Side | 0 = 0): void {
    const { b } = this
    const known = new Set<Order>()
    const stops: Hit[] = []
    const limits: Hit[] = []
    const before = this.before = b.lot
    const look = (list: readonly Order[], late: boolean): void => {
      for (const o of list) {
        if (known.has(o) || o.market || o.detached || (isLeg(o) && o.state !== 'live') || (how === 'close' && o.bar !== this.rt.bar)) continue
        const born = isLeg(o) && o.lot > before
        // Inside a bar, they start from the price of the entry, with the ticks it lost.
        const price = born && dir !== 0 ? this.ticks.nearest(this.entry(o.lot)!.price) : at
        if (born) this.follow(o, price, dir === 0 ? raw : price)
        const met = this.met(o, price, born ? 0 : dir)
        if (met === null) continue
        known.add(o)
        // A stop that starts to follow right where it is waits its turn like a limit order.
        const isStop = met.reason !== 'profit' && (dir === 0 || born || o.side === dir)
        ;(isStop ? stops : limits).push({ ...met, order: o })
        if (late && isStop) this.lock(o)
      }
    }
    look(this.orders, false)
    look(this.legs, false)
    if (market.length === 0 && stops.length === 0 && limits.length === 0) {
      this.before = Infinity
      return
    }
    const plan = this.planFor()
    if (market.length > 0) this.settleMarket(market, plan, at, how)

    const waiting = this.waiting
    for (const { order } of stops) waiting.add(order)
    const carried = stops.map(h => h.order).filter(isLeg)
    /** Exits given after a market order close what that one leaves of the position. */
    const shielded = new Set<Leg>()
    let orders = market
    let { filled } = b
    const gather = (): void => {
      if (b.filled === filled) return
      filled = b.filled
      look(this.legs, true)
      for (const { order } of stops) waiting.add(order)
    }
    const take = (hits: Hit[]): void => {
      while (hits.length > 0) {
        const hit = hits.reduce((first, h) => (h.distance - first.distance || h.level - first.level || h.order.places[h.place] - first.order.places[first.place]) < 0 ? h : first)
        hits.splice(hits.indexOf(hit), 1)
        waiting.delete(hit.order)
        this.takeHit(hit, plan, how, dir)
      }
    }
    for (;;) {
      for (const side of [1, -1] as const) {
        const legs = carried.filter(l => l.side === side && !l.detached)
        for (const o of orders) {
          if (o.side !== side || o.gone || o.detached) continue
          if (legs.length > 0) this.fillBefore(legs, o, this.slipped(at, side), shielded)
          else this.fill(o, this.slipped(at, side), null)
        }
        if (orders.length > 0 || carried.length > 0) for (const leg of legs) if (!leg.gone) this.lock(leg, shielded.has(leg))
        const mine = stops.filter(h => h.order.side === side)
        for (const h of mine) stops.splice(stops.indexOf(h), 1)
        take(mine)
        gather()
      }
      orders = []
      carried.length = 0
      if (stops.length > 0) continue
      if (limits.length === 0) break
      take(limits.splice(0))
      gather()
    }
    waiting.clear()
    this.before = Infinity
    for (const leg of this.legs) leg.locked = false
    this.dropLegs(l => this.entry(l.lot) === undefined)
  }

  /** Stop orders of the same moment that are still to be filled: others do not reduce them. */
  private readonly waiting = new Set<Order>()

  private takeHit ({ order: o, reason, price, level }: Hit, plan: Plan, how: How, dir: Side | 0): void {
    if (o.gone || o.detached || (isLeg(o) && o.state !== 'live')) return
    const at = reason !== 'profit' ? this.slipped(price, o.side) : dir !== 0 && price === this.limitTrigger(o) ? level : price
    if (o.kind === 'entry' && how !== 'slide') {
      this.followPosition(plan)
      if (this.refuses(o as EntryOrder, at, plan, how)) return
    }
    const { filled } = this.b
    this.fill(o, at, reason)
    if (this.b.filled !== filled && isLeg(o)) plan.closed = true
  }

  /** Keep the quantity of an exit that is about to fill. `rest` caps it by the position instead of its entry. */
  private lock (o: Order, rest = false): void {
    if (!isLeg(o)) return
    const open = rest ? Math.max(0, -o.side * this.size) : this.entry(o.lot)?.left ?? Math.abs(this.size)
    if (open === 0 && rest) {
      this.remove(o)
      return
    }
    o.locked = true
    o.qty = Math.min(o.qty, open)
  }

  /** Fill a market order before the stops that wait for it. It takes nothing from those given after it. */
  private fillBefore (legs: Leg[], o: Order, price: number, shielded: Set<Leg>): void {
    const later = legs.filter(l => l.places.issued > o.places.issued && !l.gone && !l.locked)
    for (const leg of later) leg.locked = true
    const { filled } = this.b
    this.fill(o, price, null)
    for (const leg of later) leg.locked = false
    if (this.b.filled === filled) return
    for (const leg of later.sort((a, b) => a.places.issued - b.places.issued)) {
      shielded.add(leg)
      if (leg.places.stop < o.places.issued && leg.qty > (this.entry(leg.lot)?.left ?? 0)) this.requeue(leg)
    }
  }

  private slipped (price: number, side: Side): number { return price + side * this.settings.slippage * this.ticks.size }
  private entry (seq: number): Lot | undefined { return this.entries.find(l => l.seq === seq) }

  // --- planning market orders ----------------------------------------------

  private planFor (): Plan {
    const { size, equityNow } = this
    return {
      size, equity: equityNow, lots: this.entries.map(({ seq, id, left }) => ({ seq, id, left })), startSize: size, startEquity: equityNow,
      closed: false, entered: 0, gone: new Set(), wasFlat: size === 0, marked: false
    }
  }

  private followPosition (plan: Plan): void {
    plan.size = this.size
    plan.equity = this.equityNow
    plan.lots = this.entries.map(({ seq, id, left }) => ({ seq, id, left }))
  }

  /** Decide in the order of the script how much each market order trades. They fill in another one. */
  private settleMarket (market: Order[], plan: Plan, at: number, how: How): void {
    const { lots } = this
    const bothSides = market.some(o => o.side !== market[0].side)
    for (const o of market) {
      if (o.gone || o.detached) continue
      const price = this.slipped(at, o.side)
      if (isClose(o)) {
        if (!this.planClose(o, plan)) {
          this.remove(o)
          continue
        }
        o.locked = bothSides
      } else if (isEntry(o)) {
        if (this.dayIsFull) {
          this.remove(o)
          continue
        }
        if (o.kind === 'entry') {
          const full = plan.size * o.side > 0 && this.settings.pyramiding <= plan.lots.length
          if (plan.size * o.side < 0 && !o.raw) o.qty = lots.add(o.qty, Math.abs(plan.size))
          if (full || o.qty === 0) {
            this.remove(o)
            continue
          }
          if (this.refuses(o, price, plan, how)) continue
        }
        if (!this.admits(o, price, plan.size, plan.equity, plan.startSize, plan.startEquity)) {
          this.remove(o)
          continue
        }
        const size = lots.add(plan.size, o.side * o.qty)
        if (plan.size * size < 0 && !this.allows(sideOf(size))) o.qty = Math.abs(plan.size)
      }
      o.settled = true
      this.planFill(o, price, at, plan)
    }
  }

  /** Does a closing order still have something to close? */
  private planClose (o: CloseOrder, plan: Plan): boolean {
    const { group } = o
    if (group !== null && !plan.lots.some(l => group.includes(l.seq))) {
      if (plan.lots.length < group.length) return false
      o.outlived = true
    } else {
      o.outlived = o.from === null ? plan.wasFlat : plan.gone.has(o.from)
    }
    if (plan.size * o.side >= 0) return false
    o.qty = Math.min(o.qty, Math.abs(plan.size))
    planCut(plan, o.qty, this.lots, o.outlived ? null : o.from)
    return true
  }

  private planFill (o: Order, price: number, base: number, plan: Plan): void {
    const { settings, unit, lots } = this
    if (!plan.marked) {
      plan.marked = true
      if (this.size !== 0) plan.equity += this.size * (base - this.averagePrice) * unit - this.openProfit
    }
    plan.equity -= o.qty * Math.abs(price - base) * unit
    const { commissionType: type, commissionValue: fee } = settings
    plan.equity -= fee * (type === 'cash_per_order' ? 1 : type === 'percent' ? o.qty * price * unit * 0.01 : o.qty)
    const held = plan.size
    plan.size = lots.whole(lots.add(held, o.side * o.qty))
    if (isClose(o)) {
      plan.closed = true
    } else {
      if (o.kind === 'entry') plan.entered = o.side
      if (held * o.side < 0) planCut(plan, o.qty, lots, null)
      if (plan.size * o.side > 0) {
        plan.lots.push({ seq: -1, id: o.id, left: held * o.side < 0 ? Math.abs(plan.size) : o.qty })
        plan.gone.delete(o.id)
      }
    }
    if (held * plan.size <= 0) plan.wasFlat = true
  }

  // --- may an order fill? --------------------------------------------------

  private allows (side: Side): boolean { return this.risk.direction === 0 || this.risk.direction === side }
  private get dayIsFull (): boolean { return this.b.dayFills >= this.risk.maxDayFills }

  /** Apply the rules for size, direction and, for `strategy.order`, margin. */
  private admits (o: EntryOrder, price: number, held: number, equity: number, startSize: number, startEquity: number): boolean {
    const { maxSize } = this.risk
    const size = held + o.side * o.qty
    if (Math.abs(size) > maxSize) {
      o.qty = this.lots.whole(maxSize - Math.abs(held))
      if (o.qty <= 0) return false
    }
    if (held === 0 && !this.allows(o.side)) return false
    if (o.kind !== 'order' || size === 0 || (held * size > 0 && Math.abs(size) <= Math.abs(held))) return true
    return !this.exceeds(o, price, held, equity) || (held !== startSize && !this.exceeds(o, price, startSize, startEquity))
  }

  /** Would the position after an order be larger than the account can cover? */
  private exceeds (o: EntryOrder, price: number, held: number, equity: number): boolean {
    const ratio = this.ratio(o.side)
    const qty = Math.abs(held + o.side * o.qty)
    if (ratio === 0 || qty === 0) return false
    let margin = qty * price * this.unit * ratio
    if (o.funds !== null && held === this.size && held * o.side === o.funds.held) {
      equity = o.funds.equity
      margin = o.funds.margin + o.qty * price * this.unit * ratio
    }
    return isShort(equity, margin, this.ticks.size)
  }

  /** Drop an entry that the account cannot pay for at the price it would fill for. */
  private refuses (o: EntryOrder, price: number, plan: Plan, how: How): boolean {
    const { size, startSize } = plan
    const opened = how === 'jump' && size * plan.entered > 0 && o.side === -plan.entered
    // Reversing what was opened at the same moment takes the margin of both.
    const both = opened
      ? (Math.abs(size) * this.ratio(-o.side as Side) + Math.abs(size + o.side * o.qty) * this.ratio(o.side)) * price * this.unit
      : 0
    if (!(both - plan.equity > Math.abs(plan.equity) * 1e-11)) {
      if (!this.exceeds(o, price, size, plan.equity)) return false
      if (how === 'jump' && ((plan.closed && o.side * startSize < 0) || (size !== startSize && !this.exceeds(o, price, startSize, plan.startEquity)))) return false
    }
    this.remove(o)
    if (how !== 'jump' || size * o.side >= 0) return true
    // Orders that would have closed the position along with it go as well, and its exits stop working.
    for (const c of this.orders.slice()) {
      if (isClose(c) && c.bar === o.bar && c.side === o.side && (c.from === null || plan.lots.some(l => l.id === c.from))) this.remove(c)
    }
    if (!opened) for (const leg of this.legs) leg.detached = true
    return true
  }

  // --- filling -------------------------------------------------------------

  private fill (o: Order, price: number, reason: Reason | null): void {
    if (isEntry(o) && (this.dayIsFull || (!o.settled && !this.admits(o, price, this.size, this.equityNow, this.b.startSize, this.b.startEquity)))) {
      this.remove(o)
      return
    }
    const { closed } = this
    const count = closed.length
    this.execute(o, price, reason)
    if (closed.length > count && !isNa(this.risk.maxDrawdown) && !this.halted && this.lost(this.risk.maxDrawdown, this.risk.maxDrawdownPercent, this.peak, this.equityAt(this.b.last))) this.b.drawn = true
    if (this.dayIsFull && this.size !== 0) {
      const gained = isEntry(o) ? this.size > 0 && price > this.b.open ? this.b.high : this.size < 0 && price < this.b.open ? this.b.low : price : price
      this.closeAll(gained, 'Max number of filled orders in one day')
    }
  }

  /** Book an order: what it closes, then what it opens. */
  private execute (o: Order, at: number, reason: Reason | null, counts = true): void {
    const { lots, n, b } = this
    const price = this.ticks.booked(at)
    const before = this.size
    let against = before * o.side < 0 ? Math.min(o.qty, Math.abs(before)) : 0
    let opened = lots.whole(lots.add(o.qty, -against))
    if (isEntry(o)) {
      if (against > 0 && !o.settled && !this.allows(o.side)) opened = 0
    } else if (!o.locked) {
      opened = 0
    }
    if (against + opened === 0) {
      this.remove(o)
      return
    }
    n.price = this.at
    n.raw = this.at
    b.filled++
    b.last = price
    const args = isLeg(o) ? o.args : null
    const comment = (args === null || reason === null ? '' : reason === 'profit' ? args.commentProfit : reason === 'loss' ? args.commentLoss : args.commentTrailing) || o.comment
    const message = (args === null || reason === null ? '' : reason === 'profit' ? args.alertProfit : reason === 'loss' ? args.alertLoss : args.alertTrailing) || o.alertMessage
    const oca = isPriced(o) ? o.ocaType : 'none'
    const fee = this.feeFor(price, opened > 0 && against > 0 ? lots.add(against, opened) : 0)

    if (against > 0) {
      if (oca === 'reduce') this.reduceGroup(o, against)
      against = this.closeTrades(o, against, price, fee, comment)
      this.cutLots(o, against)
      if (this.size === 0) {
        this.unnamed = []
        this.echoes = []
      }
    }
    if (isLeg(o) && opened === 0 && this.entry(o.lot) !== undefined) o.state = 'spent'
    else this.remove(o)
    if (opened > 0) {
      const id = o.id
      this.open(++b.lot, id, comment, o.side, opened, price, fee.add(opened))
      const lot: Lot = { seq: b.lot, id, side: o.side, price, qty: opened, left: opened, stated: 0 }
      this.entries.push(lot)
      this.cover(lot)
    }
    if (this.size === 0) {
      this.entries = []
      this.dropLegs(l => !l.locked)
    }
    if (counts) b.dayFills++
    if (oca === 'cancel') this.cancelGroup(o)
    else if (oca === 'reduce' && opened > 0) this.reduceGroup(o, opened)
    this.announce(o, against + opened, price, comment !== '' ? comment : o.id, message)
  }

  /** Close trades: the oldest ones first, or with the rule 'ANY' those of the entry. */
  private closeTrades (o: Order, qty: number, price: number, fee: ReturnType<Broker['feeFor']>, comment: string): number {
    const { lots } = this
    const id = this.settings.closeRule === 'ANY' && (isLeg(o) || (isClose(o) && !o.outlived)) ? o.from : null
    const trade = isClose(o) ? o.trade : null
    const cuts: Array<[Trade, number]> = []
    let rest = qty
    for (const t of this.trades) {
      if (rest <= 0) break
      if ((id !== null && t.entryId !== id) || (trade !== null && t !== trade)) continue
      const cut = Math.min(rest, t.qty)
      cuts.push([t, cut])
      rest = lots.whole(lots.add(rest, -cut))
    }
    this.book(cuts, price, fee, o.id, comment)
    return lots.add(qty, -rest)
  }

  /** Take what was closed from the lots, and give their exits new shares. */
  private cutLots (o: Order, qty: number): void {
    const { lots } = this
    const own = isLeg(o) ? this.entry(o.lot) : undefined
    if (own !== undefined) {
      this.cutLot(own, qty)
      return
    }
    const trade = isClose(o) ? o.trade : null
    const id = trade !== null ? trade.entryId : isClose(o) && o.outlived ? null : o.from
    const list = this.entries.filter(l => id === null || l.id === id)
    if (trade !== null) list.sort((a, b) => Number(b.seq === trade.lot) - Number(a.seq === trade.lot))
    const untouched = new Set(list)
    let rest = qty
    for (const lot of list) {
      if (rest <= 0) break
      const cut = Math.min(rest, lot.left)
      rest = lots.whole(lots.add(rest, -cut))
      untouched.delete(lot)
      this.cutLot(lot, cut)
      if (lot.left > 0) this.deal(lot, !(o.market && lot.stated > o.call))
    }
    if (isClose(o) && id !== null && trade === null) this.withdraw(untouched, o.call)
  }

  private cutLot (lot: Lot, qty: number): void {
    lot.left = this.lots.whole(this.lots.add(lot.left, -qty))
    if (lot.left > 0) return
    this.entries = this.entries.filter(l => l !== lot)
    // Exits for this entry do not wait for another one with its id.
    this.named = this.named.filter(c => c.args.from !== lot.id)
    this.dropLegs(l => l.lot === lot.seq && !l.locked)
  }

  /** Exits of lots that an order passed over do not work until something brings them back. */
  private withdraw (lots: Set<Lot>, call: number): void {
    for (const leg of this.legs) {
      const lot = this.entry(leg.lot)
      if (lot === undefined || !lots.has(lot) || lot.seq > this.before || lot.stated > call || leg.state !== 'live' || leg.locked) continue
      leg.state = 'idle'
      leg.withdrawn = true
    }
  }

  private cancelGroup (o: Order): void {
    for (const other of this.orders.slice()) if (other !== o && other.oca === o.oca && other.ocaType === 'cancel') this.remove(other)
  }

  private reduceGroup (o: Order, qty: number): void {
    const { lots } = this
    for (const other of [...this.orders, ...this.legs]) {
      if (other === o || other.oca !== o.oca || other.ocaType !== 'reduce' || this.waiting.has(other) || (isLeg(other) && other.state !== 'live')) continue
      const left = lots.whole(lots.add(other.qty, -qty))
      if (left > 0) {
        other.qty = left
        this.requeue(other)
      } else if (isLeg(other)) {
        other.state = 'idle'
      } else {
        this.remove(other)
      }
    }
  }

  private announce (o: OrderArgs & { side: Side }, qty: number, price: number, text: string, message: string): void {
    const { rt } = this
    const { side } = o
    const position = this.size
    const id = o.id !== '' ? o.id : text
    this.fills.push({ bar: rt.bar, price, side, qty, id, text, message, position })
    const key = `order#${this.b.fillOfBar++}`
    if (o.quiet) return
    rt.alert(key, 'alert.freq_once_per_bar', () => ({
      kind: 'order',
      title: id,
      message: message !== '' ? expand(rt, message) : `Order ${side > 0 ? 'buy' : 'sell'} ${qty} filled at ${price}. New strategy position is ${position}`
    }))
  }

  // --- margin calls --------------------------------------------------------

  /**
   * Sell part of a position the account can no longer cover. `settled` says that the close will not decide about it once more.
   * With `mark`, the position is also valued at another price than the one it is sold for.
   */
  private checkMargin (at: number, settled: boolean, mark = NA): void {
    if (this.size === 0) return
    const { filled } = this.b
    const waits = this.margin(at, settled, NA)
    if (!isNa(mark) && !waits && this.b.filled === filled) this.margin(at, true, mark)
    if (!waits) this.echo(at)
  }

  private margin (at: number, settled: boolean, mark: number): boolean {
    const { b, lots, unit, size, ticks } = this
    if (size === 0) return false
    const side = sideOf(size)
    const ratio = this.ratio(side)
    if (ratio === 0) return false
    const price = this.slipped(at, -side as Side)
    const { follow } = b
    b.follow = 0
    if (follow * side > 0) {
      this.callMargin(Math.min(Math.abs(follow), Math.abs(size)), at, price)
      return false
    }
    const qty = Math.abs(size)
    const lacks = (p: number): number | null => {
      const value = qty * p * unit
      const equity = this.equityAt(p)
      return equity - value * ratio > value * ratio * 1e-9 ? null : shortfall(equity, value * ratio, ticks.size)
    }
    const value = isNa(mark) ? at : mark
    const lack = lacks(value)
    if (lack === null) return false
    const cover = Math.trunc(lack / ratio / (value * unit) * lots.per)
    if (cover === 0 && !isNa(mark)) return false
    const whole = cover === 0 && lots.per > 1
    const cut = Math.min(qty, whole ? 1 : lots.of(Math.max(1, cover * 4)))
    // For a single lot it waits to see whether the close is better.
    if (!whole && cover === 0 && !settled && lacks(ticks.seen(this.quotes.close[this.rt.bar])) !== null) return true
    if (side < 0) {
      const left = qty - cut
      const equity = this.equityAt(value)
      if (isShort(equity, left * price * unit * ratio, ticks.size)) {
        b.refused = { bar: this.rt.bar, qty: cut, left, equity }
        return false
      }
    }
    this.callMargin(cut, at, price)
    return false
  }

  private callMargin (qty: number, at: number, price: number): void {
    const { b, lots } = this
    const side = sideOf(this.size)
    const all = Math.min(qty, Math.abs(this.size))
    const before = this.closed.length
    let equity = this.netProfit
    let size = Math.abs(this.size)
    let cost = size * this.averagePrice
    const passed = new Set(this.entries)
    const left = new Map(this.entries.map(l => [l, l.left]))
    this.at = at
    if (this.settings.closeRule === 'ANY') {
      this.echoes.push({ qty: all, done: this.trades.map(t => t.lot) })
      for (const t of this.trades.slice()) this.force(Math.min(all, t.qty), price, '', MARGIN_CALL, t)
    } else {
      this.force(all, price, '', MARGIN_CALL, null)
    }
    for (const [lot, was] of left) if (lot.left !== was) passed.delete(lot)
    this.withdraw(passed, Infinity)

    if (this.size !== 0) {
      // Each trade that was closed changes what the account lacks, and the last one decides how much more has to go.
      const ratio = this.ratio(side)
      let cover = 0
      for (const t of this.closed.slice(before)) {
        size -= t.qty
        cost -= t.qty * t.entryPrice
        const value = size * t.exitPrice * this.unit
        const lack = shortfall(this.settings.capital + equity + side * (value - cost * this.unit), value * ratio, this.ticks.size)
        if (lack !== null) cover = Math.trunc(lack / ratio / (t.exitPrice * this.unit) * lots.per) || cover
        equity += t.profit + t.cost - t.qty * t.entryPrice * this.unit
      }
      b.follow = side * lots.of(cover * 4)
    }
    this.reattach(at)
  }

  /** Cut trades that were opened after a margin call. */
  private echo (at: number): void {
    for (const e of this.echoes.slice()) {
      for (const t of this.trades.slice()) {
        if (e.done.includes(t.lot)) continue
        e.done.push(t.lot)
        if (this.size === 0) return
        this.at = at
        this.force(Math.min(e.qty, t.qty), this.slipped(at, -sideOf(this.size) as Side), '', MARGIN_CALL, t)
        this.reattach(at)
      }
    }
  }

  /** Exits of a position that could not be reversed work again after a margin call. */
  private reattach (price: number): void {
    for (const leg of this.legs.slice()) {
      if (!leg.detached) continue
      leg.detached = false
      if (this.size * leg.side < 0 && (price - leg.stop) * leg.side >= 0) this.fill(leg, this.slipped(price, leg.side), 'loss')
    }
  }

  /** Close something without being asked to. */
  private force (qty: number, price: number, id: string, comment: string, trade: Trade | null, counts = true): void {
    const order: CloseOrder = {
      id, qty, comment, alertMessage: '', quiet: false, ...this.fresh(), kind: 'close', side: -sideOf(this.size) as Side, limit: NA, stop: NA, market: false,
      oca: '', ocaType: 'none', from: null, site: 0, group: null, outlived: false, immediately: false, trade
    }
    this.execute(order, price, null, counts)
  }

  // --- risk rules ----------------------------------------------------------

  private newDay (open: Point): void {
    const { b } = this
    const equity = this.equityNow
    b.lossDays = equity < b.dayEquity ? b.lossDays + 1 : 0
    Object.assign(b, { day: this.rt.tradingDay(), dayEquity: equity, dayFills: 0 })
    if (b.halted === 'day') b.halted = ''
    if (!this.halted && b.lossDays >= this.risk.maxLossDays) {
      this.at = open.at
      this.halt('forever', open.at, 'Max consecutive loss days reached')
    }
  }

  private lost (limit: number, percent: boolean, from: number, equity: number): boolean {
    const most = percent ? from * limit * 0.01 : limit
    return most > 0 && from - equity >= most
  }

  private checkDayLoss (at: number, price: number): void {
    const { b, risk } = this
    if (isNa(risk.maxDayLoss) || this.halted || b.dayEquity <= 0 || !this.lost(risk.maxDayLoss, risk.maxDayLossPercent, b.dayEquity, this.equityAt(at))) return
    this.halt('day', price, 'Max intraday loss reached')
  }

  private stopDrawdown (price: number): void {
    if (!this.b.drawn) return
    this.b.drawn = false
    this.halt('forever', price, 'Max drawdown reached')
  }

  /** The bar is over, the script did not run yet. */
  private finish (): void {
    const { b, n } = this
    this.takeStock(b.high, b.low)
    if (this.halted) return
    this.checkDayLoss(n.price, n.price)
  }

  private halt (until: 'day' | 'forever', price: number, why: string): void {
    this.closeAll(price, why, true)
    this.b.halted = until
  }

  private closeAll (price: number, why: string, counts = false): void {
    this.clear()
    if (this.size !== 0) this.force(Math.abs(this.size), price, 'Risk management close', `Close Position (${why})`, null, counts)
  }
}

const MARGIN_CALL = 'Margin call'

const copyOrder = <T extends Order>(o: T): T => ({ ...o, places: { ...o.places } })

function planCut (plan: Plan, qty: number, lots: Lots, id: string | null): void {
  for (const l of plan.lots) {
    if (id !== null && l.id !== id) continue
    const cut = Math.min(l.left, qty)
    l.left = lots.whole(lots.add(l.left, -cut))
    qty = lots.add(qty, -cut)
  }
  for (const l of plan.lots) if (l.left <= 0) plan.gone.add(l.id)
  plan.lots = plan.lots.filter(l => l.left > 0)
  for (const l of plan.lots) plan.gone.delete(l.id)
}
