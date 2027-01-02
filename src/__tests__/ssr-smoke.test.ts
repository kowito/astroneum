import test from 'node:test'
import assert from 'node:assert/strict'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

/**
 * SSR smoke test.
 *
 * Asserts that importing the library on the server (no `window`,
 * no `document`, no `localStorage`) does not throw. Next.js App Router
 * evaluates Client Modules on the server during the prerender pass, so
 * top-level access to DOM globals would crash the build. Next.js also renders
 * client components there, so the chart has to render without them as well.
 */

const entries = [
  '../../dist/index.js',
  '../../dist/entries/replay.js',
  '../../dist/entries/multichart.js',
  '../../dist/entries/watchlist.js',
  '../../dist/entries/portfolio.js',
  '../../dist/entries/alerts.js',
  '../../dist/entries/script.js',
  '../../dist/entries/tools.js',
  '../../dist/entries/datafeeds/polygon.js',
  '../../dist/entries/datafeeds/crypto.js',
  '../../dist/entries/datafeeds/webtransport.js',
] as const

// Typed by the source: the types are checked before the build, when there is no dist/.
const loadRoot = (): Promise<typeof import('../index')> => import(entries[0] as string)

for (const entry of entries) {
  test(`SSR import: ${entry}`, async () => {
    const mod = await import(entry)
    assert.ok(mod, `entry ${entry} returned no exports`)
  })
}

test('the chart renders on the server, with and without a theme', async () => {
  const { AstroneumChart } = await loadRoot()
  const props = {
    symbol: { ticker: 'AAA' },
    period: { multiplier: 1, timespan: 'minute', text: '1m' } as const,
    datafeed: { searchSymbols: async () => [], getHistoryData: async () => [], subscribe: () => {}, unsubscribe: () => {} }
  }
  assert.match(renderToString(createElement(AstroneumChart, props)), /data-theme="light"/)
  for (const theme of ['dark', 'high-contrast']) {
    assert.match(renderToString(createElement(AstroneumChart, { ...props, theme })), new RegExp(`data-theme="${theme}"`))
  }
})

test('root entry exposes the documented top-level API', async () => {
  const mod = await loadRoot()
  const expected = [
    'AstroneumChart',
    'DefaultDatafeed',
    'WebSocketDatafeed',
    'MultiChartLayout',
    'BarReplay',
    'AlertManager',
    'WatchlistManager',
    'PortfolioTracker',
    'PerformanceMode',
    'ScriptEngine',
    'DrawingTemplates',
    'loadLocales',
    'createStandardCryptoDatafeed',
    'STANDARD_CRYPTO_SYMBOLS',
    'DATAFEED_ERROR_EVENT',
    'EventBus',
    'TickAnimator',
    'RingBuffer',
    'registerIndicatorPlugin',
  ]
  for (const name of expected) {
    assert.ok(name in mod, `expected export "${name}" missing from root entry`)
  }
})
