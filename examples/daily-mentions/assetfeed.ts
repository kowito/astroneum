// Loads daily mention counts and sentiment labels from the AssetFeed API
// (https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=astroneum).
// Run it on a server: the API key
// must not reach the browser.

export type AssetClass = 'crypto' | 'stock' | 'etf' | 'forex' | 'commodity'

export interface MentionsDay {
  /** UTC day, YYYY-MM-DD */
  date: string
  /** null when there is no count for the day */
  mentions: number | null
  /** Sentiment index label, null when the day has no index value */
  label: string | null
}

export interface DailyMentions {
  /** The chart ticker these counts belong to */
  ticker: string
  days: MentionsDay[]
}

export interface LoadOptions {
  apiKey: string
  assetClass: AssetClass
  /** A coin or commodity slug (bitcoin), a stock or ETF ticker (AAPL) or a forex pair (EUR-USD) */
  identifier: string
  /** Ticker of the chart symbol, when it differs from the identifier (BTCUSDT) */
  ticker?: string
  /** Days of history to ask for, 7 by default. A key may not include a longer window. */
  days?: number
  fetch?: typeof globalThis.fetch
}

const BASE_URL = 'https://api.assetfeed.com/api/v2'

interface Reply<T> {
  success?: boolean
  data?: T
  error?: { message?: string }
}

// What the page can show to its user when a call is refused
function refusal (endpoint: string, status: number, reason = ''): string {
  const what = status === 401
    ? 'AssetFeed did not accept the API key (401).'
    : status === 402 || status === 429
      ? `AssetFeed request limit reached (${status}). Try again later.`
      : status === 403
        ? 'AssetFeed refused the request (403).'
        : `AssetFeed ${endpoint} failed (${status}).`
  return `${what} ${reason}`.trim()
}

export async function loadDailyMentions ({
  apiKey,
  assetClass,
  identifier,
  ticker = identifier,
  days = 7,
  fetch = globalThis.fetch
}: LoadOptions): Promise<DailyMentions> {
  if (!apiKey) {
    throw new Error('AssetFeed API key is missing. Set ASSETFEED_API_KEY.')
  }

  async function get<T> (endpoint: string, params: Record<string, string>): Promise<T | null> {
    const query = new URLSearchParams({ class: assetClass, identifier, days: String(days), ...params })
    const response = await fetch(`${BASE_URL}/${endpoint}?${query.toString()}`, {
      headers: { 'X-Api-Token': apiKey, Accept: 'application/json' }
    })
    const reply = await response.json().catch(() => ({})) as Reply<T>

    // 422: the asset has no data of this kind
    if (response.status === 422 && endpoint === 'get_market_index') return null
    if (!response.ok || reply.success !== true || reply.data === undefined) {
      throw new Error(refusal(endpoint, response.status, reply.error?.message))
    }
    return reply.data
  }

  const chart = await get<{ series: Array<{ date: string, value: number | null }> }>(
    'get_chart_data', { kind: 'mentions' }
  )
  const index = await get<{ series: Array<{ day: string, value: number | null, label: string | null }> }>(
    'get_market_index', {}
  )

  const labels = new Map(
    (index?.series ?? []).map(row => [row.day, row.value === null ? null : row.label])
  )

  return {
    ticker,
    days: (chart?.series ?? []).map(row => ({
      date: row.date,
      mentions: row.value,
      label: labels.get(row.date) ?? null
    }))
  }
}

/**
 * The same load, kept in memory for maxAgeMs (six hours by default), so that page
 * views share one answer. A failed load is not kept.
 */
export function cachedDailyMentions (
  options: LoadOptions,
  maxAgeMs = 6 * 3_600_000
): () => Promise<DailyMentions> {
  let loaded: { at: number, reply: Promise<DailyMentions> } | undefined

  return async () => {
    if (loaded === undefined || Date.now() - loaded.at >= maxAgeMs) {
      const entry = { at: Date.now(), reply: loadDailyMentions(options) }
      loaded = entry
      entry.reply.catch(() => { if (loaded === entry) loaded = undefined })
    }
    return await loaded.reply
  }
}
