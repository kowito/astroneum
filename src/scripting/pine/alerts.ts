import { nameSymbol, type Runtime } from './runtime'
import { formatTimeframe } from './time'
import { isNa, type Value } from './values'

/** Fill in the `{{placeholders}}` of an alert message. */
export function expand (rt: Runtime, message: string): string {
  const { bars, bar } = rt
  const at = (t: number): string => new Date(t).toISOString().replace('.000Z', 'Z')
  const plotted = (k: number): Value => rt.plots.filter(p => p !== undefined && 'series' in p.series)[k]?.series.series[bar]
  const show = (v: Value): string => isNa(v) ? 'NaN' : String(v)
  return message.replace(/\{\{\s*(.+?)\s*\}\}/g, (all, name: string) => {
    const plot = /^plot(?:_(\d+)|\(\s*["'](.*)["']\s*\))$/.exec(name)
    if (plot !== null) {
      if (plot[1] !== undefined) return show(plotted(Number(plot[1])))
      return show(rt.plots.find(p => p?.opts.title === plot[2])?.series.series?.[bar])
    }
    switch (name) {
      case 'ticker': return nameSymbol(rt.market.symbol).ticker
      case 'exchange': return nameSymbol(rt.market.symbol).prefix
      case 'syminfo.currency': return (rt.market.symbol?.priceCurrency ?? '').toUpperCase()
      case 'syminfo.basecurrency': return show(rt.market.symbol?.baseCurrency ?? '')
      case 'interval': return formatTimeframe(rt.market.timeframe)
      case 'open': case 'high': case 'low': case 'close': case 'volume': return show(bars[name][bar])
      case 'time': return at(bars.time[bar])
      case 'timenow': return at(rt.timenow)
    }
    const fill = rt.broker?.fills[rt.broker.fills.length - 1]
    if (rt.broker !== null && fill !== undefined) {
      const before = fill.position - fill.side * fill.qty
      const direction = (size: number): string => size > 0 ? 'long' : size < 0 ? 'short' : 'flat'
      switch (name) {
        case 'strategy.order.action': return fill.side > 0 ? 'buy' : 'sell'
        case 'strategy.order.contracts': return show(fill.qty)
        case 'strategy.order.price': return show(fill.price)
        case 'strategy.order.id': return fill.id
        case 'strategy.order.comment': return fill.text
        case 'strategy.order.alert_message': return fill.message
        case 'strategy.position_size': return show(fill.position)
        case 'strategy.market_position': return direction(fill.position)
        case 'strategy.market_position_size': return show(Math.abs(fill.position))
        case 'strategy.prev_market_position': return direction(before)
        case 'strategy.prev_market_position_size': return show(Math.abs(before))
      }
    }
    return all
  })
}
