// Tests examples/daily-mentions. The example imports the package by name, so it
// runs against the built library: `pnpm build` first (`pnpm verify` does).
// Every API reply here is mocked and the numbers are invented.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getSupportedIndicators, type CandleData, type ChartPluginContext } from 'astroneum'

import { cachedDailyMentions, loadDailyMentions, type DailyMentions } from '../../examples/daily-mentions/assetfeed'
import { dailyMentionsPlugin, mentionsRows, toneColor } from '../../examples/daily-mentions/mentionsPane'

const DAY = 86_400_000
const HOUR = 3_600_000
const TODAY = Math.floor(Date.now() / DAY) * DAY
const isoDay = (daysAgo: number): string => new Date(TODAY - daysAgo * DAY).toISOString().slice(0, 10)

// Seven days that end the day before yesterday, oldest first
const DATES = [8, 7, 6, 5, 4, 3, 2].map(isoDay)
const COUNTS = [120, 140, 0, null, 180, 160, 200]
const LABELS = ['Very bearish', 'Bearish', 'Neutral', null, 'Bullish', 'Very bullish', 'Neutral']

const chartReply = {
  success: true,
  data: { kind: 'mentions', days: 7, series: DATES.map((date, i) => ({ date, value: COUNTS[i] })) }
}
const indexReply = {
  success: true,
  data: {
    days: 7,
    series: DATES.map((day, i) => ({ day, value: LABELS[i] === null ? null : 50, label: LABELS[i] }))
  }
}

function mockFetch (index: unknown = indexReply, indexStatus = 200) {
  const calls: Array<{ url: URL, headers: Record<string, string> }> = []
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    calls.push({ url, headers: init?.headers as Record<string, string> })
    return url.pathname.endsWith('/get_chart_data')
      ? new Response(JSON.stringify(chartReply), { status: 200 })
      : new Response(JSON.stringify(index), { status: indexStatus })
  }
  return { fetch, calls }
}

const load = (fetch: typeof globalThis.fetch): Promise<DailyMentions> => loadDailyMentions({
  apiKey: 'test-key', assetClass: 'crypto', identifier: 'bitcoin', ticker: 'BTCUSDT', fetch
})

const candles = (times: number[]): CandleData[] =>
  times.map(timestamp => ({ timestamp, open: 1, high: 2, low: 1, close: 2 }))

// Ten daily candles up to today
const DAILY = candles([9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map(ago => TODAY - ago * DAY))

describe('loadDailyMentions', () => {
  it('asks for seven days and sends the key in a header', async () => {
    const { fetch, calls } = mockFetch()
    const result = await load(fetch)

    assert.deepEqual(calls.map(call => call.url.pathname), ['/api/v2/get_chart_data', '/api/v2/get_market_index'])
    for (const call of calls) {
      assert.equal(call.url.searchParams.get('days'), '7')
      assert.equal(call.url.searchParams.get('class'), 'crypto')
      assert.equal(call.url.searchParams.get('identifier'), 'bitcoin')
      assert.equal(call.headers['X-Api-Token'], 'test-key')
      assert.ok(!call.url.href.includes('test-key'))
    }
    assert.equal(calls[0].url.searchParams.get('kind'), 'mentions')
    assert.equal(result.ticker, 'BTCUSDT')
    assert.equal(result.days.length, 7)
    assert.deepEqual(result.days[6], { date: DATES[6], mentions: 200, label: 'Neutral' })
  })

  it('keeps a null day null instead of zero', async () => {
    const result = await load(mockFetch().fetch)

    assert.deepEqual(result.days[3], { date: DATES[3], mentions: null, label: null })
    assert.equal(result.days[2].mentions, 0)
  })

  it('ignores a label that comes with a null index value', async () => {
    const index = { success: true, data: { series: [{ day: DATES[6], value: null, label: 'Bullish' }] } }
    const result = await load(mockFetch(index).fetch)

    assert.equal(result.days[6].label, null)
  })

  it('keeps the counts when the asset has no index', async () => {
    const error = { success: false, error: { code: 'no_data', message: 'No index for this asset.' } }
    const result = await load(mockFetch(error, 422).fetch)

    assert.equal(result.days[6].mentions, 200)
    assert.equal(result.days[6].label, null)
  })

  it('reports an API error', async () => {
    const error = { success: false, error: { message: 'Too many requests.' } }

    await assert.rejects(load(mockFetch(error, 429).fetch), /429\).*Too many requests/)
  })

  it('asks for a longer window only when told to', async () => {
    const { fetch, calls } = mockFetch()
    await loadDailyMentions({ apiKey: 'test-key', assetClass: 'crypto', identifier: 'bitcoin', days: 30, fetch })

    assert.deepEqual(calls.map(call => call.url.searchParams.get('days')), ['30', '30'])
  })

  it('says in plain words why a call was refused', async () => {
    const error = { success: false, error: { message: 'Reason from the API.' } }
    const cases: Array<[number, RegExp]> = [
      [401, /did not accept the API key \(401\)\. Reason from the API/],
      [402, /request limit reached \(402\)/],
      [429, /request limit reached \(429\)/],
      [403, /refused the request \(403\)\. Reason from the API/]
    ]

    for (const [status, message] of cases) {
      const fetch = async (): Promise<Response> => new Response(JSON.stringify(error), { status })
      await assert.rejects(load(fetch), message)
    }
  })

  it('needs a key before it calls the API', async () => {
    const { fetch, calls } = mockFetch()

    await assert.rejects(
      loadDailyMentions({ apiKey: '', assetClass: 'crypto', identifier: 'bitcoin', fetch }),
      /ASSETFEED_API_KEY/
    )
    assert.equal(calls.length, 0)
  })
})

describe('cachedDailyMentions', () => {
  const options = { apiKey: 'test-key', assetClass: 'crypto' as const, identifier: 'bitcoin' }

  it('answers repeated calls from memory for six hours', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: TODAY })
    const { fetch, calls } = mockFetch()
    const get = cachedDailyMentions({ ...options, fetch })

    await Promise.all([get(), get()])
    t.mock.timers.setTime(TODAY + 5 * HOUR)
    await get()
    assert.equal(calls.length, 2)

    t.mock.timers.setTime(TODAY + 7 * HOUR)
    await get()
    assert.equal(calls.length, 4)
  })

  it('does not keep a failure', async () => {
    let fail = true
    const { fetch } = mockFetch()
    const get = cachedDailyMentions({
      ...options,
      fetch: async (input, init) => fail ? new Response('{}', { status: 429 }) : await fetch(input, init)
    })

    await assert.rejects(get(), /429/)
    fail = false
    assert.equal((await get()).days.length, 7)
  })
})

describe('mentions pane', () => {
  it('puts each count under the candle of the same UTC day', async () => {
    const rows = mentionsRows(DAILY, await load(mockFetch().fetch), 'BTCUSDT')

    assert.equal(rows.length, DAILY.length)
    assert.deepEqual(rows.map(row => row.mentions), [
      undefined, 120, 140, 0, undefined, 180, 160, 200, undefined, undefined
    ])
    assert.equal(rows[7].label, 'Neutral')
  })

  it('stays blank on intraday, weekly and mixed up candles', async () => {
    const mentions = await load(mockFetch().fetch)
    const intraday = candles([0, 1, 2, 3].map(i => TODAY - 2 * DAY + i * HOUR))
    const weekly = candles([2, 1, 0].map(i => TODAY - 2 * DAY - i * 7 * DAY))

    for (const data of [intraday, weekly, candles([TODAY - 2 * DAY])]) {
      assert.deepEqual(mentionsRows(data, mentions, 'BTCUSDT'), data.map(() => ({})))
    }
  })

  it('works on daily candles that skip weekends', async () => {
    const times = [TODAY - 7 * DAY, TODAY - 6 * DAY, TODAY - 3 * DAY, TODAY - 2 * DAY]
    const rows = mentionsRows(candles(times), await load(mockFetch().fetch), 'BTCUSDT')

    assert.deepEqual(rows.map(row => row.mentions), [140, 0, 160, 200])
  })

  it('stays blank when the chart shows another symbol', async () => {
    const rows = mentionsRows(DAILY, await load(mockFetch().fetch), 'ETHUSDT')

    assert.deepEqual(rows, DAILY.map(() => ({})))
  })

  it('colours bars by the index label', () => {
    assert.equal(toneColor('Bullish'), toneColor('Very bullish'))
    assert.equal(toneColor('Bearish'), toneColor('Very bearish'))
    assert.equal(new Set(['Bullish', 'Bearish', 'Neutral', null].map(toneColor)).size, 4)
  })

  it('adds no pane when no day has a count', () => {
    const created: unknown[] = []
    const chart = { createIndicator: (value: unknown) => { created.push(value); return 'id' } }
    const plugin = dailyMentionsPlugin({ ticker: 'BTCUSDT', days: [{ date: DATES[0], mentions: null, label: null }] })

    plugin.onInit?.({ chart } as unknown as ChartPluginContext)
    assert.equal(created.length, 0)
  })

  it('adds the pane to a chart and removes it again', async () => {
    const created: Array<{ name: string }> = []
    const removed: Array<{ name: string }> = []
    const chart = {
      createIndicator: (value: { name: string }) => { created.push(value); return 'id' },
      removeIndicator: (filter: { name: string }) => { removed.push(filter); return true },
      getSymbol: () => ({ ticker: 'BTCUSDT' })
    }

    const plugin = dailyMentionsPlugin(await load(mockFetch().fetch))
    const dispose = plugin.onInit?.({ chart } as unknown as ChartPluginContext)
    assert.ok(getSupportedIndicators().includes('ASSETFEED_MENTIONS'))
    assert.equal(created[0].name, 'ASSETFEED_MENTIONS')

    assert.ok(typeof dispose === 'function')
    dispose()
    assert.deepEqual(removed, [{ name: 'ASSETFEED_MENTIONS' }])
  })
})
