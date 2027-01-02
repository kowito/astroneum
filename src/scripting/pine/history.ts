import type { CandleData, Period } from '@/types'

/** Loads bars the chart does not have: another symbol, another timeframe, or an earlier time. */
export type RequestBars = (request: { ticker: string, period: Period, from: number, to: number, standard?: boolean }) => Promise<CandleData[]>

/** Requests for one range before settling for what came. */
const MAX_REQUESTS = 12
/** With fewer bars than this, a short answer is all there is, and not a limit of the datafeed. */
const LEAST_LIMIT = 200
/** A time without bars may be a holiday or a symbol that was paused, so earlier times are tried before giving up. */
const MAX_EMPTY = 3

const tidy = (bars: CandleData[]): CandleData[] =>
  bars.slice().sort((a, b) => a.timestamp - b.timestamp).filter((b, i, all) => i === 0 || b.timestamp !== all[i - 1].timestamp)

/** Load the bars of a range. Datafeeds may give only the newest ones of a long range; they are asked again for the rest. */
export async function loadRange (request: RequestBars, wanted: Parameters<RequestBars>[0]): Promise<CandleData[]> {
  const { from, to } = wanted
  let bars = tidy(await request(wanted))
  for (let i = 1; i < MAX_REQUESTS && bars.length >= LEAST_LIMIT && bars[0].timestamp - from > (to - from) / 5; i++) {
    const first = bars[0].timestamp
    const older = await request({ ...wanted, to: first - 1 }).then(tidy, () => [])
    const fresh = older.filter(b => b.timestamp < first)
    if (fresh.length === 0) break
    bars = fresh.concat(bars)
  }
  return bars
}

/** Load about this many bars from before a time, without a hole between them and it. `step` is the usual time from one to the next. */
async function loadBefore (request: RequestBars, wanted: { ticker: string, period: Period }, end: number, count: number, step: number): Promise<CandleData[]> {
  let bars: CandleData[] = []
  let first = end
  let empty = 0
  /** Most bars to ask for at once. */
  let most = Infinity
  for (let i = 0; i < MAX_REQUESTS && bars.length < count && first > 0; i++) {
    const span = Math.min(most, count - bars.length) * step * 1.05 * 4 ** empty
    const got = tidy(await request({ ...wanted, from: Math.max(0, Math.floor(first - span)), to: first - 1 })).filter(b => b.timestamp < first)
    if (got.length === 0) {
      if (++empty === MAX_EMPTY) break
      continue
    }
    // A datafeed that gives the oldest bars of a long range leaves a hole behind them. Ask for less.
    if (most === Infinity && first - got[got.length - 1].timestamp > span / 3) {
      most = 500
      continue
    }
    empty = 0
    bars = got.concat(bars)
    first = got[0].timestamp
  }
  return bars.slice(-count)
}

/** Bars from before those on the chart, so that scripts calculate as many as on TradingView. All scripts of a chart share them. */
class History {
  private bars: CandleData[] = []
  /** They reach up to this time. */
  private end = -Infinity
  private loading: Promise<void> | null = null
  private loaded = false

  constructor (private readonly request: RequestBars, private readonly wanted: { ticker: string, period: Period }, private readonly count: number) {}

  /** Load what is missing for a script that needs this many bars. Gives null when there is nothing to wait for. */
  missing (chart: CandleData[], need: number): Promise<void> | null {
    const first = chart[0].timestamp
    if (first > this.end) {
      // The chart was loaded anew and starts later than before.
      this.bars = []
      this.loaded = false
      this.loading = null
      this.end = first
    }
    if (this.loading !== null || this.loaded || chart.length >= Math.min(need, this.count)) return this.loading
    const last = chart[chart.length - 1].timestamp
    if (last === first) return null
    const { end } = this
    const loading = loadBefore(this.request, this.wanted, end, this.count - chart.length, (last - first) / (chart.length - 1))
      .catch((error: unknown) => {
        console.warn(`[Pine] Could not load older bars of ${this.wanted.ticker} (${error instanceof Error ? error.message : String(error)}); calculating with those on the chart`)
        return []
      })
      .then(bars => {
        if (this.loading !== loading) return
        this.bars = bars
        this.loaded = true
        this.loading = null
      })
    this.loading = loading
    return loading
  }

  /** The bars from before the first one on the chart. */
  before (chart: CandleData[]): CandleData[] {
    const first = chart[0].timestamp
    const i = this.bars.findLastIndex(b => b.timestamp < first)
    return i + 1 === this.bars.length ? this.bars : this.bars.slice(0, i + 1)
  }
}

/** One for each chart, which has its own `requestBars`. */
const histories = new WeakMap<RequestBars, { key: string, history: History }>()

export function historyOf (request: RequestBars, key: string, wanted: { ticker: string, period: Period }, count: number): History {
  let entry = histories.get(request)
  if (entry?.key !== key) {
    entry = { key, history: new History(request, wanted, count) }
    histories.set(request, entry)
  }
  return entry.history
}
