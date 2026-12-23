// A bar pane under daily candles: how often the asset was mentioned each day,
// coloured by the sentiment index label of that day.

import { registerIndicator, type CandleData, type ChartPlugin } from 'astroneum'

import type { DailyMentions } from './assetfeed'

export const DAILY_MENTIONS = 'ASSETFEED_MENTIONS'

const HOUR = 3_600_000

export interface MentionsRow {
  mentions?: number
  label?: string | null
}

interface PaneData {
  mentions: DailyMentions
  getTicker: () => string | undefined
}

// Daily series have neighbours about a day apart, with longer gaps for weekends
// and holidays. Intraday and weekly series do not.
function isDaily (data: CandleData[]): boolean {
  let smallest = Infinity
  for (let i = 1; i < data.length; i++) {
    smallest = Math.min(smallest, data[i].timestamp - data[i - 1].timestamp)
  }
  return smallest >= 20 * HOUR && smallest <= 48 * HOUR
}

/** One row per candle. An empty row draws nothing. */
export function mentionsRows (
  data: CandleData[],
  mentions: DailyMentions,
  chartTicker: string | undefined
): MentionsRow[] {
  if (chartTicker !== mentions.ticker || !isDaily(data)) {
    return data.map(() => ({}))
  }
  const byDate = new Map(mentions.days.map(day => [day.date, day]))

  return data.map(candle => {
    const day = byDate.get(new Date(candle.timestamp).toISOString().slice(0, 10))
    return day === undefined || day.mentions === null ? {} : { mentions: day.mentions, label: day.label }
  })
}

export function toneColor (label: string | null | undefined): string {
  // No sentiment value is not the same as neutral, so it has its own colour
  if (label === null || label === undefined) return '#4f6d9a'
  if (/bullish/i.test(label)) return '#2dc08e'
  if (/bearish/i.test(label)) return '#f92855'
  return '#888888'
}

function registerPane (): void {
  registerIndicator({
    name: DAILY_MENTIONS,
    shortName: 'AssetFeed mentions (daily candles)',
    precision: 0,
    shouldFormatBigNumber: true,
    minValue: 0,
    figures: [{
      key: 'mentions',
      title: 'Mentions: ',
      type: 'bar',
      baseValue: 0,
      styles: ({ data }) => {
        const color = toneColor((data.current as MentionsRow | undefined)?.label)
        return { color, borderColor: color }
      }
    }],
    calc (dataList, indicator) {
      const { mentions, getTicker } = indicator.extendData as PaneData
      return mentionsRows(dataList, mentions, getTicker())
    }
  })
}

/** Pass to `<AstroneumChart plugins={[...]} />` once the data is loaded. */
export function dailyMentionsPlugin (mentions: DailyMentions): ChartPlugin {
  return {
    name: 'assetfeed-daily-mentions',
    onInit ({ chart }) {
      // Without a single count the pane would be empty, so it is not added
      if (mentions.days.every(day => day.mentions === null)) return

      registerPane()
      const extendData: PaneData = { mentions, getTicker: () => chart.getSymbol()?.ticker }
      chart.createIndicator({ name: DAILY_MENTIONS, extendData })

      return () => { chart.removeIndicator({ name: DAILY_MENTIONS }) }
    }
  }
}
