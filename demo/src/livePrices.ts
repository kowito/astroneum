import { useEffect, useState } from 'react'
import { DATAFEED_ERROR_EVENT, STANDARD_CRYPTO_SYMBOLS, type DatafeedErrorDetail, type Period, type SymbolInfo } from 'astroneum'

/** The timeframes that the exchanges have. */
export const PERIODS: Period[] = [
  { multiplier: 1, timespan: 'minute', text: '1m' },
  { multiplier: 5, timespan: 'minute', text: '5m' },
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 1, timespan: 'hour', text: '1H' },
  { multiplier: 4, timespan: 'hour', text: '4H' },
  { multiplier: 1, timespan: 'day', text: 'D' },
  { multiplier: 1, timespan: 'week', text: 'W' },
]

/** The symbol of the charts on the home page. */
export const LIVE_SYMBOL: SymbolInfo = STANDARD_CRYPTO_SYMBOLS[0]

/** Whether the exchange could not be reached for the chart of `LIVE_SYMBOL`. */
export function useLivePricesFailed(): boolean {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const onError = (event: Event): void => {
      const { ticker, type } = (event as CustomEvent<DatafeedErrorDetail>).detail
      if (ticker === LIVE_SYMBOL.ticker && (type === 'history-request-failed' || type === 'subscription-failed')) setFailed(true)
    }
    window.addEventListener(DATAFEED_ERROR_EVENT, onError)
    return () => { window.removeEventListener(DATAFEED_ERROR_EVENT, onError) }
  }, [])
  return failed
}
