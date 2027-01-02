'use client'

import 'astroneum/style.css'
import { useMemo } from 'react'
import {
  AstroneumChart,
  createStandardCryptoDatafeed,
  type Period,
} from 'astroneum'

import { LIVE_SYMBOL, PERIODS, useLivePricesFailed } from '../../livePrices'

const PERIOD: Period = { multiplier: 1, timespan: 'minute', text: '1m' }
const STYLES = { candle: { type: 'area' as const } }

/** A live BTC area chart for the home page: no indicators, no drawing bar. */
export default function HeroChart() {
  const datafeed = useMemo(() => createStandardCryptoDatafeed({ smoothingDuration: 320 }), [])
  const unavailable = useLivePricesFailed()

  return (
    <>
      <AstroneumChart
        symbol={LIVE_SYMBOL}
        period={PERIOD}
        periods={PERIODS}
        datafeed={datafeed}
        theme="dark"
        styles={STYLES}
        drawingBarVisible={false}
        mainIndicators={[]}
        subIndicators={[]}
        style={{ width: '100%', height: '100%' }}
      />
      {unavailable && (
        <p className="lp-hero-note">Live prices are unavailable from here right now.</p>
      )}
    </>
  )
}
