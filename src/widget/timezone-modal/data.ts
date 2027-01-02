import i18n from '@/i18n'

import { type SelectDataSourceItem } from '@/component'

const timezones: [string, string][] = [
  ['Etc/UTC', 'utc'],
  ['Pacific/Honolulu', 'honolulu'],
  ['America/Juneau', 'juneau'],
  ['America/Los_Angeles', 'los_angeles'],
  ['America/Chicago', 'chicago'],
  ['America/Toronto', 'toronto'],
  ['America/Sao_Paulo', 'sao_paulo'],
  ['Europe/London', 'london'],
  ['Europe/Berlin', 'berlin'],
  ['Asia/Bahrain', 'bahrain'],
  ['Asia/Dubai', 'dubai'],
  ['Asia/Ashkhabad', 'ashkhabad'],
  ['Asia/Almaty', 'almaty'],
  ['Asia/Bangkok', 'bangkok'],
  ['Asia/Shanghai', 'shanghai'],
  ['Asia/Tokyo', 'tokyo'],
  ['Australia/Sydney', 'sydney'],
  ['Pacific/Norfolk', 'norfolk'],
]

const i18nKeyByTz = new Map(timezones.map(([tz, key]) => [tz, key]))

/** The difference to UTC at a moment, such as `UTC+1`. It changes with daylight saving time. */
function getOffset (timeZone: string, at: number): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(at)
  const offset = parts.find(({ type }) => type === 'timeZoneName')?.value.slice('GMT'.length)
  return `UTC${offset || '+0'}`
}

export function translateTimezone (timezone: string, locale: string, at = Date.now()): string {
  const key = i18nKeyByTz.get(timezone)
  if (key === undefined) return timezone
  // Texts that an application registered can still start with an offset of their own.
  const name = i18n(key, locale).replace(/^\(UTC[^)]*\)\s*/, '')
  return key === 'utc' ? name : `(${getOffset(timezone, at)}) ${name}`
}

export function createTimezoneSelectOptions (locale: string): SelectDataSourceItem[] {
  return timezones.map(([key]) => ({ key, text: translateTimezone(key, locale) }))
}
