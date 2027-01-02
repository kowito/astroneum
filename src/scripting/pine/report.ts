import type { Broker, StrategyTrade } from './broker'
import type { Runtime } from './runtime'
import { local } from './time'

/** Results of a group of trades. Amounts are in the currency of the account, ratios are null when they have no value. */
export interface TradeStats {
  trades: number
  wins: number
  losses: number
  netProfit: number
  grossProfit: number
  grossLoss: number
  commission: number
  /** Gross profit divided by gross loss. */
  profitFactor: number | null
  /** Percentage of trades that made money. */
  winRate: number | null
  averageTrade: number | null
  averageWin: number | null
  averageLoss: number | null
  largestWin: number
  largestLoss: number
  /** Average number of bars a trade was open. */
  averageBars: number | null
}

/** What the Strategy Tester shows. */
export interface StrategyReport {
  currency: string
  initialCapital: number
  equity: number
  netProfit: number
  netProfitPercent: number
  openProfit: number
  openTrades: StrategyTrade[]
  /** Finished trades, oldest first. */
  trades: StrategyTrade[]
  maxDrawdown: number
  maxDrawdownPercent: number
  maxRunup: number
  /** Profit of holding the symbol from the first trade to now with all of the capital. */
  buyAndHold: number | null
  sharpe: number | null
  sortino: number | null
  all: TradeStats
  long: TradeStats
  short: TradeStats
  /** Equity at the close of each bar. */
  curve: Array<{ time: number, equity: number }>
}

const ratio = (a: number, b: number): number | null => b === 0 ? null : a / b

function statsOf (trades: StrategyTrade[]): TradeStats {
  const wins = trades.filter(t => t.profit > 0)
  const losses = trades.filter(t => t.profit < 0)
  const sum = (list: StrategyTrade[], read: (t: StrategyTrade) => number): number => list.reduce((total, t) => total + read(t), 0)
  const grossProfit = sum(wins, t => t.profit)
  const grossLoss = -sum(losses, t => t.profit)
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    netProfit: grossProfit - grossLoss,
    grossProfit,
    grossLoss,
    commission: sum(trades, t => t.commission),
    profitFactor: ratio(grossProfit, grossLoss),
    winRate: ratio(wins.length * 100, trades.length),
    averageTrade: ratio(grossProfit - grossLoss, trades.length),
    averageWin: ratio(grossProfit, wins.length),
    averageLoss: ratio(grossLoss, losses.length),
    largestWin: wins.reduce((max, t) => Math.max(max, t.profit), 0),
    largestLoss: losses.reduce((max, t) => Math.max(max, -t.profit), 0),
    averageBars: ratio(sum(trades, t => t.exitBar - t.entryBar + 1), trades.length)
  }
}

export function reportOf (rt: Runtime, broker: Broker): StrategyReport {
  const { settings, stats, closed } = broker
  const trades = closed.slice()
  const { time, close } = rt.bars
  const last = rt.n - 1
  const first = [...trades, ...broker.trades].reduce<StrategyTrade | null>((a, t) => a === null || t.entryBar < a.entryBar ? t : a, null)
  const curve = broker.equity.map((equity, i) => ({ time: time[i], equity }))

  // Both ratios compare monthly returns with what the money would have earned without risk.
  const months: number[] = []
  let month = -1
  curve.forEach(({ time: t, equity }) => {
    const d = local(t, rt.market.timezone)
    const key = d.getUTCFullYear() * 12 + d.getUTCMonth()
    if (key !== month) months.push(equity)
    else months[months.length - 1] = equity
    month = key
  })
  const returns = months.map((equity, i) => equity / (i === 0 ? settings.capital : months[i - 1]) - 1)
  const free = settings.riskFreeRate / 100 / 12
  const mean = returns.reduce((a, b) => a + b, 0) / Math.max(1, returns.length)
  const spread = Math.sqrt(returns.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, returns.length))
  const downside = Math.sqrt(returns.reduce((a, r) => a + Math.min(0, r - free) ** 2, 0) / Math.max(1, returns.length))

  return {
    currency: settings.currency !== '' ? settings.currency : (rt.market.symbol?.priceCurrency ?? '').toUpperCase(),
    initialCapital: settings.capital,
    equity: broker.equityNow,
    netProfit: broker.netProfit,
    netProfitPercent: broker.netProfit / settings.capital * 100,
    openProfit: broker.openProfit,
    openTrades: broker.trades.map(({ lot: _, ...t }) => {
      const profit = broker.profitOf(t)
      return { ...t, profit, profitPercent: profit / t.cost * 100 }
    }),
    trades,
    maxDrawdown: stats.maxDrawdown,
    maxDrawdownPercent: stats.maxDrawdownPercent,
    maxRunup: stats.maxRunup,
    buyAndHold: first === null ? null : (close[last] / first.entryPrice - 1) * settings.capital,
    sharpe: months.length < 2 ? null : ratio(mean - free, spread),
    sortino: months.length < 2 ? null : ratio(mean - free, downside),
    all: statsOf(trades),
    long: statsOf(trades.filter(t => t.side > 0)),
    short: statsOf(trades.filter(t => t.side < 0)),
    curve
  }
}
