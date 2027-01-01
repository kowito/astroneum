'use client'

import 'astroneum/style.css'
import { useEffect, useMemo, useState } from 'react'
import {
  AstroneumChart,
  DATAFEED_ERROR_EVENT,
  STANDARD_CRYPTO_SYMBOLS,
  ScriptEngine,
  createStandardCryptoDatafeed,
  type Period,
} from 'astroneum'

import { PINE_EXAMPLE } from '../../pineExample'

const PERIOD: Period = { multiplier: 1, timespan: 'hour', text: '1H' }

/** The Pine Script example of the home page, on live Bitcoin prices. */
export default function PineChart() {
  const datafeed = useMemo(() => createStandardCryptoDatafeed({ smoothingDuration: 320 }), [])
  const indicators = useMemo(() => [{ name: ScriptEngine.getInstance().compile(PINE_EXAMPLE).name }], [])
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    const onError = (): void => { setUnavailable(true) }
    window.addEventListener(DATAFEED_ERROR_EVENT, onError)
    return () => { window.removeEventListener(DATAFEED_ERROR_EVENT, onError) }
  }, [])

  return (
    <>
      <AstroneumChart
        symbol={STANDARD_CRYPTO_SYMBOLS[0]}
        period={PERIOD}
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
