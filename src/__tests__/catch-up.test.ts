import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import AlertManager from '../chart/AlertManager'
import { createChartDataLoader } from '../chart/chartDataLoader'
import { createTransformedDatafeed } from '../chart/TransformedDatafeed'
import { subscribeWithCatchUp } from '../datafeed/catchUp'
import { WebSocketDatafeed } from '../datafeed/WebSocketDatafeed'
import type { CandleData, Datafeed, Period, SymbolInfo } from '../types'

const MIN = 60_000
const PERIOD: Period = { multiplier: 1, timespan: 'minute', text: '1m' }
const AAA: SymbolInfo = { ticker: 'AAA' }
const START = Math.floor(Date.now() / MIN) * MIN - 1_000 * MIN

/** Bar number `i` of the series, closing at `close`. */
const bar = (i: number, close = i, volume = 10): CandleData =>
  ({ timestamp: START + i * MIN, open: i, high: Math.max(i, close) + 1, low: Math.min(i, close) - 1, close, volume })
const numbers = (bars: CandleData[]): string[] => bars.map(b => `${(b.timestamp - START) / MIN}:${b.close}`)
/** Lets everything that is waiting for a promise run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve() }

interface FakeFeed extends Datafeed {
  history: CandleData[]
  requests: number
  answer: () => void
  live: (bar: CandleData) => void
  reconnect: () => void
}

/** `pageSize` caps a response, which then lacks its oldest bars. */
function createFeed (history: CandleData[], { pageSize = Infinity, manual = false, failures = 0 } = {}): FakeFeed {
  const waiting: Array<() => void> = []
  const feed: FakeFeed = {
    history,
    requests: 0,
    answer: () => { waiting.splice(0).forEach(resolve => { resolve() }) },
    live: () => { throw new Error('nothing subscribed') },
    reconnect: () => {},
    searchSymbols: async () => [],
    getHistoryData: async (_symbol, _period, from, to) => {
      feed.requests++
      if (feed.requests <= failures) throw new Error('offline')
      if (manual) await new Promise<void>(resolve => { waiting.push(resolve) })
      return feed.history.filter(b => b.timestamp >= from && b.timestamp <= to).slice(-pageSize)
    },
    subscribe: (_symbol, _period, callback, onReconnect) => {
      feed.live = callback
      feed.reconnect = () => onReconnect?.()
    },
    unsubscribe: () => {}
  }
  return feed
}

describe('subscribeWithCatchUp', () => {
  const start = (feed: FakeFeed, since: number | undefined = START): { got: CandleData[], stop: () => void } => {
    const got: CandleData[] = []
    return { got, stop: subscribeWithCatchUp(feed, AAA, PERIOD, since, bars => { got.push(...bars) }) }
  }

  it('delivers the missed bars first, with the final version of the last known one', async () => {
    const feed = createFeed([bar(0), bar(1, 1.5), bar(2), bar(3, 3.1)], { manual: true })
    const { got } = start(feed)
    feed.live(bar(1))
    feed.reconnect()
    feed.live(bar(3, 3.2))
    feed.live(bar(3, 3.3))
    assert.deepEqual(numbers(got), ['1:1'])
    feed.answer()
    await settle()
    assert.deepEqual(numbers(got), ['1:1', '1:1.5', '2:2', '3:3.3'])
    feed.live(bar(4))
    assert.deepEqual(numbers(got).slice(-1), ['4:4'])
  })

  it('completes a live bar that only holds the trades since the reconnect', async () => {
    const feed = createFeed([bar(0), { ...bar(1), high: 50, low: -50, volume: 90 }])
    const { got } = start(feed)
    feed.reconnect()
    feed.live({ timestamp: bar(1).timestamp, open: 7, high: 8, low: 6, close: 7.5, volume: 2 })
    await settle()
    const { open, high, low, close, volume } = got[got.length - 1]
    assert.deepEqual([open, high, low, close, volume], [1, 50, -50, 7.5, 90])
  })

  it('takes as many requests as a long absence needs', async () => {
    const feed = createFeed(Array.from({ length: 26 }, (_, i) => bar(i)), { pageSize: 10 })
    const { got } = start(feed)
    feed.reconnect()
    await settle()
    assert.deepEqual(got.map(b => b.close), Array.from({ length: 26 }, (_, i) => i))
    assert.equal(feed.requests, 3)
  })

  it('tries again when the network needs a moment, and goes on live when it never answers', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const feed = createFeed([bar(0), bar(1)], { failures: 1 })
      const { got } = start(feed)
      feed.reconnect()
      await settle()
      assert.equal(got.length, 0)
      mock.timers.tick(1_000)
      await settle()
      assert.deepEqual(numbers(got), ['0:0', '1:1'])

      const silent = createFeed([], { manual: true })
      const second = start(silent)
      silent.reconnect()
      silent.live(bar(5))
      await settle()
      assert.equal(second.got.length, 0)
      mock.timers.tick(10_000)
      await settle()
      assert.deepEqual(numbers(second.got), ['5:5'])
    } finally {
      mock.timers.reset()
    }
  })

  it('starts over when the connection drops again, and ends with the subscription', async () => {
    const feed = createFeed([bar(0), bar(1), bar(2)], { manual: true })
    const { got, stop } = start(feed)
    feed.reconnect()
    feed.live(bar(2, 2.5))
    feed.reconnect()
    feed.answer()
    await settle()
    assert.deepEqual(numbers(got), ['0:0', '1:1', '2:2.5'])

    feed.reconnect()
    stop()
    feed.answer()
    await settle()
    assert.equal(got.length, 3)
  })
})

describe('charts after a dropped connection', () => {
  const alerts = AlertManager.getInstance()
  afterEach(() => { alerts.clear() })

  const open = async (feed: Datafeed, barStyle?: 'heikin_ashi'): Promise<CandleData[]> => {
    const { loader } = createChartDataLoader({ datafeed: feed, getBarStyle: () => barStyle, onLoadingChange: () => {} })
    const shown: CandleData[] = []
    await loader.getBars({
      type: 'init',
      timestamp: null,
      symbol: AAA,
      period: PERIOD,
      callback: bars => {
        shown.push(...bars)
        loader.subscribeBar?.({
          symbol: AAA,
          period: PERIOD,
          callback: b => {
            // As the engine does: replace the newest bar or append
            const last = shown[shown.length - 1]
            if (last === undefined || b.timestamp > last.timestamp) shown.push(b)
            else if (b.timestamp === last.timestamp) shown[shown.length - 1] = b
          }
        })
      }
    })
    return shown
  }

  it('fill the gap between the loaded bars and the live ones', async () => {
    const all = Array.from({ length: 1_001 }, (_, i) => bar(i))
    const feed = createFeed(all.slice(0, 996))
    const shown = await open(feed)
    const before = shown.length
    feed.history = all
    feed.reconnect()
    feed.live(bar(1_000, 7))
    await settle()
    assert.equal(shown.length, before + 5)
    assert.deepEqual(numbers(shown.slice(-6)), ['995:995', '996:996', '997:997', '998:998', '999:999', '1000:7'])
  })

  it('load the usual bars when they were opened offline', async () => {
    const feed = createFeed([])
    const shown = await open(feed)
    assert.equal(shown.length, 0)
    feed.history = Array.from({ length: 1_001 }, (_, i) => bar(i))
    feed.reconnect()
    await settle()
    assert.ok(shown.length >= 499, `${shown.length} bars`)
  })

  it('rebuild a derived series from the missed bars', async () => {
    const all = Array.from({ length: 1_001 }, (_, i) => bar(i))
    const feed = createFeed(all.slice(0, 996))
    // One bar out of two, which is wrong as soon as one is missing
    const pairs = createTransformedDatafeed(feed, () => bars => bars.filter((_, i) => i % 2 === 1).map((b, i) => ({ ...b, timestamp: i })))
    const shown = await open(pairs)
    const before = shown.length
    feed.history = all
    feed.reconnect()
    await settle()
    const closes = shown.map(b => b.close)
    assert.ok(shown.length >= before + 2)
    closes.slice(1).forEach((close, i) => { assert.equal(close - closes[i], 2) })
  })

  it('check price alerts with live bars', async () => {
    const fired: number[] = []
    const stop = alerts.onTriggered((_alert, price) => { fired.push(price) })
    alerts.add({ symbol: 'AAA', condition: 'crosses_above', price: 2_000, soundEnabled: false })
    alerts.add({ symbol: 'BBB', condition: 'above', price: 0, soundEnabled: false })
    const feed = createFeed(Array.from({ length: 1_000 }, (_, i) => bar(i)))
    await open(feed, 'heikin_ashi')
    feed.live(bar(1_000, 1_900))
    feed.live(bar(1_000, 2_100))
    feed.live(bar(1_000, 2_200))
    stop()
    // The price itself, not the close of the Heikin-Ashi bar
    assert.deepEqual(fired, [2_100])
  })
})

describe('WebSocketDatafeed', () => {
  class MockSocket {
    static instances: MockSocket[] = []
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onerror: (() => void) | null = null
    readyState = 0
    constructor () { MockSocket.instances.push(this) }
    close (): void {}
  }
  class Feed extends WebSocketDatafeed {
    async getHistoryBars (): Promise<CandleData[]> { return await Promise.resolve([]) }
    getWebSocketUrl (): string { return 'wss://example.com' }
    parseMessage (): null { return null }
  }
  const realSocket = globalThis.WebSocket
  beforeEach(() => {
    MockSocket.instances = []
    Object.assign(globalThis, { WebSocket: MockSocket })
    mock.timers.enable({ apis: ['setTimeout'] })
  })
  afterEach(() => {
    mock.timers.reset()
    Object.assign(globalThis, { WebSocket: realSocket })
  })

  it('reports a reconnect, but not the first connection', () => {
    const feed = new Feed({ smoothingDuration: 0 })
    let reconnects = 0
    feed.subscribe(AAA, PERIOD, () => {}, () => { reconnects++ })
    MockSocket.instances[0].onopen?.()
    assert.equal(reconnects, 0)
    MockSocket.instances[0].onclose?.()
    mock.timers.tick(1_000)
    assert.equal(reconnects, 0)
    MockSocket.instances[1].onopen?.()
    assert.equal(reconnects, 1)
  })

  it('makes one new attempt when a connection fails, with or without a close event', () => {
    const feed = new Feed({ smoothingDuration: 0 })
    feed.subscribe(AAA, PERIOD, () => {})
    MockSocket.instances[0].onerror?.() // Node
    mock.timers.tick(1_000)
    assert.equal(MockSocket.instances.length, 2)
    MockSocket.instances[1].readyState = 3 // browsers
    MockSocket.instances[1].onerror?.()
    MockSocket.instances[1].onclose?.()
    mock.timers.tick(10_000)
    assert.equal(MockSocket.instances.length, 3)
  })

  it('reports the first connection when it took more than one attempt', () => {
    const feed = new Feed({ smoothingDuration: 0 })
    let reconnects = 0
    feed.subscribe(AAA, PERIOD, () => {}, () => { reconnects++ })
    MockSocket.instances[0].onclose?.()
    mock.timers.tick(1_000)
    MockSocket.instances[1].onopen?.()
    assert.equal(reconnects, 1)
  })
})
