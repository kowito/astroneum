import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import DefaultDatafeed from '../datafeed/DefaultDatafeed'
import type { CandleData, Period, SymbolInfo } from '../types'

const SEC = 1_000
const MIN = 60_000
const MINUTE: Period = { multiplier: 1, timespan: 'minute', text: '1m' }
const FIVE: Period = { multiplier: 5, timespan: 'minute', text: '5m' }
const MONTH: Period = { multiplier: 1, timespan: 'month', text: '1M' }
const AAPL: SymbolInfo = { ticker: 'AAPL', market: 'stocks' }
const MSFT: SymbolInfo = { ticker: 'MSFT', market: 'stocks' }
const BTC: SymbolInfo = { ticker: 'X:BTCUSD', market: 'crypto' }
const T0 = Date.UTC(2026, 11, 30, 15, 0)

class MockSocket {
  static instances: MockSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: Array<{ action: string, params: string }> = []
  closed = false

  constructor (readonly url: string) { MockSocket.instances.push(this) }

  send (data: string): void { this.sent.push(JSON.parse(data)) }
  close (): void { this.closed = true }

  receive (...messages: object[]): void { this.onmessage?.({ data: JSON.stringify(messages) }) }
  authenticate (): void {
    this.onopen?.()
    this.receive({ ev: 'status', status: 'auth_success', message: 'authenticated' })
  }

  get channels (): string[] { return this.sent.filter(m => m.action === 'subscribe').map(m => m.params) }
}

function second (sym: string, s: number, price: number, v = 10): object {
  return { ev: 'A', sym, s, e: s + SEC, o: price, h: price + 1, l: price - 1, c: price, v, vw: price }
}

function serveHistory (results: object[], extra: object = {}): URL[] {
  const urls: URL[] = []
  mock.method(globalThis, 'fetch', async (input: string) => {
    urls.push(new URL(input))
    return await Promise.resolve(new Response(JSON.stringify({ status: 'OK', results, ...extra })))
  })
  return urls
}

describe('DefaultDatafeed (Polygon)', () => {
  const realSocket = globalThis.WebSocket
  let frames: Array<() => void> = []
  let now = 0
  /** Let the tick animation run to its end. */
  const settle = (): void => {
    now += 1_000
    const due = frames
    frames = []
    due.forEach(frame => { frame() })
  }

  beforeEach(() => {
    MockSocket.instances = []
    frames = []
    now = 0
    Object.assign(globalThis, {
      WebSocket: MockSocket,
      requestAnimationFrame: (cb: () => void) => frames.push(cb),
      cancelAnimationFrame: () => { frames = [] }
    })
    mock.method(performance, 'now', () => now)
  })
  afterEach(() => {
    mock.restoreAll()
    Object.assign(globalThis, { WebSocket: realSocket })
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
  })

  it('loads the newest bars first and reports turnover as traded value', async () => {
    const bar = (t: number): object => ({ t, o: 1, h: 3, l: 1, c: 2, v: 100, vw: 2.5 })
    const urls = serveHistory([bar(T0 + MIN), bar(T0)])
    const bars = await new DefaultDatafeed('key').getHistoryData(AAPL, MINUTE, T0 + 0.5, T0 + MIN)
    assert.equal(urls[0].searchParams.get('sort'), 'desc')
    assert.equal(urls[0].searchParams.get('limit'), '50000')
    assert.ok(urls[0].pathname.endsWith(`/${T0}/${T0 + MIN}`))
    assert.deepEqual(bars.map(b => b.timestamp), [T0, T0 + MIN])
    assert.equal(bars[0].turnover, 250)
  })

  it('drops the oldest bar of a response that hit the limit', async () => {
    const bar = (t: number): object => ({ t, o: 1, h: 3, l: 1, c: 2, v: 100, vw: 2.5 })
    serveHistory([bar(T0 + MIN), bar(T0)], { queryCount: 50_000 })
    const bars = await new DefaultDatafeed('key').getHistoryData(AAPL, MINUTE, T0, T0 + MIN)
    assert.deepEqual(bars.map(b => b.timestamp), [T0 + MIN])
  })

  it('subscribes only once authenticated', () => {
    const feed = new DefaultDatafeed('key')
    feed.subscribe(AAPL, MINUTE, () => {})
    feed.subscribe(MSFT, MINUTE, () => {})
    assert.equal(MockSocket.instances.length, 1)
    const socket = MockSocket.instances[0]
    assert.equal(socket.sent.length, 0)
    socket.authenticate()
    assert.deepEqual(socket.sent, [{ action: 'auth', params: 'key' }, { action: 'subscribe', params: 'A.AAPL,A.MSFT' }])
  })

  it('folds seconds into the current bar, starting from history', async () => {
    serveHistory([{ t: T0, o: 100, h: 105, l: 99, c: 101, v: 1000, vw: 100 }])
    const feed = new DefaultDatafeed('key')
    await feed.getHistoryData(AAPL, MINUTE, T0, T0 + MIN)
    const ticks: CandleData[] = []
    feed.subscribe(AAPL, MINUTE, bar => { ticks.push(bar) })
    const socket = MockSocket.instances[0]
    socket.authenticate()

    socket.receive(second('AAPL', T0 + 30 * SEC, 107), second('MSFT', T0 + 30 * SEC, 400))
    settle()
    assert.deepEqual(ticks[ticks.length - 1], { timestamp: T0, open: 100, high: 108, low: 99, close: 107, volume: 1010, turnover: 100_000 + 1070 })

    socket.receive(second('AAPL', T0 + MIN + 2 * SEC, 110))
    settle()
    assert.deepEqual(ticks[ticks.length - 1], { timestamp: T0 + MIN, open: 110, high: 111, low: 109, close: 110, volume: 10, turnover: 1100 })
  })

  it('counts months from the newest history bar', async () => {
    const december = Date.UTC(2026, 11, 1, 5) // midnight in New York
    serveHistory([{ t: december, o: 1, h: 1, l: 1, c: 1, v: 1, vw: 1 }])
    const feed = new DefaultDatafeed('key')
    await feed.getHistoryData(AAPL, MONTH, 0, T0)
    const ticks: CandleData[] = []
    feed.subscribe(AAPL, MONTH, bar => { ticks.push(bar) })
    MockSocket.instances[0].authenticate()
    MockSocket.instances[0].receive(second('AAPL', Date.UTC(2027, 0, 1, 2), 2)) // still December in New York
    settle()
    assert.equal(ticks[ticks.length - 1].timestamp, december)
    MockSocket.instances[0].receive(second('AAPL', Date.UTC(2027, 0, 4, 15), 2))
    settle()
    assert.equal(ticks[ticks.length - 1].timestamp, Date.UTC(2027, 0, 1, 5))
  })

  it('uses the crypto stream and its pair names', () => {
    const feed = new DefaultDatafeed('key')
    const ticks: CandleData[] = []
    feed.subscribe(BTC, MINUTE, bar => { ticks.push(bar) })
    const socket = MockSocket.instances[0]
    assert.equal(socket.url, 'wss://socket.polygon.io/crypto')
    socket.authenticate()
    assert.deepEqual(socket.channels, ['XAS.BTC-USD'])
    socket.receive({ ev: 'XAS', pair: 'BTC-USD', s: T0, e: T0 + SEC, o: 5, h: 5, l: 5, c: 5, v: 1, vw: 5 })
    settle()
    assert.equal(ticks[0].timestamp, T0)
  })

  it('shares a channel between periods and closes the socket with the last subscription', () => {
    const feed = new DefaultDatafeed('key')
    feed.subscribe(AAPL, MINUTE, () => {})
    const socket = MockSocket.instances[0]
    socket.authenticate()
    feed.subscribe(AAPL, FIVE, () => {})
    assert.deepEqual(socket.channels, ['A.AAPL'])
    feed.unsubscribe(AAPL, MINUTE)
    assert.equal(socket.sent.some(m => m.action === 'unsubscribe'), false)
    assert.equal(socket.closed, false)
    feed.unsubscribe(AAPL, FIVE)
    assert.equal(socket.closed, true)
    assert.equal(socket.onclose, null) // so no reconnect follows
  })

  it('reconnects and subscribes again after a dropped connection', () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const feed = new DefaultDatafeed('key')
    feed.subscribe(AAPL, MINUTE, () => {})
    MockSocket.instances[0].authenticate()
    MockSocket.instances[0].onclose?.()
    mock.timers.tick(1_000)
    assert.equal(MockSocket.instances.length, 2)
    MockSocket.instances[1].authenticate()
    assert.deepEqual(MockSocket.instances[1].channels, ['A.AAPL'])
    mock.timers.reset()
  })

  it('completes the bar in progress from history after a reconnect', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const row = (t: number, h: number, v: number): object => ({ t, o: 100, h, l: 90, c: 100, v, vw: 100 })
    const feed = new DefaultDatafeed('key')
    serveHistory([row(T0, 110, 100)])
    await feed.getHistoryData(AAPL, MINUTE, T0 - MIN, T0)
    const got: CandleData[] = []
    let reconnects = 0
    feed.subscribe(AAPL, MINUTE, bar => { got.push(bar) }, () => { reconnects++ })
    MockSocket.instances[0].authenticate()
    assert.equal(reconnects, 0)
    MockSocket.instances[0].onclose?.()
    mock.timers.tick(1_000)
    MockSocket.instances[1].authenticate()
    assert.equal(reconnects, 1)

    // Back in the next minute, most of which was missed
    MockSocket.instances[1].receive(second('AAPL', T0 + MIN + 50 * SEC, 101))
    mock.restoreAll()
    mock.method(performance, 'now', () => now)
    serveHistory([row(T0 + MIN, 130, 500), row(T0, 115, 200)])
    await feed.getHistoryData(AAPL, MINUTE, T0, T0 + 2 * MIN)
    MockSocket.instances[1].receive(second('AAPL', T0 + MIN + 51 * SEC, 102))
    settle()
    const { timestamp, open, high, low, close, volume } = got[got.length - 1]
    assert.deepEqual([timestamp, open, high, low, close, volume], [T0 + MIN, 100, 130, 90, 102, 510])
    mock.timers.reset()
  })

  it('names the time zone of US markets', async () => {
    serveHistory([{ ticker: 'AAPL', market: 'stocks' }, { ticker: 'X:BTCUSD', market: 'crypto' }])
    const symbols = await new DefaultDatafeed('key').searchSymbols('')
    assert.deepEqual(symbols.map(s => s.timezone), ['America/New_York', undefined])
  })

  it('tells when stocks trade, and the currencies and decimals of pairs', async () => {
    serveHistory([
      { ticker: 'AAPL', market: 'stocks', currency_name: 'usd' },
      { ticker: 'X:BTCUSD', market: 'crypto', currency_name: 'United States dollar', currency_symbol: 'USD', base_currency_symbol: 'BTC' },
      { ticker: 'C:USDJPY', market: 'fx', currency_symbol: 'JPY', base_currency_symbol: 'USD' }
    ])
    const [stock, coin, pair] = await new DefaultDatafeed('key').searchSymbols('')
    assert.deepEqual([stock.session, stock.regularSession, stock.priceCurrency], ['0400-2000', '0930-1600', 'USD'])
    assert.deepEqual([coin.session, coin.priceCurrency, coin.baseCurrency, coin.pricePrecision], [undefined, 'USD', 'BTC', undefined])
    assert.deepEqual([pair.priceCurrency, pair.baseCurrency, pair.pricePrecision], ['JPY', 'USD', 3])
  })

  it('stops instead of retrying when the key is rejected', () => {
    mock.method(console, 'error', () => {})
    const feed = new DefaultDatafeed('key')
    feed.subscribe(AAPL, MINUTE, () => {})
    const socket = MockSocket.instances[0]
    socket.onopen?.()
    socket.receive({ ev: 'status', status: 'auth_failed', message: 'authentication failed' })
    assert.equal(socket.closed, true)
    assert.equal(socket.onclose, null)
  })
})
