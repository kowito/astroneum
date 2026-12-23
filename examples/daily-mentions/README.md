# Daily mentions pane

A bar pane under daily candles that shows how often an asset was mentioned each
day. A bar is green on a bullish day, red on a bearish day, grey on a neutral
day and slate blue on a day with no sentiment value. The counts and the sentiment index come
from the [AssetFeed API](https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=astroneum). This data
describes discussion about an asset. It is not a price feed or a trading signal.

## What you need

An API key in `ASSETFEED_API_KEY`. Keep it on your server.

## Use it

Copy `assetfeed.ts` and `mentionsPane.ts` into your app.

Load the data on the server, for example in a Next.js route handler
(`app/api/mentions/route.ts`):

```ts
import { cachedDailyMentions } from './assetfeed'

// One load is shared by all page views for six hours
const mentions = cachedDailyMentions({
  apiKey: process.env.ASSETFEED_API_KEY ?? '',
  assetClass: 'crypto',   // crypto, stock, etf, forex or commodity
  identifier: 'bitcoin',  // or AAPL, EUR-USD
  ticker: 'BTCUSDT'       // the ticker your chart shows
  // days: 7             // the default
})

export async function GET () {
  try {
    return Response.json(await mentions())
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502 })
  }
}
```

The route has no login of its own. Protect it like the rest of your app if the
app is public.

Show the chart once the reply has arrived. If the load failed, the chart is drawn
without the pane and the reason is written above it. `datafeed` is your own:

```tsx
'use client'

import { useEffect, useState } from 'react'
import { AstroneumChart, type Datafeed } from 'astroneum'
import 'astroneum/style.css'

import type { DailyMentions } from './assetfeed'
import { dailyMentionsPlugin } from './mentionsPane'

type Loaded = { mentions?: DailyMentions, note?: string }

export function ChartWithMentions ({ datafeed }: { datafeed: Datafeed }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)

  useEffect(() => {
    void fetch('/api/mentions')
      .then(async response => {
        const reply = await response.json()
        if (!response.ok) return { note: reply.error }
        const mentions = reply as DailyMentions
        const empty = mentions.days.every(day => day.mentions === null)
        return { mentions, note: empty ? 'AssetFeed has no mention counts for these days.' : undefined }
      })
      .catch(() => ({ note: 'The mentions could not be loaded.' }))
      .then(setLoaded)
  }, [])

  if (loaded === null) return <p>Loading mentions...</p>

  return (
    <>
      {loaded.note !== undefined && <p>{loaded.note}</p>}
      <AstroneumChart
        symbol={{ ticker: 'BTCUSDT' }}
        period={{ multiplier: 1, timespan: 'day', text: '1D' }}
        datafeed={datafeed}
        plugins={loaded.mentions === undefined ? [] : [dailyMentionsPlugin(loaded.mentions)]}
        style={{ width: '100%', height: 480 }}
      />
    </>
  )
}
```

## What to expect

- The loader asks for the last 7 days unless `days` says otherwise. On the free
  AssetFeed plan, history covers 7 days. The newest point can be the day before
  yesterday, so the latest candles can have no bar.
- One load makes two API requests, and the route keeps the answer for six hours.
- A refused key and a reached request limit are reported in words.
- The data is daily. The pane stays blank on intraday and weekly candles.
- Days are matched by the UTC date of the candle.
- The pane stays blank when the chart shows a symbol other than `ticker`.
- A day without a count has no bar. It is not drawn as zero.
