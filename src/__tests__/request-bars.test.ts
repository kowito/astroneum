import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createChartDataLoader } from '../chart/chartDataLoader'
import type { AstroneumOptions, CandleData, Datafeed, Period, SymbolInfo } from '../types'

const DAILY: Period = { multiplier: 1, timespan: 'day', text: 'D' }
const BARS: CandleData[] = [
  { timestamp: 0, open: 1, high: 4, low: 0, close: 3 },
  { timestamp: 1, open: 3, high: 6, low: 2, close: 5 }
]

/** A chart that shows BTC on a datafeed with these symbols, and what the datafeed was asked for. */
async function chartOf (symbols: SymbolInfo[], barStyle: AstroneumOptions['barStyle'] = 'candle') {
  const asked: string[] = []
  const datafeed: Datafeed = {
    searchSymbols: async (search = '') => symbols.filter(s => s.ticker.includes(search)),
    getHistoryData: async symbol => { asked.push(symbol.ticker); return BARS },
    subscribe: () => { /* no live bars */ },
    unsubscribe: () => { /* no live bars */ }
  }
  const { loader } = createChartDataLoader({ datafeed, getBarStyle: () => barStyle, onLoadingChange: () => { /* ignored */ } })
  await loader.getBars({ type: 'init', timestamp: null, symbol: symbols[0], period: DAILY, callback: () => { /* ignored */ } } as Parameters<typeof loader.getBars>[0])
  asked.length = 0
  return { asked, request: async (ticker: string) => await loader.requestBars!({ ticker, period: DAILY, from: 0, to: 2 }) }
}

describe('DataLoader.requestBars', () => {
  const prefixed: SymbolInfo[] = [{ ticker: 'BINANCE:BTCUSDT', exchange: 'BINANCE' }, { ticker: 'OKX:ETHUSDT', exchange: 'OKX' }, { ticker: 'BINANCE:ETHUSDT', exchange: 'BINANCE' }]
  const plain: SymbolInfo[] = [{ ticker: 'BTCUSDT', exchange: 'BINANCE' }, { ticker: 'ETHUSDTM', exchange: 'BINANCE' }, { ticker: 'ETHUSDT', exchange: 'BINANCE' }]

  it('finds symbols with and without the exchange in their name', async () => {
    const a = await chartOf(prefixed)
    for (const name of ['BTCUSDT', 'binance:btcusdt', 'BINANCE:ETHUSDT', 'ETHUSDT']) await a.request(name)
    assert.deepEqual(a.asked, ['BINANCE:BTCUSDT', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'OKX:ETHUSDT'])

    const b = await chartOf(plain)
    for (const name of ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'ETHUSDT']) await b.request(name)
    assert.deepEqual(b.asked, ['BTCUSDT', 'ETHUSDT', 'ETHUSDT'])
  })

  it('refuses symbols the datafeed does not have', async () => {
    const { asked, request } = await chartOf(plain)
    await assert.rejects(request('ETH'), /does not know/)
    await assert.rejects(request('OKX:ETHUSDT'), /does not know/)
    assert.deepEqual(asked, [])
  })

  it('gives Heikin-Ashi bars for the symbol of a Heikin-Ashi chart only', async () => {
    const { request } = await chartOf(plain, 'heikin_ashi')
    assert.equal((await request('BTCUSDT'))[0].close, 2)
    assert.equal((await request('ETHUSDT'))[0].close, 3)
  })
})
