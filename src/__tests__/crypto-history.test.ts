import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'

import {
  BinanceAdapter,
  BitgetAdapter,
  OkxAdapter,
  STANDARD_CRYPTO_SYMBOLS,
  createStandardCryptoDatafeed,
  type ExchangeAdapter
} from '../datafeed/StandardCryptoDatafeed'
import type { CandleData, Period, SymbolInfo } from '../types'

const MIN = 60_000
const DAY = 86_400_000
const MINUTE: Period = { multiplier: 1, timespan: 'minute', text: '1m' }
const WEEK: Period = { multiplier: 1, timespan: 'week', text: '1W' }
/** A Monday, 00:00 UTC. */
const MONDAY = Date.UTC(2026, 11, 28)

function symbolOf (ticker: string): SymbolInfo {
  const symbol = STANDARD_CRYPTO_SYMBOLS.find(s => s.ticker === ticker)
  assert.ok(symbol)
  return symbol
}

function row (timestamp: number): string[] {
  return [`${timestamp}`, '10', '12', '9', '11', '500', '5', '55']
}

/** Venue with a bar every `step`, the newest one opening at `newest`. */
function rows (newest: number, step: number, count: number): string[][] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => row(newest - i * step))
}

const requests: URL[] = []

function serve (respond: (url: URL) => unknown): void {
  requests.length = 0
  mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input)
    requests.push(url)
    const body = respond(url)
    return await Promise.resolve(new Response(JSON.stringify(body), { status: body === null ? 500 : 200 }))
  })
}

const number = (url: URL, name: string): number => Number(url.searchParams.get(name))

function assertContiguous (bars: CandleData[], step: number): void {
  for (let i = 1; i < bars.length; i++) assert.equal(bars[i].timestamp - bars[i - 1].timestamp, step)
}

afterEach(() => { mock.restoreAll() })

describe('crypto history', () => {
  it('keeps the forming weekly bar', async () => {
    const now = MONDAY + 2 * DAY // Wednesday: the epoch-aligned week started on the previous Thursday
    serve(url => rows(MONDAY, 7 * DAY, number(url, 'limit')).reverse())
    const bars = await BinanceAdapter.getHistoryBars(symbolOf('BINANCE:BTCUSDT'), WEEK, now - 200 * 7 * DAY, now)
    assert.equal(bars[bars.length - 1].timestamp, MONDAY)
  })

  it('pages back from the newest bar when a window exceeds the response limit', async () => {
    const now = MONDAY + 30_000
    serve(url => {
      const end = Math.floor(number(url, 'endTime') / MIN) * MIN
      assert.equal(url.searchParams.get('startTime'), null)
      return rows(end, MIN, number(url, 'limit')).reverse()
    })
    const bars = await BinanceAdapter.getHistoryBars(symbolOf('BINANCE:BTCUSDT'), MINUTE, now - 2500 * MIN, now)
    assert.equal(requests.length, 3)
    assert.equal(bars.length, 2501)
    assertContiguous(bars, MIN)
  })

  it('asks OKX for the requested window and falls back to /history-candles for old bars', async () => {
    const to = MONDAY - 60 * DAY
    serve(url => {
      if (url.pathname.endsWith('/candles')) return { code: '0', data: [] }
      const newest = Math.ceil(number(url, 'after') / MIN) * MIN - MIN // `after` is exclusive
      return { code: '0', data: rows(newest, MIN, number(url, 'limit')) }
    })
    const bars = await OkxAdapter.getHistoryBars(symbolOf('OKX:BTC-USDT-SWAP'), MINUTE, to - 500 * MIN, to)
    assert.equal(bars.length, 501)
    assert.equal(bars[bars.length - 1].timestamp, to)
    assertContiguous(bars, MIN)
    // /candles is not asked again once it has nothing.
    assert.deepEqual(requests.map(url => url.pathname.split('/').pop()), ['candles', 'history-candles', 'history-candles'])
  })

  it('loads old Bitget bars without a hole between pages', async () => {
    const to = MONDAY - 120 * DAY - 1
    serve(url => {
      assert.equal(url.searchParams.get('startTime'), null)
      if (url.pathname.endsWith('/candles')) return { code: '00000', data: [] }
      const closedBy = Math.floor(number(url, 'endTime') / MIN) * MIN - MIN // only bars closed by endTime
      return { code: '00000', data: rows(closedBy, MIN, number(url, 'limit')).reverse() }
    })
    const bars = await BitgetAdapter.getHistoryBars(symbolOf('BITGET:BTCUSDT'), MINUTE, to - 500 * MIN, to)
    assert.equal(bars[bars.length - 1].timestamp, to + 1 - MIN)
    assert.ok(bars[0].timestamp <= to - 499 * MIN)
    assertContiguous(bars, MIN)
  })

  it('returns what loaded when a later page fails', async () => {
    mock.method(console, 'error', () => {})
    serve(url => requests.length > 1 ? null : rows(MONDAY, MIN, number(url, 'limit')).reverse())
    const bars = await BinanceAdapter.getHistoryBars(symbolOf('BINANCE:BTCUSDT'), MINUTE, MONDAY - 1500 * MIN, MONDAY)
    assert.equal(bars.length, 1000)
  })

  it('reports OKX volume in the base currency', async () => {
    serve(() => ({ code: '0', data: [row(MONDAY)] }))
    const swap = await OkxAdapter.getHistoryBars(symbolOf('OKX:BTC-USDT-SWAP'), MINUTE, MONDAY, MONDAY)
    assert.equal(swap[0].volume, 5)
    const spot = await OkxAdapter.getHistoryBars({ ticker: 'OKX:BTC-USDT' }, MINUTE, MONDAY, MONDAY)
    assert.equal(spot[0].volume, 500)
  })
})

describe('StandardCryptoDatafeed adapters', () => {
  it('accepts an adapter written as a class', async () => {
    class VenueAdapter implements ExchangeAdapter {
      readonly id = 'venue'
      async getHistoryBars (): Promise<CandleData[]> { return await Promise.resolve([{ timestamp: 1, open: 1, high: 1, low: 1, close: 1 }]) }
      getWebSocketUrl (): string { return 'wss://invalid' }
      parseMessage (): null { return null }
    }
    const feed = createStandardCryptoDatafeed({ adapters: [new VenueAdapter()] })
    assert.equal((await feed.getHistoryData({ ticker: 'VENUE:X' }, MINUTE, 0, 1)).length, 1)
  })
})

describe('Bitget live feed', () => {
  const symbol = symbolOf('BITGET:BTCUSDT')

  it('reports a rejected subscription', () => {
    const logged = mock.method(console, 'error', () => {})
    const frame = { event: 'error', code: 30001, msg: "instId:NOPEUSDT doesn't exist", op: 'subscribe' }
    assert.equal(BitgetAdapter.parseMessage(new MessageEvent('message', { data: JSON.stringify(frame) }), symbol, MINUTE), null)
    assert.match(String(logged.mock.calls[0].arguments[0]), /30001/)
  })

  it('pings while the socket is open', () => {
    mock.timers.enable({ apis: ['setInterval'] })
    const sent: string[] = []
    const ws = { readyState: 1, send: (data: string) => { sent.push(data) } }
    BitgetAdapter.onOpen?.(ws as unknown as WebSocket, symbol, MINUTE) // only readyState and send are used
    mock.timers.tick(60_000)
    assert.deepEqual(sent.slice(1), ['ping', 'ping'])
    ws.readyState = 3
    mock.timers.tick(120_000)
    assert.equal(sent.length, 3)
    mock.timers.reset()
  })
})
