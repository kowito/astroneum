'use client'

import { AstroneumChart } from 'astroneum'
import type { CandleData, Datafeed, Period, SymbolInfo } from 'astroneum'
import 'astroneum/style.css'

const MINUTE = 60_000
const symbol: SymbolInfo = { ticker: 'DEMO', name: 'Demo market', pricePrecision: 2 }
const period: Period = { multiplier: 1, timespan: 'minute', text: '1m' }

// The price at any moment. It depends only on the time, so older bars that
// load later fit the ones that are already there.
function priceAt(time: number): number {
  const minutes = time / MINUTE
  return 100 + 5 * Math.sin(minutes / 97) + 2 * Math.sin(minutes / 23) + Math.sin(minutes / 3.7) + 0.4 * Math.sin(minutes * 31)
}

// The bar of one minute, as far as it has come by now.
function barAt(start: number): CandleData {
  const end = Math.min(start + MINUTE, Date.now())
  const prices = Array.from({ length: 13 }, (_, i) => priceAt(start + (end - start) * (i / 12)))
  return {
    timestamp: start,
    open: prices[0],
    high: Math.max(...prices),
    low: Math.min(...prices),
    close: prices[12],
    volume: Math.round((end - start) * (1.2 + Math.sin(start)) / 100),
  }
}

let timer: ReturnType<typeof setInterval> | undefined

const datafeed: Datafeed = {
  // The symbol search box. One symbol is enough for this demo.
  searchSymbols: async () => [symbol],

  // Called with a time range. Return bars inside it, oldest first.
  getHistoryData: async (_symbol, _period, from, to) => {
    const bars: CandleData[] = []
    const last = Math.min(to, Date.now())
    for (let t = Math.ceil(from / MINUTE) * MINUTE; t <= last; t += MINUTE) bars.push(barAt(t))
    return bars
  },

  // Send a bar every second. Same minute = update it; new minute = new bar.
  subscribe: (_symbol, _period, callback) => {
    timer = setInterval(() => callback(barAt(Math.floor(Date.now() / MINUTE) * MINUTE)), 1000)
  },

  unsubscribe: () => clearInterval(timer),
}

export default function App() {
  return (
    <AstroneumChart
      symbol={symbol}
      period={period}
      periods={[period]} // the datafeed only makes 1-minute bars
      datafeed={datafeed}
      theme="dark"
      style={{ width: '100%', height: 360 }}
    />
  )
}
