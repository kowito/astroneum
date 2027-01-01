import type { Styles, DeepPartial } from '@/types'
import type { SymbolInfo, Period } from '@/types'

import { useLatestState } from './useLatestState'

export interface ChartStoreInit {
  theme: string
  locale: string
  symbol: SymbolInfo
  period: Period
  timezone: string
  styles?: DeepPartial<Styles>
}

export function useChartStore (init: ChartStoreInit) {
  const [theme, setTheme] = useLatestState(init.theme)
  const [locale, setLocale] = useLatestState(init.locale)
  const [symbol, setSymbol] = useLatestState(init.symbol)
  const [period, setPeriod] = useLatestState(init.period)
  const [timezone, setTimezone] = useLatestState(init.timezone)
  const [styles, setStyles] = useLatestState(init.styles)

  return {
    theme, setTheme,
    locale, setLocale,
    symbol, setSymbol,
    period, setPeriod,
    timezone, setTimezone,
    styles, setStyles
  }
}

export type ChartStore = ReturnType<typeof useChartStore>
