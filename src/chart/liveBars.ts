import type { Datafeed, DatafeedSubscribeCallback, Period, SymbolInfo } from '@/types'
import { subscribeWithCatchUp } from '@/datafeed/catchUp'

import AlertManager from './AlertManager'

interface LiveStream {
  listeners: Set<DatafeedSubscribeCallback>
  stop: () => void
}

/**
 * A Datafeed holds one subscription per symbol and period, and unsubscribe()
 * names only those two. Charts that share a datafeed and show the same series
 * therefore share one subscription here: otherwise the second chart would take
 * the bars away from the first, and closing either one would stop both.
 */
const streams = new WeakMap<Datafeed, Map<string, LiveStream>>()

/**
 * Starts live bars and returns the function that stops them. The price alerts
 * of the symbol are checked against them.
 *
 * @param since Timestamp of the newest bar that is already loaded
 */
export function subscribeLiveBars(
  datafeed: Datafeed,
  symbol: SymbolInfo,
  period: Period,
  since: number | undefined,
  callback: DatafeedSubscribeCallback
): () => void {
  let byKey = streams.get(datafeed)
  if (byKey === undefined) {
    byKey = new Map()
    streams.set(datafeed, byKey)
  }
  const key = JSON.stringify([symbol.exchange, symbol.market, symbol.ticker, period.multiplier, period.timespan])
  // An object of its own: the same function may be subscribed twice.
  const listener: DatafeedSubscribeCallback = bar => { callback(bar) }

  const running = byKey.get(key)
  if (running !== undefined) {
    running.listeners.add(listener)
  } else {
    const listeners = new Set([listener])
    // Stored first: a datafeed may deliver a bar before subscribe() returns.
    const stream: LiveStream = { listeners, stop: () => { datafeed.unsubscribe(symbol, period) } }
    byKey.set(key, stream)
    stream.stop = subscribeWithCatchUp(datafeed, symbol, period, since, bars => {
      bars.forEach(bar => { listeners.forEach(notify => { notify({ ...bar }) }) })
      // The newest one only: what the price did during an outage is old news.
      const { close, timestamp } = bars[bars.length - 1]
      AlertManager.getInstance().check({ symbol: symbol.ticker, price: close, timestamp })
    })
  }

  return () => {
    const stream = byKey.get(key)
    if (stream === undefined || !stream.listeners.delete(listener) || stream.listeners.size > 0) return
    byKey.delete(key)
    stream.stop()
  }
}
