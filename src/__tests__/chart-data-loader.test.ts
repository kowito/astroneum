import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createChartDataLoader } from '../chart/chartDataLoader'
import type { AstroneumOptions, CandleData, Datafeed, DataLoader, Period, SymbolInfo } from '../types'

const HOUR = 3_600_000
const period: Period = { multiplier: 1, timespan: 'hour', text: '1H' }
const AAA: SymbolInfo = { ticker: 'AAA' }
const BBB: SymbolInfo = { ticker: 'BBB' }

const bar = (timestamp: number, close = 10): CandleData => ({ timestamp, open: 10, high: 12, low: 8, close, volume: 1 })

interface FakeFeed extends Datafeed {
  requests: Array<{ ticker: string; from: number; to: number }>
  live: string[]
  tick: (bar: CandleData) => void
}

function createFeed (getBars: (from: number, to: number, ticker: string) => CandleData[] | Promise<CandleData[]>): FakeFeed {
  const feed: FakeFeed = {
    requests: [],
    live: [],
    tick: () => { throw new Error('nothing subscribed') },
    searchSymbols: async () => [],
    getHistoryData: async (symbol, _period, from, to) => {
      feed.requests.push({ ticker: symbol.ticker, from, to })
      return await getBars(from, to, symbol.ticker)
    },
    subscribe: (symbol, _period, callback) => {
      feed.live.push(`+${symbol.ticker}`)
      feed.tick = callback
    },
    unsubscribe: symbol => { feed.live.push(`-${symbol.ticker}`) }
  }
  return feed
}

function createLoader (datafeed: Datafeed, barStyle?: AstroneumOptions['barStyle']): DataLoader & { loading: boolean[] } {
  const loading: boolean[] = []
  const { loader } = createChartDataLoader({ datafeed, getBarStyle: () => barStyle, onLoadingChange: value => { loading.push(value) } })
  return Object.assign(loader, { loading })
}

async function load (loader: DataLoader, symbol: SymbolInfo, type: 'init' | 'forward' | 'backward' = 'init', timestamp: number | null = null): Promise<{ bars: CandleData[]; more: unknown } | null> {
  let result: { bars: CandleData[]; more: unknown } | null = null
  await loader.getBars({ type, timestamp, symbol, period, callback: (bars, more) => { result = { bars, more } } })
  return result
}

describe('createChartDataLoader', () => {
  it('asks for bars up to this moment, so that the bar in progress is included', async () => {
    const feed = createFeed((_from, to) => [bar(to - HOUR)])
    const before = Date.now()
    const result = await load(createLoader(feed), AAA)
    assert.equal(result?.more, true)
    assert.equal(feed.requests.length, 1)
    assert.ok(feed.requests[0].to >= before)
  })

  it('looks further back when a window is empty, and only then reports the end', async () => {
    const closed = createFeed((from, to) => to - from > 1000 * HOUR ? [bar(to - 1500 * HOUR)] : [])
    assert.equal((await load(createLoader(closed), AAA))?.bars.length, 1)
    assert.equal(closed.requests.length, 2)

    const empty = createFeed(() => [])
    assert.deepEqual(await load(createLoader(empty), AAA), { bars: [], more: false })
    assert.equal(empty.requests.length, 3)
  })

  it('drops bars that the chart already has when it asks for older ones', async () => {
    const anchor = 1000 * HOUR
    const feed = createFeed(() => [bar(anchor - HOUR), bar(anchor), bar(anchor + HOUR)])
    const result = await load(createLoader(feed), AAA, 'forward', anchor)
    assert.deepEqual(result?.bars.map(({ timestamp }) => timestamp), [anchor - HOUR])
    assert.equal(feed.requests[0].to, anchor - 1)
  })

  it('makes one request when symbol and period change together', async () => {
    const feed = createFeed((_from, to) => [bar(to)])
    const loader = createLoader(feed)
    const [first, second] = await Promise.all([load(loader, AAA), load(loader, BBB)])
    assert.equal(first, null)
    assert.equal(second?.bars.length, 1)
    assert.deepEqual(feed.requests.map(({ ticker }) => ticker), ['BBB'])
  })

  it('ignores a slow answer for the previous symbol', async () => {
    let answer: (bars: CandleData[]) => void = () => {}
    const feed = createFeed(async (_from, to, ticker) => ticker === 'AAA' ? await new Promise(resolve => { answer = resolve }) : [bar(to)])
    const loader = createLoader(feed)
    const slow = load(loader, AAA)
    await new Promise(resolve => { setTimeout(resolve, 0) })
    await load(loader, BBB)
    answer([bar(1)])
    assert.equal(await slow, null)
    assert.equal(loader.loading[loader.loading.length - 1], false)
  })

  it('reports a failed request and stops the spinner', async () => {
    const loader = createLoader(createFeed(() => { throw new Error('offline') }))
    await assert.rejects(load(loader, AAA), /offline/)
    assert.deepEqual(loader.loading, [true, false])
  })

  it('continues Heikin-Ashi bars with live ticks', async () => {
    const feed = createFeed(() => [bar(0), bar(HOUR)])
    const loader = createLoader(feed, 'heikin_ashi')
    const history = (await load(loader, AAA))!.bars
    const live: CandleData[] = []
    loader.subscribeBar?.({ symbol: AAA, period, callback: data => { live.push(data) } })

    const next = { ...bar(2 * HOUR), high: 20, close: 14 }
    feed.tick(next)
    feed.tick({ ...next, close: 18 })
    const expectedOpen = (history[1].open + history[1].close) / 2
    assert.deepEqual(live.map(({ open, close }) => [open, close]), [[expectedOpen, 13], [expectedOpen, 14]])
  })

  it('shares one live subscription between charts with the same series', () => {
    const feed = createFeed(() => [])
    const [first, second] = [createLoader(feed), createLoader(feed)]
    const seen: string[] = []
    first.subscribeBar?.({ symbol: AAA, period, callback: () => { seen.push('first') } })
    second.subscribeBar?.({ symbol: { ...AAA }, period, callback: () => { seen.push('second') } })
    feed.tick(bar(0))
    first.unsubscribeBar?.({ symbol: AAA, period })
    feed.tick(bar(0))
    second.unsubscribeBar?.({ symbol: AAA, period })
    assert.deepEqual(seen, ['first', 'second', 'second'])
    assert.deepEqual(feed.live, ['+AAA', '-AAA'])
  })
})
