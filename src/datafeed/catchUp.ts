import type { CandleData, Datafeed, Period, SymbolInfo } from '@/types'

const ATTEMPTS = 3
const RETRY_DELAY_MS = 1_000
/** Live bars wait this long for the missed ones, then they go ahead without them. */
const MAX_WAIT_MS = 10_000

const sleep = async (ms: number): Promise<void> => { await new Promise(resolve => setTimeout(resolve, ms)) }

/**
 * One bar out of its two versions. The live one is newer, but a datafeed that
 * builds its bars from trades has only seen those since it reconnected.
 */
export function mergeBar (loaded: CandleData, live: CandleData): CandleData {
  return {
    ...loaded,
    ...live,
    open: loaded.open,
    high: Math.max(loaded.high, live.high),
    low: Math.min(loaded.low, live.low),
    volume: loaded.volume === undefined ? live.volume : Math.max(loaded.volume, live.volume ?? 0),
    turnover: loaded.turnover === undefined ? live.turnover : Math.max(loaded.turnover, live.turnover ?? 0)
  }
}

/** The bars from `from` until now. Empty when the datafeed can't provide them. */
async function loadSince (datafeed: Datafeed, symbol: SymbolInfo, period: Period, from: number, isCurrent: () => boolean): Promise<CandleData[]> {
  const load = async (to: number): Promise<CandleData[]> =>
    (await datafeed.getHistoryData(symbol, period, from, to))
      .filter(bar => bar.timestamp >= from && bar.timestamp <= to)
      .sort((a, b) => a.timestamp - b.timestamp)

  for (let attempt = 0; attempt < ATTEMPTS && isCurrent(); attempt++) {
    // Requests can still fail for a moment after the network is back.
    if (attempt > 0) await sleep(RETRY_DELAY_MS)
    try {
      let bars = await load(Date.now())
      // A long absence takes several responses, each of them cut at its oldest end.
      while (bars.length > 0 && bars[0].timestamp > from && isCurrent()) {
        const older = await load(bars[0].timestamp - 1)
        if (older.length === 0) break
        bars = older.concat(bars)
      }
      // The bar at `from` is part of the answer, so an empty one means that the request failed.
      if (bars.length > 0) return bars
    } catch {
      // tried again
    }
  }
  return []
}

/**
 * Starts live bars and returns the function that stops them. When the datafeed
 * reports that it reconnected, the bars since the newest known one are loaded
 * and delivered first: the last one before the connection dropped may have
 * changed after that, and others may have come and gone.
 *
 * @param since   Timestamp of the newest bar that is already loaded
 * @param deliver Receives one live bar at a time, or all missed ones together
 */
export function subscribeWithCatchUp (
  datafeed: Datafeed,
  symbol: SymbolInfo,
  period: Period,
  since: number | undefined,
  deliver: (bars: CandleData[]) => void
): () => void {
  let newest = since
  /** The latest version of each live bar that came in while missed ones are loading. */
  let held: Map<number, CandleData> | null = null

  const send = (bars: CandleData[]): void => {
    if (bars.length === 0) return
    newest = Math.max(newest ?? -Infinity, bars[bars.length - 1].timestamp)
    deliver(bars)
  }

  const catchUp = async (): Promise<void> => {
    const from = newest
    if (from === undefined) return
    // A connection that drops again starts over and keeps what is waiting.
    const waiting = new Map(held)
    held = waiting
    const isCurrent = (): boolean => held === waiting

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<CandleData[]>(resolve => { timer = setTimeout(() => { resolve([]) }, MAX_WAIT_MS) })
    const missed = await Promise.race([loadSince(datafeed, symbol, period, from, isCurrent), timeout])
    clearTimeout(timer)
    if (!isCurrent()) return

    held = null
    const bars = new Map(missed.map(bar => [bar.timestamp, bar]))
    waiting.forEach((live, timestamp) => {
      const loaded = bars.get(timestamp)
      bars.set(timestamp, loaded === undefined ? live : mergeBar(loaded, live))
    })
    send([...bars.values()].filter(bar => bar.timestamp >= from).sort((a, b) => a.timestamp - b.timestamp))
  }

  datafeed.subscribe(symbol, period, bar => {
    // Copied, because the datafeed may reuse the object it passes in.
    if (held !== null) held.set(bar.timestamp, { ...bar })
    else send([{ ...bar }])
  }, () => { void catchUp() })

  return () => {
    held = null
    datafeed.unsubscribe(symbol, period)
  }
}
