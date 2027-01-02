'use client'

import 'astroneum/style.css'
import { useMemo } from 'react'
import {
  AstroneumChart,
  ScriptEngine,
  createStandardCryptoDatafeed,
  type Period,
} from 'astroneum'

import { LIVE_SYMBOL, PERIODS, useLivePricesFailed } from '../../livePrices'
import { PINE_EXAMPLE } from '../../pineExample'

const PERIOD: Period = { multiplier: 1, timespan: 'hour', text: '1H' }

/** The Pine Script example of the home page, on live Bitcoin prices. */
export default function PineChart() {
  const datafeed = useMemo(() => createStandardCryptoDatafeed({ smoothingDuration: 320 }), [])
  const indicators = useMemo(() => [{ name: ScriptEngine.getInstance().compile(PINE_EXAMPLE).name }], [])
  const unavailable = useLivePricesFailed()

  return (
    <>
      <AstroneumChart
        symbol={LIVE_SYMBOL}
        period={PERIOD}
        periods={PERIODS}
        datafeed={datafeed}
        theme="dark"
        drawingBarVisible={false}
        mainIndicators={indicators}
        subIndicators={[]}
        style={{ width: '100%', height: '100%' }}
      />
      {unavailable && (
        <p className="lp-hero-note">Live prices are unavailable from here right now.</p>
      )}
    </>
  )
}
