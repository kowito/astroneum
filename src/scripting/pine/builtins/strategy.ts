import type { Broker, OrderArgs, StrategySettings, StrategyTrade } from '../broker'
import type { InputInfo } from '../compiler'
import type { Runtime } from '../runtime'
import { NA, PineError, isNa, type Value } from '../values'
import { def, type Builtin, type Builtins } from './define'
import { isTrue } from './ta'

// ---------------------------------------------------------------------------
// strategy()
// ---------------------------------------------------------------------------

/** Arguments of `strategy()` that its user can change, as TradingView's Properties tab lists them. */
const PROPERTIES: Array<{ key: string, title: string, type: InputInfo['type'], fallback: Value, choices?: Record<string, string>, minval?: number }> = [
  { key: 'initial_capital', title: 'Initial capital', type: 'float', fallback: 1_000_000, minval: 1 },
  { key: 'default_qty_value', title: 'Order size', type: 'float', fallback: 1, minval: 0 },
  {
    key: 'default_qty_type', title: 'Order size in', type: 'string', fallback: 'strategy.fixed', choices: {
      'strategy.fixed': 'Contracts', 'strategy.cash': 'Money', 'strategy.percent_of_equity': '% of equity'
    }
  },
  { key: 'pyramiding', title: 'Pyramiding', type: 'int', fallback: 0, minval: 0 },
  { key: 'commission_value', title: 'Commission', type: 'float', fallback: 0, minval: 0 },
  {
    key: 'commission_type', title: 'Commission in', type: 'string', fallback: 'strategy.commission.percent', choices: {
      'strategy.commission.percent': '%', 'strategy.commission.cash_per_contract': 'Money per contract', 'strategy.commission.cash_per_order': 'Money per order'
    }
  },
  { key: 'slippage', title: 'Slippage (ticks)', type: 'int', fallback: 0, minval: 0 },
  { key: 'backtest_fill_limits_assumption', title: 'Ticks beyond a limit to fill it', type: 'int', fallback: 0, minval: 0 },
  { key: 'margin_long', title: 'Margin for long positions (%)', type: 'float', fallback: null, minval: 0 },
  { key: 'margin_short', title: 'Margin for short positions (%)', type: 'float', fallback: null, minval: 0 },
  { key: 'calc_on_order_fills', title: 'Recalculate after an order is filled', type: 'bool', fallback: false },
  { key: 'calc_on_every_tick', title: 'Recalculate on every tick', type: 'bool', fallback: false },
  { key: 'use_bar_magnifier', title: 'Use bars of a lower timeframe to fill orders', type: 'bool', fallback: false },
  { key: 'process_orders_on_close', title: 'Fill orders on the close of the bar', type: 'bool', fallback: false },
  { key: 'fill_orders_on_standard_ohlc', title: 'Fill orders at real prices on Heikin-Ashi charts', type: 'bool', fallback: false }
]

/** Before v6, a strategy could trade with any amount of borrowed money. */
const fallbackOf = (p: typeof PROPERTIES[number], version: number): Value => p.fallback ?? (version < 6 ? 0 : 100)

/** The settings of a strategy, for the form with its inputs. */
export function propertyInputs (args: Record<string, Value>, version: number): InputInfo[] {
  return PROPERTIES.map(p => {
    const v: Value = args[p.key] ?? fallbackOf(p, version)
    return {
      type: p.type,
      title: p.title,
      defval: p.choices !== undefined ? p.choices[v] ?? String(v) : v,
      group: 'Properties',
      ...(p.choices !== undefined ? { options: Object.values(p.choices) } : {}),
      ...(p.minval !== undefined ? { minval: p.minval } : {})
    }
  })
}

/** Read the settings: what the user chose, or else what the script says. */
export function strategySettings (args: Record<string, Value>, chosen: readonly Value[], version: number): StrategySettings {
  const given: Record<string, Value> = { ...args }
  PROPERTIES.forEach((p, i) => {
    let v: Value = chosen[i]
    if (v === undefined || isNa(v)) return
    if (p.choices !== undefined) v = Object.keys(p.choices).find(k => p.choices![k] === v) ?? v
    given[p.key] = v
  })
  const get = (key: string): Value => {
    const p = PROPERTIES.find(x => x.key === key)
    return given[key] ?? (p === undefined ? undefined : fallbackOf(p, version))
  }
  const currency: Value = get('currency')
  return {
    pyramiding: get('pyramiding'),
    calcOnOrderFills: isTrue(get('calc_on_order_fills')),
    calcOnEveryTick: isTrue(get('calc_on_every_tick')),
    calcOnEveryHistoryTick: isTrue(get('calc_on_every_history_tick')),
    limitTicks: get('backtest_fill_limits_assumption'),
    qtyType: (get('default_qty_type') as string).replace('strategy.', '') as StrategySettings['qtyType'],
    qtyValue: get('default_qty_value'),
    capital: get('initial_capital'),
    currency: currency === undefined || currency === 'NONE' ? '' : String(currency).toUpperCase(),
    slippage: get('slippage'),
    commissionType: (get('commission_type') as string).replace('strategy.commission.', '') as StrategySettings['commissionType'],
    commissionValue: get('commission_value'),
    processOrdersOnClose: isTrue(get('process_orders_on_close')),
    closeRule: get('close_entries_rule') === 'ANY' ? 'ANY' : 'FIFO',
    marginLong: get('margin_long'),
    marginShort: get('margin_short'),
    riskFreeRate: get('risk_free_rate') ?? 2,
    barMagnifier: isTrue(get('use_bar_magnifier')),
    standardFills: isTrue(get('fill_orders_on_standard_ohlc')),
    closeById: given.close_by_id === undefined ? version < 6 : isTrue(given.close_by_id)
  }
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

const text = (v: Value): string => isNa(v) ? '' : String(v)
const number = (v: Value): number => isNa(v) ? NA : Number(v)

/** A command that places or cancels orders. It does nothing where a script only calculates values for `request.security`. */
function command (params: string, f: (b: Broker, args: Value[], place: number) => void): Builtin {
  const names = params.split(',').length
  // Older scripts pass a condition as `when`.
  return def(`${params}, when?`, (rt, args, place) => {
    const when: Value = args[names]
    if (rt.broker !== null && (when === undefined || isTrue(when))) f(rt.broker, args, place as number)
    return NA
  }, (_, place) => place)
}

const sideOf = (v: Value): 1 | -1 => {
  if (v === true || v === 'strategy.long' || v === 'long') return 1
  if (v === false || v === 'strategy.short' || v === 'short') return -1
  throw new PineError('The direction of an order is strategy.long or strategy.short')
}

const orderArgs = (id: Value, qty: Value, comment: Value, alertMessage: Value, quiet: Value): OrderArgs =>
  ({ id: text(id), qty: number(qty), comment: text(comment), alertMessage: text(alertMessage), quiet: quiet === true })

const place = (kind: 'entry' | 'order'): Builtin =>
  command('id, direction, qty?, limit?, stop?, oca_name?, oca_type?, comment?, alert_message?, disable_alert?', (b, [id, direction, qty, limit, stop, oca, ocaType, comment, message, quiet]) => {
    const type = text(ocaType).replace('strategy.oca.', '') as 'cancel' | 'reduce' | 'none'
    b.place(kind, sideOf(direction), orderArgs(id, qty, comment, message, quiet), number(limit), number(stop), text(oca), type || 'none')
  })

const risk = (params: string, set: (r: Broker['risk'], args: Value[]) => void): Builtin =>
  def(`${params}, alert_message?`, (rt, args) => {
    if (rt.broker !== null) set(rt.broker.risk, args)
    return NA
  })

const inPercent = (type: Value): boolean => type === 'strategy.percent_of_equity'

/** Of a trade that does not exist, these are 0 and all others na. */
const AMOUNTS = new Set(['commission', 'max_drawdown', 'max_drawdown_percent', 'max_runup', 'max_runup_percent', 'profit', 'profit_percent', 'size'])

/** A property of the n-th trade. */
function trades (list: 'closedtrades' | 'opentrades', fields: Record<string, (t: StrategyTrade, b: Broker) => Value>): Builtins {
  return Object.fromEntries(Object.entries(fields).map(([name, read]) => [`strategy.${list}.${name}`, def('trade_num', (rt, [n]) => {
    const b = rt.broker
    const closed = list === 'closedtrades'
    const i = isNa(n) ? (closed ? 0 : -1) : Math.trunc(n)
    const t = b === null ? undefined : (closed ? b.closed : b.trades)[i]
    if (b !== null && t !== undefined) return read(t, b)
    return AMOUNTS.has(name) && (closed || i >= 0 || name === 'size') ? 0 : NA
  })]))
}

const COMMON: Record<string, (t: StrategyTrade, b: Broker) => Value> = {
  commission: t => t.commission,
  entry_bar_index: t => t.entryBar,
  entry_comment: t => t.entryComment === '' ? NA : t.entryComment,
  entry_id: t => t.entryId,
  entry_price: t => t.entryPrice,
  entry_time: t => t.entryTime,
  max_drawdown: t => t.maxDrawdown,
  max_drawdown_percent: t => t.maxDrawdown / t.cost * 100,
  max_runup: t => t.maxRunup,
  max_runup_percent: t => t.maxRunup / t.cost * 100,
  size: t => t.side * t.qty
}

export const strategy: Builtins = {
  'strategy.entry': place('entry'),
  'strategy.order': place('order'),
  'strategy.exit': command('id, from_entry?, qty?, qty_percent?, profit?, limit?, loss?, stop?, trail_price?, trail_points?, trail_offset?, oca_name?, comment?, comment_profit?, comment_loss?, comment_trailing?, alert_message?, alert_profit?, alert_loss?, alert_trailing?, disable_alert?',
    (b, [id, from, qty, percent, profit, limit, loss, stop, trailPrice, trailPoints, trailOffset, oca, comment, commentProfit, commentLoss, commentTrailing, message, alertProfit, alertLoss, alertTrailing, quiet]) => {
      b.exit({
        ...orderArgs(id, qty, comment, message, quiet),
        from: text(from) === '' ? null : text(from),
        qtyPercent: number(percent),
        profit: number(profit), limit: number(limit), loss: number(loss), stop: number(stop),
        trailPrice: number(trailPrice), trailPoints: number(trailPoints), trailOffset: number(trailOffset),
        oca: text(oca),
        commentProfit: text(commentProfit), commentLoss: text(commentLoss), commentTrailing: text(commentTrailing),
        alertProfit: text(alertProfit), alertLoss: text(alertLoss), alertTrailing: text(alertTrailing)
      })
    }),
  'strategy.close': command('id, comment?, qty?, qty_percent?, alert_message?, immediately?, disable_alert?', (b, [id, comment, qty, percent, message, immediately, quiet], place) => {
    b.close(text(id), orderArgs(`Close entry(s) order ${text(id)}`, qty, comment, message, quiet), number(percent), immediately === true, place)
  }),
  'strategy.close_all': command('comment?, alert_message?, immediately?, disable_alert?', (b, [comment, message, immediately, quiet], place) => {
    b.close(null, orderArgs('Close position order', NA, comment, message, quiet), NA, immediately === true, place)
  }),
  'strategy.cancel': command('id', (b, [id]) => { b.cancel(text(id)) }),
  'strategy.cancel_all': def('when?', (rt, [when]) => {
    if (when === undefined || isTrue(when)) rt.broker?.cancel(null)
    return NA
  }),
  'strategy.default_entry_qty': def('fill_price', (rt, [price]) => rt.broker?.defaultQty(price) ?? NA),
  'strategy.convert_to_account': def('value', (rt, [v]) => v * (rt.broker?.rate() ?? 1)),
  'strategy.convert_to_symbol': def('value', (rt, [v]) => v / (rt.broker?.rate() ?? 1)),

  'strategy.risk.allow_entry_in': risk('value', (r, [v]) => { r.direction = v === 'strategy.direction.long' || v === 'long' ? 1 : v === 'strategy.direction.short' || v === 'short' ? -1 : 0 }),
  'strategy.risk.max_cons_loss_days': risk('count', (r, [n]) => { r.maxLossDays = n }),
  'strategy.risk.max_drawdown': risk('value, type', (r, [v, type]) => { r.maxDrawdown = v; r.maxDrawdownPercent = inPercent(type) }),
  'strategy.risk.max_intraday_filled_orders': risk('count', (r, [n]) => { r.maxDayFills = n }),
  'strategy.risk.max_intraday_loss': risk('value, type', (r, [v, type]) => { r.maxDayLoss = v; r.maxDayLossPercent = inPercent(type) }),
  'strategy.risk.max_position_size': risk('contracts', (r, [v]) => { r.maxSize = Math.abs(v) }),

  ...trades('closedtrades', {
    ...COMMON,
    profit: t => t.profit,
    profit_percent: t => t.profitPercent,
    exit_bar_index: t => t.exitBar,
    exit_comment: t => t.exitComment === '' ? NA : t.exitComment,
    exit_id: t => t.exitId,
    exit_price: t => t.exitPrice,
    exit_time: t => t.exitTime
  }),
  ...trades('opentrades', {
    ...COMMON,
    profit: (t, b) => b.profitOf(t),
    profit_percent: (t, b) => b.profitOf(t) / t.cost * 100
  })
}

// ---------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------

/** A variable of a running strategy, and its value when there is none. */
const of = (read: (b: Broker) => Value, without: Value = 0) => (rt: Runtime): Value => rt.broker === null ? without : read(rt.broker)
const ratio = (a: number, b: number): number => b === 0 ? NA : a / b
const meanPercent = (which: 1 | -1 | 0) => of(b => b.averagePercent(which), NA)
const ofCapital = (read: (b: Broker) => number) => of(b => read(b) / b.settings.capital * 100)

export const strategyVariables: Record<string, (rt: Runtime) => Value> = {
  'strategy.account_currency': rt => rt.broker === null || rt.broker.settings.currency === '' ? (rt.market.symbol?.priceCurrency ?? '').toUpperCase() : rt.broker.settings.currency,
  'strategy.avg_losing_trade': of(b => ratio(b.grossLoss, b.stats.losses), NA),
  'strategy.avg_losing_trade_percent': meanPercent(-1),
  'strategy.avg_trade': of(b => ratio(b.netProfit, b.closed.length), NA),
  'strategy.avg_trade_percent': meanPercent(0),
  'strategy.avg_winning_trade': of(b => ratio(b.stats.grossProfit, b.stats.wins), NA),
  'strategy.avg_winning_trade_percent': meanPercent(1),
  'strategy.closedtrades': of(b => b.closed.length),
  'strategy.closedtrades.first_index': () => 0,
  'strategy.equity': of(b => b.equityNow, NA),
  'strategy.eventrades': of(b => b.stats.evens),
  'strategy.grossloss': of(b => b.grossLoss),
  'strategy.grossloss_percent': ofCapital(b => b.grossLoss),
  'strategy.grossprofit': of(b => b.stats.grossProfit),
  'strategy.grossprofit_percent': ofCapital(b => b.stats.grossProfit),
  'strategy.initial_capital': of(b => b.settings.capital, NA),
  'strategy.losstrades': of(b => b.stats.losses),
  'strategy.margin_liquidation_price': of(b => b.liquidationPrice, NA),
  'strategy.max_contracts_held_all': of(b => Math.max(b.stats.maxHeldLong, b.stats.maxHeldShort)),
  'strategy.max_contracts_held_long': of(b => b.stats.maxHeldLong),
  'strategy.max_contracts_held_short': of(b => b.stats.maxHeldShort),
  'strategy.max_drawdown': of(b => b.stats.maxDrawdown),
  'strategy.max_drawdown_percent': of(b => b.stats.maxDrawdownPercent),
  'strategy.max_runup': of(b => b.stats.maxRunup),
  'strategy.max_runup_percent': of(b => b.stats.maxRunupPercent),
  'strategy.netprofit': of(b => b.netProfit),
  'strategy.netprofit_percent': ofCapital(b => b.netProfit),
  'strategy.openprofit': of(b => b.openProfit),
  'strategy.openprofit_percent': ofCapital(b => b.openProfit),
  'strategy.opentrades': of(b => b.trades.length),
  'strategy.opentrades.capital_held': of(b => b.held),
  'strategy.position_avg_price': of(b => b.averagePrice, NA),
  'strategy.position_entry_name': of(b => b.entryName, ''),
  'strategy.position_size': of(b => b.size),
  'strategy.wintrades': of(b => b.stats.wins)
}

export const strategyConstants: Record<string, Value> = Object.fromEntries(`
strategy.long strategy.short strategy.fixed strategy.cash strategy.percent_of_equity
strategy.commission.percent strategy.commission.cash_per_contract strategy.commission.cash_per_order
strategy.direction.all strategy.direction.long strategy.direction.short strategy.oca.cancel strategy.oca.reduce strategy.oca.none
`.trim().split(/\s+/).map(name => [name, name]))
