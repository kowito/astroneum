import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DATAFEED_ERROR_EVENT,
  OkxAdapter,
  STANDARD_CRYPTO_SYMBOLS,
  type DatafeedErrorDetail,
} from '../datafeed/StandardCryptoDatafeed'
import type { Period, SymbolInfo } from '../types'

/**
 * Offline tests for the OKX live feed. The frames are copies of what
 * wss://ws.okx.com sent on 2026-12-30.
 */

const PERIOD: Period = { multiplier: 1, timespan: 'minute', text: '1m' }

function okxSymbol (): SymbolInfo {
  const symbol = STANDARD_CRYPTO_SYMBOLS.find(s => s.ticker === 'OKX:BTC-USDT-SWAP')
  assert.ok(symbol)
  return symbol
}

function message (frame: unknown): MessageEvent {
  return new MessageEvent('message', { data: JSON.stringify(frame) })
}

test('OKX candles use the business endpoint on the default port', () => {
  const url = new URL(OkxAdapter.getWebSocketUrl(okxSymbol(), PERIOD))
  assert.equal(url.protocol, 'wss:')
  assert.equal(url.host, 'ws.okx.com')
  assert.equal(url.pathname, '/ws/v5/business')
})

test('an OKX candle frame becomes a tick', () => {
  const tick = OkxAdapter.parseMessage(message({
    arg: { channel: 'candle1m', instId: 'BTC-USDT-SWAP' },
    data: [['1798617360000', '48564.8', '48564.8', '48548.3', '48563.9', '2854.62', '28.5462', '1386055.23648000', '0']],
  }), okxSymbol(), PERIOD)

  assert.deepEqual(tick, {
    timestamp: 1798617360000,
    open: 48564.8,
    high: 48564.8,
    low: 48548.3,
    close: 48563.9,
    volume: 2854.62,
    turnover: 1386055.23648,
  })
})

test('the OKX subscribe confirmation is not a tick or an error', t => {
  const consoleError = t.mock.method(console, 'error', () => {})
  const tick = OkxAdapter.parseMessage(message({
    event: 'subscribe',
    arg: { channel: 'candle1m', instId: 'BTC-USDT-SWAP' },
    connId: 'fde7a4db',
  }), okxSymbol(), PERIOD)

  assert.equal(tick, null)
  assert.equal(consoleError.mock.callCount(), 0)
})

test('a subscription OKX rejects is reported as subscription-failed', t => {
  t.mock.method(console, 'error', () => {})
  const target = new EventTarget()
  const details: DatafeedErrorDetail[] = []
  target.addEventListener(DATAFEED_ERROR_EVENT, event => {
    details.push((event as CustomEvent<DatafeedErrorDetail>).detail)
  })
  Object.defineProperty(globalThis, 'window', { value: target, configurable: true })
  t.after(() => { Reflect.deleteProperty(globalThis, 'window') })

  const tick = OkxAdapter.parseMessage(message({
    event: 'error',
    msg: "Subscribe failed, wrong URL or channel:candle1m,instId:BTC-USDT-SWAP doesn't exist.",
    code: '60018',
    connId: '445e6bc3',
  }), okxSymbol(), PERIOD)

  assert.equal(tick, null)
  assert.equal(details.length, 1)
  assert.equal(details[0].type, 'subscription-failed')
  assert.equal(details[0].ticker, 'OKX:BTC-USDT-SWAP')
  assert.match(details[0].message, /60018/)
  assert.match(details[0].message, /wrong URL or channel/)
})
