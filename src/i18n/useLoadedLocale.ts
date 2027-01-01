import { useEffect, useState } from 'react'

import { hasLocale, loadLocale } from './index'

const FALLBACK = 'en-US'

/**
 * Loads the texts of a language and returns the language to show. Until the
 * texts are there, that is the language shown before, so a chart does not turn
 * English for a moment when it goes from one language to another. Without texts,
 * because the language is unknown or failed to load, it is English.
 */
export function useLoadedLocale (locale: string): string {
  const [shown, setShown] = useState(() => hasLocale(locale) ? locale : FALLBACK)

  useEffect(() => {
    let current = true
    const show = (next: string): void => { if (current) setShown(next) }
    loadLocale(locale).then(
      texts => { show(texts !== null ? locale : FALLBACK) },
      (error: unknown) => {
        console.warn(`[astroneum] Could not load the language '${locale}', showing English instead:`, error)
        show(FALLBACK)
      }
    )
    return () => { current = false }
  }, [locale])

  return hasLocale(locale) ? locale : shown
}
