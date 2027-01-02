import type { AstroneumOptions, CandleData, DataLoader, Datafeed, Period, SymbolInfo } from '@/types'
import type { HistoryCache } from '@/datafeed/HistoryCache'

import { subscribeLiveBars } from './liveBars'
import { heikinAshi, heikinAshiBar } from './PerformanceMode'

const BARS_PER_REQUEST = 500
/** What TradingView calculates at least, so that strategies and running totals agree. */
const DEFAULT_SCRIPT_BARS = 5000

/**
 * An empty answer may be a weekend or a holiday instead of the end of the
 * history: 500 one-minute bars are only eight hours. Wider windows are tried
 * before the chart stops asking for older bars.
 */
const WINDOW_FACTORS = [1, 4, 16]

const MS_PER: Partial<Record<Period['timespan'], number>> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000
}

/** The start of the period that contains `toTimestamp`, and the start of the one `count` bars earlier. */
export function adjustFromTo(period: Period, toTimestamp: number, count: number): [from: number, to: number] {
  const unit = MS_PER[period.timespan]
  if (unit !== undefined) {
    const to = toTimestamp - (toTimestamp % unit)
    return [to - count * period.multiplier * unit, to]
  }
  if (period.timespan === 'week') {
    // Pure integer week alignment — epoch 1970-01-01 was a Thursday.
    // Shift by 3 days so Monday=0, then floor-align to week start.
    const dayMs = 86_400_000
    const weekMs = 7 * dayMs
    const mondayEpoch = 3 * dayMs  // Days from Unix epoch to first Monday
    const alignedMs = toTimestamp + mondayEpoch
    const to = alignedMs - (alignedMs % weekMs) - mondayEpoch
    return [to - count * period.multiplier * weekMs, to]
  }
  const date = new Date(toTimestamp)
  if (period.timespan === 'month') {
    const to = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
    const months = date.getUTCFullYear() * 12 + date.getUTCMonth() - count * period.multiplier
    return [Date.UTC(Math.floor(months / 12), months % 12, 1), to]
  }
  const to = Date.UTC(date.getUTCFullYear(), 0, 1)
  return [Date.UTC(date.getUTCFullYear() - count * period.multiplier, 0, 1), to]
}

/** Turns live bars into Heikin-Ashi bars that continue the loaded ones. */
class HeikinAshiStream {
  private _finished: CandleData | null = null
  private _current: CandleData | null = null

  reset(bars: CandleData[]): void {
    this._current = bars[bars.length - 1] ?? null
    this._finished = bars[bars.length - 2] ?? null
  }

  next(bar: CandleData): CandleData {
    if (this._current !== null && bar.timestamp > this._current.timestamp) this._finished = this._current
    this._current = heikinAshiBar(bar, this._finished)
    return this._current
  }
}

/** Is `ticker` a name of this symbol? The exchange may be part of the name on either side. */
function isSymbol(symbol: SymbolInfo, ticker: string): boolean {
  const name = ticker.toUpperCase()
  const own = symbol.ticker.toUpperCase()
  const bare = own.slice(own.indexOf(':') + 1)
  return name === own || name === bare || name === `${symbol.exchange ?? ''}:${bare}`.toUpperCase()
}

/** Finds a symbol by the name a script uses for it, such as 'BTCUSDT' or 'BINANCE:BTCUSDT'. */
async function findSymbol(datafeed: Datafeed, ticker: string): Promise<SymbolInfo> {
  for (const search of new Set([ticker, ticker.slice(ticker.indexOf(':') + 1)])) {
    const found = (await datafeed.searchSymbols(search)).find(symbol => isSymbol(symbol, ticker))
    if (found !== undefined) return found
  }
  throw new Error('the datafeed does not know this symbol')
}

export interface ChartDataLoaderOptions {
  datafeed: Datafeed
  historyCache?: AstroneumOptions['historyCache']
  /** Read for every load, so that the style can change while the chart is open. */
  getBarStyle: () => AstroneumOptions['barStyle']
  onLoadingChange: (loading: boolean) => void
  scriptBars?: number
}

/** Connects a Datafeed to the engine: history with an optional cache, live bars, and the bar style. */
export function createChartDataLoader({ datafeed, historyCache: cacheOption, getBarStyle, onLoadingChange, scriptBars = DEFAULT_SCRIPT_BARS }: ChartDataLoaderOptions): { loader: DataLoader; dispose: () => void } {
  // Loaded on first use so charts without a cache never download the module.
  let historyCache: Promise<HistoryCache | null> | null = null
  const getHistoryCache = async (): Promise<HistoryCache | null> => {
    if (cacheOption === undefined || cacheOption === false) return null
    historyCache ??= import('@/datafeed/HistoryCache')
      .then(({ HistoryCache }) => HistoryCache.createDefault(cacheOption === true ? {} : cacheOption))
      .catch(() => null)
    return await historyCache
  }

  // Bumped by every initial load (symbol or period change). A response that
  // arrives after a newer initial load started is dropped, so a slow answer
  // for the previous symbol can't replace the new symbol's bars.
  let latestGeneration = 0
  let heikinAshiStream: HeikinAshiStream | null = null
  let stopLiveBars: (() => void) | null = null
  let chartSymbol: SymbolInfo | null = null
  /** Start of the newest bar on the chart. */
  let newestBar = -Infinity
  const symbols = new Map<string, Promise<SymbolInfo>>()
  /** Finds each symbol once. One that was not found is looked for again. */
  const requestSymbol = async (ticker: string): Promise<SymbolInfo> => {
    if (chartSymbol !== null && isSymbol(chartSymbol, ticker)) return chartSymbol
    let found = symbols.get(ticker)
    if (found === undefined) {
      found = findSymbol(datafeed, ticker)
      symbols.set(ticker, found)
      found.catch(() => { symbols.delete(ticker) })
    }
    return await found
  }

  const loader: DataLoader = {
    getBars: async ({ type, timestamp, symbol, period, callback }) => {
      if (type !== 'init' && type !== 'forward') {
        // Bars newer than the latest arrive through the subscription, never as
        // history. Answer anyway: the engine stays in its loading state until
        // the callback runs, which would block loading older history.
        callback([], false)
        return
      }
      const isInit = type === 'init'
      if (isInit) chartSymbol = symbol
      const generation = isInit ? ++latestGeneration : latestGeneration
      const isCurrent = (): boolean => generation === latestGeneration
      onLoadingChange(true)
      try {
        // Also the point where a symbol and a period that change together
        // become one request: the first of the two loads ends here.
        const cache = await getHistoryCache()
        if (!isCurrent()) return

        const fetch = async (from: number, to: number): Promise<CandleData[]> => await datafeed.getHistoryData(symbol, period, from, to)
        const anchor = isInit ? undefined : timestamp ?? undefined
        // Up to this moment, so that the bar in progress is part of it, or up to
        // the oldest bar on the chart.
        const to = anchor === undefined ? Date.now() : anchor - 1

        let bars: CandleData[] = []
        let oldestFrom = Infinity
        for (const factor of WINDOW_FACTORS) {
          const aligned = adjustFromTo(period, to, BARS_PER_REQUEST * factor)[0]
          const from = factor === 1 ? aligned : Math.max(aligned, 0) // exchanges refuse times before 1970
          if (from >= oldestFrom) break
          oldestFrom = from
          bars = cache !== null
            ? await cache.load({ type, symbol, period, from, to, anchor, count: BARS_PER_REQUEST, fetch })
            : await fetch(from, to)
          if (!isCurrent()) return
          if (anchor !== undefined) {
            // A datafeed that ignores the range would repeat its bars for ever.
            bars = bars.filter(bar => bar.timestamp < anchor)
          }
          if (bars.length > 0) break
        }

        if (isInit) newestBar = bars[bars.length - 1]?.timestamp ?? -Infinity
        const useHeikinAshi = getBarStyle() === 'heikin_ashi'
        if (useHeikinAshi) bars = heikinAshi(bars)
        if (isInit) {
          heikinAshiStream = useHeikinAshi ? new HeikinAshiStream() : null
          heikinAshiStream?.reset(bars)
        }
        callback(bars, bars.length > 0)
      } finally {
        // A newer load shows the indicator for itself.
        if (isCurrent()) onLoadingChange(false)
      }
    },
    subscribeBar: ({ symbol, period, callback }) => {
      stopLiveBars?.()
      // An app that was opened offline has no bars yet and gets the usual number later.
      const since = newestBar > -Infinity ? newestBar : adjustFromTo(period, Date.now(), BARS_PER_REQUEST)[0]
      stopLiveBars = subscribeLiveBars(datafeed, symbol, period, since, bar => {
        // Another chart of the same series may have been missing bars that this one has.
        if (bar.timestamp < newestBar) return
        newestBar = bar.timestamp
        callback(heikinAshiStream === null ? bar : heikinAshiStream.next(bar))
      })
    },
    unsubscribeBar: () => {
      stopLiveBars?.()
      stopLiveBars = null
    },
    requestBars: async ({ ticker, period, from, to, standard }) => {
      const symbol = await requestSymbol(ticker)
      const bars = await datafeed.getHistoryData(symbol, period, from, to)
      // They are joined to the bars of the chart, so they have to be of the same kind.
      return symbol === chartSymbol && standard !== true && getBarStyle() === 'heikin_ashi' ? heikinAshi(bars) : bars
    },
    requestSymbol,
    scriptBars,
    barStyle: () => getBarStyle() ?? 'candle'
  }

  return {
    loader,
    dispose: () => {
      latestGeneration++
      stopLiveBars?.()
      stopLiveBars = null
    }
  }
}
