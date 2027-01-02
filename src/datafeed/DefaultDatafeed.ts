import { type Datafeed, type SymbolInfo, type Period, type DatafeedSubscribeCallback, type CandleData } from '@/types'
import { asPrice, asVolume, asTimestamp } from '@/utils'

import { mergeBar } from './catchUp'
import { TickAnimator } from '@/engine/common/TickAnimator'

// ---------------------------------------------------------------------------
// Polygon.io REST response shapes
// ---------------------------------------------------------------------------
interface PolygonTickerResult {
  ticker: string
  name: string
  market: string
  primary_exchange: string
  currency_name?: string
  /** Codes of the two currencies of a pair. */
  currency_symbol?: string
  base_currency_symbol?: string
  type: string
}

interface PolygonTickersResponse {
  status: string
  results?: PolygonTickerResult[]
}

interface PolygonAggBar {
  t: number   // open timestamp (ms)
  o: number   // open
  h: number   // high
  l: number   // low
  c: number   // close
  v?: number  // volume (indices have none)
  vw?: number // volume-weighted average price
}

interface PolygonAggsResponse {
  status: string
  /** Minute or day aggregates read to build the response; this is what `limit` counts. */
  queryCount?: number
  results?: PolygonAggBar[]
}

// ---------------------------------------------------------------------------
// Polygon.io WebSocket message shapes
// ---------------------------------------------------------------------------
interface PolygonStatusMessage {
  ev: 'status'
  status: string
  message?: string
}

/** One second of trading (`A`, `XAS` and `CAS` events). */
interface PolygonSecondAgg {
  ev: string
  sym?: string  // stocks, options, indices
  pair?: string // crypto, forex
  s: number     // start of the second (ms)
  o: number
  h: number
  l: number
  c: number
  v?: number
  vw?: number
}

type PolygonMessage = PolygonStatusMessage | PolygonSecondAgg

function isStatusMessage(msg: PolygonMessage): msg is PolygonStatusMessage {
  return msg.ev === 'status'
}

// ---------------------------------------------------------------------------
// Live streams — one socket per asset class
// ---------------------------------------------------------------------------
interface Stream {
  url: string
  /** Event name of the per-second aggregates. */
  event: string
}

// Polygon has no delayed host for crypto and forex.
const STOCKS: Stream = { url: 'wss://delayed.polygon.io/stocks', event: 'A' }
const STREAMS_BY_PREFIX: Record<string, Stream> = {
  O: { url: 'wss://delayed.polygon.io/options', event: 'A' },
  I: { url: 'wss://delayed.polygon.io/indices', event: 'A' },
  X: { url: 'wss://socket.polygon.io/crypto', event: 'XAS' },
  C: { url: 'wss://socket.polygon.io/forex', event: 'CAS' },
}

/** The stream that carries a ticker, and the name the ticker has there. */
function resolveStream(ticker: string): { stream: Stream; instrument: string } {
  const prefix = /^([A-Z]):(.+)$/.exec(ticker)
  const stream = prefix === null ? undefined : STREAMS_BY_PREFIX[prefix[1]]
  if (prefix === null || stream === undefined) return { stream: STOCKS, instrument: ticker }
  if (stream.event === 'A') return { stream, instrument: ticker }
  // REST says X:BTCUSD and C:EURUSD where the stream says BTC-USD and EUR-USD.
  const pair = /^(.+?)[-/]?(USDT|USDC|.{3})$/.exec(prefix[2])
  return { stream, instrument: pair === null ? prefix[2] : `${pair[1]}-${pair[2]}` }
}

// ---------------------------------------------------------------------------
// Building the chart's bar from seconds
// ---------------------------------------------------------------------------
const FIXED_PERIOD_MS: Partial<Record<Period['timespan'], number>> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
}

/** Where periods are counted from when no bar is known. Polygon weeks start on Sunday. */
function defaultAnchor(period: Period): number {
  return period.timespan === 'week' ? Date.UTC(1970, 0, 4) : 0
}

/**
 * Start of the bar that holds `time`, counted from `anchor`, a known bar start.
 * Counting from a bar Polygon sent keeps its day boundaries, which for US stocks
 * are midnight in New York and not in UTC.
 */
function barStart(period: Period, anchor: number, time: number): number {
  const fixed = FIXED_PERIOD_MS[period.timespan]
  if (fixed !== undefined) {
    const step = fixed * period.multiplier
    return anchor + Math.floor((time - anchor) / step) * step
  }
  const months = period.multiplier * (period.timespan === 'year' ? 12 : 1)
  const from = new Date(anchor)
  const shifted = (n: number): number => new Date(anchor).setUTCMonth(from.getUTCMonth() + n * months)
  const to = new Date(time)
  const elapsed = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth()
  const n = Math.floor(elapsed / months)
  // The anchor's time of day can put `time` just before the start found by month alone.
  return shifted(n) <= time ? shifted(n) : shifted(n - 1)
}

interface LiveSubscription {
  stream: Stream
  instrument: string
  period: Period
  /** The bar being formed; seeded from history so its open, extremes and volume are right. */
  bar: CandleData | null
  /** Seconds were missed, so the bar needs a new seed. */
  stale: boolean
  onReconnect: (() => void) | undefined
  animator: TickAnimator
}

interface Connection {
  ws: WebSocket | null
  authenticated: boolean
  /** The connection was lost and there is no new one yet. */
  dropped: boolean
  reconnectDelay: number
  reconnectTimer?: ReturnType<typeof setTimeout>
  subscriptions: Map<string, LiveSubscription>
}

/** The most base aggregates Polygon reads per request. Its default of 5000 cuts windows short. */
const MAX_BASE_AGGREGATES = 50_000
const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 30_000

const NEW_YORK_MARKETS = new Set(['stocks', 'otc', 'options', 'indices'])

function seriesKey(symbol: SymbolInfo, period: Period): string {
  return `${symbol.ticker}|${period.multiplier}${period.timespan}`
}

/**
 * Polygon.io datafeed: history and symbol search over REST, live bars built from
 * the per-second aggregates of its WebSocket streams.
 */
export default class DefaultDatafeed implements Datafeed {
  readonly #apiKey: string
  /** Live connections by stream URL. Polygon allows one per asset class. */
  private readonly _connections = new Map<string, Connection>()
  /** Newest bar loaded per series. */
  private readonly _newestBars = new Map<string, CandleData>()

  constructor(apiKey: string) {
    this.#apiKey = apiKey
  }

  async searchSymbols(search?: string): Promise<SymbolInfo[]> {
    const url = new URL('https://api.polygon.io/v3/reference/tickers')
    url.searchParams.set('active', 'true')
    if (search) url.searchParams.set('search', search)

    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${this.#apiKey}` }
    })
    if (!response.ok) throw new Error(`[DefaultDatafeed] searchSymbols failed: ${response.status}`)
    const result: PolygonTickersResponse = await response.json() as PolygonTickersResponse

    return (result.results ?? []).map((data): SymbolInfo => ({
      ticker: data.ticker,
      name: data.name,
      shortName: data.ticker,
      market: data.market,
      exchange: data.primary_exchange,
      priceCurrency: (data.currency_symbol ?? data.currency_name)?.toUpperCase(),
      ...(data.base_currency_symbol !== undefined ? { baseCurrency: data.base_currency_symbol } : {}),
      type: data.type,
      // Crypto and forex trade around the clock and go by UTC.
      ...(NEW_YORK_MARKETS.has(data.market) ? { timezone: 'America/New_York' } : {}),
      // Currency pairs are quoted in tenths of a pip.
      ...(data.market === 'fx' ? { pricePrecision: data.currency_symbol === 'JPY' ? 3 : 5 } : {}),
      // Intraday bars also cover the time before and after the regular hours.
      ...(data.market === 'stocks' ? { session: '0400-2000', regularSession: '0930-1600' } : {})
    }))
  }

  async getHistoryData(symbol: SymbolInfo, period: Period, from: number, to: number): Promise<CandleData[]> {
    const url = new URL(
      `https://api.polygon.io/v2/aggs/ticker/${symbol.ticker}/range/${period.multiplier}/${period.timespan}/${Math.floor(from)}/${Math.floor(to)}`
    )
    // Newest first, so a response that hits the limit loses its oldest bars.
    url.searchParams.set('sort', 'desc')
    url.searchParams.set('limit', `${MAX_BASE_AGGREGATES}`)

    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${this.#apiKey}` }
    })
    if (!response.ok) throw new Error(`[DefaultDatafeed] getHistoryData failed: ${response.status}`)
    const result: PolygonAggsResponse = await response.json() as PolygonAggsResponse

    const bars = (result.results ?? []).map((data): CandleData => ({
      timestamp: asTimestamp(data.t),
      open: asPrice(data.o),
      high: asPrice(data.h),
      low: asPrice(data.l),
      close: asPrice(data.c),
      volume: asVolume(data.v ?? 0),
      turnover: asVolume((data.v ?? 0) * (data.vw ?? data.c))
    })).reverse()
    // At the limit, the oldest bar may be built from part of its aggregates only.
    if ((result.queryCount ?? 0) >= MAX_BASE_AGGREGATES && bars.length > 1) bars.shift()

    const newest = bars[bars.length - 1]
    if (newest !== undefined) {
      const key = seriesKey(symbol, period)
      const known = this._newestBars.get(key)
      if (known === undefined || newest.timestamp >= known.timestamp) this._newestBars.set(key, newest)
      this._connections.forEach(({ subscriptions }) => {
        const live = subscriptions.get(key)
        if (live === undefined || !live.stale) return
        if (live.bar !== null && live.bar.timestamp > newest.timestamp) return // an older window
        live.stale = false
        live.bar = live.bar?.timestamp === newest.timestamp ? mergeBar(newest, live.bar) : newest
      })
    }
    return bars
  }

  /**
   * Stream live bars for a symbol and period. Polygon pushes one aggregate per
   * second of trading, which is folded into the period's current bar here.
   */
  subscribe(symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, onReconnect?: () => void): void {
    this.unsubscribe(symbol, period)

    const key = seriesKey(symbol, period)
    const { stream, instrument } = resolveStream(symbol.ticker)
    let connection = this._connections.get(stream.url)
    if (connection === undefined) {
      connection = { ws: null, authenticated: false, dropped: false, reconnectDelay: RECONNECT_BASE_MS, subscriptions: new Map() }
      this._connections.set(stream.url, connection)
    }
    const shared = this._isStreamed(connection, instrument)
    connection.subscriptions.set(key, {
      stream,
      instrument,
      period,
      bar: this._newestBars.get(key) ?? null,
      stale: false,
      onReconnect,
      // Smooths the last bar's close, high and low so rapid updates don't jump.
      animator: new TickAnimator(callback),
    })
    if (connection.ws === null) {
      if (connection.reconnectTimer === undefined) this._connect(stream.url, connection)
    } else if (connection.authenticated && !shared) {
      // Before authentication this waits: every subscription is sent on auth_success.
      this._send(connection, 'subscribe', `${stream.event}.${instrument}`)
    }
  }

  unsubscribe(symbol: SymbolInfo, period: Period): void {
    const key = seriesKey(symbol, period)
    const { stream, instrument } = resolveStream(symbol.ticker)
    const connection = this._connections.get(stream.url)
    const subscription = connection?.subscriptions.get(key)
    if (connection === undefined || subscription === undefined) return

    subscription.animator.cancel()
    connection.subscriptions.delete(key)
    if (connection.subscriptions.size === 0) {
      this._close(stream.url, connection)
    } else if (connection.authenticated && !this._isStreamed(connection, instrument)) {
      this._send(connection, 'unsubscribe', `${stream.event}.${instrument}`)
    }
  }

  private _isStreamed(connection: Connection, instrument: string): boolean {
    return [...connection.subscriptions.values()].some(s => s.instrument === instrument)
  }

  private _send(connection: Connection, action: string, params: string): void {
    connection.ws?.send(JSON.stringify({ action, params }))
  }

  private _connect(url: string, connection: Connection): void {
    const ws = new WebSocket(url)
    connection.ws = ws
    connection.authenticated = false

    ws.onopen = (): void => {
      this._send(connection, 'auth', this.#apiKey)
    }

    ws.onmessage = (event: MessageEvent<string>): void => {
      let parsed: unknown
      try {
        parsed = JSON.parse(event.data)
      } catch {
        return // not a Polygon message
      }
      // Runtime type guard — reject non-array payloads from compromised endpoints
      if (!Array.isArray(parsed)) return
      for (const msg of parsed as PolygonMessage[]) {
        if (isStatusMessage(msg)) this._onStatus(url, connection, msg)
        else this._onSecond(connection, msg)
      }
    }

    // Runs after an error as well
    ws.onclose = (): void => {
      connection.ws = null
      connection.authenticated = false
      connection.dropped = true
      const delay = connection.reconnectDelay
      connection.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS)
      connection.reconnectTimer = setTimeout(() => {
        connection.reconnectTimer = undefined
        this._connect(url, connection)
      }, delay)
    }
  }

  /** Drop a connection for good: no reconnect follows. */
  private _close(url: string, connection: Connection): void {
    clearTimeout(connection.reconnectTimer)
    const ws = connection.ws
    connection.ws = null
    if (ws !== null) {
      // close() reports back asynchronously, by which time a new connection may exist.
      ws.onopen = null
      ws.onmessage = null
      ws.onclose = null
      ws.close()
    }
    if (this._connections.get(url) === connection) this._connections.delete(url)
  }

  private _onStatus(url: string, connection: Connection, msg: PolygonStatusMessage): void {
    switch (msg.status) {
      case 'auth_success': {
        connection.authenticated = true
        connection.reconnectDelay = RECONNECT_BASE_MS
        const channels = new Set([...connection.subscriptions.values()].map(s => `${s.stream.event}.${s.instrument}`))
        if (channels.size > 0) this._send(connection, 'subscribe', [...channels].join(','))
        if (connection.dropped) {
          connection.dropped = false
          connection.subscriptions.forEach(subscription => {
            subscription.stale = true
            subscription.onReconnect?.()
          })
        }
        break
      }
      case 'auth_failed':
        // Retrying can't help: the key is wrong, or the plan has no access to this stream.
        console.error(`[DefaultDatafeed] no live data from ${url}: ${msg.message ?? 'authentication failed'}`)
        this._close(url, connection)
        break
      case 'error':
      case 'max_connections':
        console.error(`[DefaultDatafeed] ${url}: ${msg.message ?? msg.status}`)
        break
    }
  }

  private _onSecond(connection: Connection, msg: PolygonSecondAgg): void {
    // Forex pairs arrive as EUR/USD on some messages and EUR-USD on others.
    const instrument = msg.sym ?? msg.pair?.replace('/', '-')
    if (instrument === undefined || !Number.isFinite(msg.s) || !Number.isFinite(msg.c)) return
    connection.subscriptions.forEach(subscription => {
      if (subscription.instrument !== instrument || subscription.stream.event !== msg.ev) return
      const bar = subscription.bar
      const start = barStart(subscription.period, bar?.timestamp ?? defaultAnchor(subscription.period), msg.s)
      if (bar !== null && start < bar.timestamp) return // late: that bar is closed
      const volume = msg.v ?? 0
      const turnover = volume * (msg.vw ?? msg.c)
      const sameBar = bar !== null && bar.timestamp === start
      subscription.bar = {
        timestamp: asTimestamp(start),
        open: asPrice(sameBar ? bar.open : msg.o),
        high: asPrice(sameBar ? Math.max(bar.high, msg.h) : msg.h),
        low: asPrice(sameBar ? Math.min(bar.low, msg.l) : msg.l),
        close: asPrice(msg.c),
        volume: asVolume(volume + (sameBar ? bar.volume ?? 0 : 0)),
        turnover: asVolume(turnover + (sameBar ? bar.turnover ?? 0 : 0)),
      }
      subscription.animator.feed(subscription.bar)
    })
  }
}
