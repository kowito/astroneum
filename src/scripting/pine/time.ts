import type { Period } from '@/types'
import { PineError } from './values'

export const DAY = 86_400_000
const MINUTE = 60_000

export interface Timeframe { unit: 'S' | 'm' | 'D' | 'W' | 'M', n: number }

export function parseTimeframe (text: string): Timeframe {
  const m = /^(\d*)([SDWM]?)$/.exec(text.trim().toUpperCase())
  const n = m === null || m[1] === '' ? 1 : Number(m[1])
  if (m === null || (m[1] === '' && m[2] === '') || n < 1) {
    throw new PineError(`'${text}' is not a timeframe; use minutes ("5", "60") or a unit ("30S", "D", "W", "3M")`)
  }
  return { unit: m[2] === '' ? 'm' : m[2] as Timeframe['unit'], n }
}

export function formatTimeframe ({ unit, n }: Timeframe): string {
  if (unit === 'm') return String(n)
  return unit === 'S' || n > 1 ? `${n}${unit}` : unit
}

export function timeframeOf (period: Period): Timeframe {
  const n = period.multiplier
  switch (period.timespan) {
    case 'second': return { unit: 'S', n }
    case 'minute': return { unit: 'm', n }
    case 'hour': return { unit: 'm', n: n * 60 }
    case 'day': return { unit: 'D', n }
    case 'week': return { unit: 'W', n }
    case 'month': return { unit: 'M', n }
    case 'year': return { unit: 'M', n: n * 12 }
  }
}

export function periodOf ({ unit, n }: Timeframe): Period {
  const make = (multiplier: number, timespan: Period['timespan'], suffix: string): Period => ({ multiplier, timespan, text: `${multiplier}${suffix}` })
  switch (unit) {
    case 'S': return make(n, 'second', 's')
    case 'm': return n % 60 === 0 ? make(n / 60, 'hour', 'H') : make(n, 'minute', 'm')
    case 'D': return make(n, 'day', 'D')
    case 'W': return make(n, 'week', 'W')
    case 'M': return make(n, 'month', 'M')
  }
}

export function timeframeSeconds ({ unit, n }: Timeframe): number {
  return n * { S: 1, m: 60, D: 86_400, W: 604_800, M: 2_628_003 }[unit]
}

/** Guess the timeframe from the bars when the chart does not say what it is. */
export function inferTimeframe (times: number[]): Timeframe {
  let step = Infinity
  for (let i = 1; i < times.length; i++) step = Math.min(step, times[i] - times[i - 1])
  if (!Number.isFinite(step) || step <= 0) return { unit: 'D', n: 1 }
  if (step < MINUTE) return { unit: 'S', n: Math.max(1, Math.round(step / 1000)) }
  if (step < DAY) return { unit: 'm', n: Math.round(step / MINUTE) }
  if (step < 7 * DAY) return { unit: 'D', n: Math.round(step / DAY) }
  if (step < 28 * DAY) return { unit: 'W', n: Math.round(step / (7 * DAY)) }
  return { unit: 'M', n: Math.max(1, Math.round(step / (30 * DAY))) }
}

// --- time zones ------------------------------------------------------------

/** Zones that are an offset: 'UTC-5', 'GMT+5:30', '+0530'. */
const FIXED = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/

const formatters = new Map<string, Intl.DateTimeFormat>()
const offsets = new Map<string, number>()

/** Milliseconds to add to UTC to get local time in `tz` at `t`. */
function offsetAt (t: number, tz: string): number {
  if (/^(Etc\/)?(UTC|GMT)[+-]?0?$/.test(tz)) return 0
  const fixed = FIXED.exec(tz)
  if (fixed !== null) return (fixed[1] === '-' ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3] ?? 0)) * MINUTE
  // Offsets only ever change on a quarter of an hour.
  const slot = Math.floor(t / (15 * MINUTE))
  const key = `${tz}|${slot}`
  let offset = offsets.get(key)
  if (offset === undefined) {
    let format = formatters.get(tz)
    if (format === undefined) {
      try {
        format = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      } catch {
        throw new PineError(`Unknown time zone '${tz}'`)
      }
      formatters.set(tz, format)
    }
    const at = slot * 15 * MINUTE
    const p: Record<string, number> = {}
    for (const part of format.formatToParts(at)) p[part.type] = Number(part.value)
    offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at
    if (offsets.size > 100_000) offsets.clear()
    offsets.set(key, offset)
  }
  return offset
}

/** A Date whose UTC getters read local time in `tz`. */
export function local (t: number, tz: string): Date {
  return new Date(t + offsetAt(t, tz))
}

/** The instant at which clocks in `tz` show `wall` (a local time written as if it were UTC). */
export function fromLocal (wall: number, tz: string): number {
  const guess = wall - offsetAt(wall, tz)
  return wall - offsetAt(guess, tz)
}

// --- calendar --------------------------------------------------------------

export function isoWeek (d: Date): number {
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - (d.getUTCDay() || 7))
  const yearStart = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1)
  return Math.ceil(((thursday - yearStart) / DAY + 1) / 7)
}

/** 15 October 1582, the first day of the calendar of today. */
const GREGORIAN = -141_427

/** Days from 1 January 1970 to a date of any year; a month or day too many goes on in the next one. */
export function daysTo (year: number, month: number, day: number): number {
  // Years that start in March have the leap day at their end.
  const months = month - 3
  const y = year + Math.floor(months / 12)
  const days = y * 365 + Math.floor(y / 4) + Math.floor((153 * (months - Math.floor(months / 12) * 12) + 2) / 5) + day - 1
  const now = days - Math.floor(y / 100) + Math.floor(y / 400) - 719_468
  return now < GREGORIAN ? days - 719_470 : now
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const isMonth = (word: string): boolean => MONTHS.some(m => m.slice(0, 3).toLowerCase() === word.slice(0, 3).toLowerCase())

/** Zones that can stand behind a date, in hours from UTC. */
const NAMED: Record<string, number> = { UT: 0, UTC: 0, GMT: 0, Z: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 }

const DATES: Array<[form: RegExp, order: string]> = [
  [/^(\d{4})-(\d{2})-(\d{2})$/, 'ymd'],
  [/^(\d{4})(?:[-/.](\d{1,2}))?$/, 'ym'],
  [/^(\d{1,2})([-/. ])(\d{1,2})\2(\d{4})$/, 'm-dy'],
  [/^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/, 'dmy'],
  [/^([A-Z][a-z]{2}) (\d{1,2}) (\d{4})$/, 'mdy'],
  [/^([A-Z][a-z]{2}) (\d{4})$/, 'my']
]

/**
 * The instant a date such as '2024-02-20', '20 Feb 2024 15:30 +0200' or '02/20/2024' stands for.
 * Without a zone it is in UTC.
 */
export function parseDate (source: string): number {
  const wrong = (): PineError => new PineError(`'${source}' is not a date`)
  let text = source.trim()
  if (text === '') return Math.floor(Date.now() / DAY) * DAY
  // Any word that starts like a month is that month, and the last one counts.
  const months = [...text.matchAll(/(?<![^\s!-@])[^\s!-@]{3,}[.,]*/g)].filter(m => isMonth(m[0]))
  months.reverse().forEach((m, i) => {
    const month = m[0][0].toUpperCase() + m[0].slice(1, 3).toLowerCase()
    text = `${text.slice(0, m.index)} ${i === 0 ? month : ''} ${text.slice(m.index + m[0].length)}`
  })
  text = text.trim().replace(/\s+/g, ' ')
  // Other words in front, such as the weekday, say nothing.
  let words = false
  for (let m = /^([^\s\d+-]\S*) /.exec(text); m !== null && !isMonth(m[1]); m = /^([^\s\d+-]\S*) /.exec(text)) {
    text = text.slice(m[0].length)
    words = true
  }
  let offset = 0
  const signed = (sign: string, hours: string, minutes = '0'): number => (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes))
  const iso = /^(\d{4}-\d{2}-\d{2})[T :](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:([+-])(\d{2}):?(\d{2}))?$/.exec(text)
  let date = text
  let clock = ''
  if (iso !== null && (!words || text[10] === ' ')) {
    [, date, clock] = iso
    if (iso[3] !== undefined) offset = signed(iso[3], iso[4], iso[5])
  } else {
    const named = / ([A-Za-z]+)$/.exec(text)
    const zone = / (UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(text)
    if (named !== null && Object.hasOwn(NAMED, named[1].toUpperCase())) {
      offset = NAMED[named[1].toUpperCase()] * 60
      text = text.slice(0, named.index)
    } else if (zone !== null) {
      offset = signed(zone[2], zone[3], zone[4])
      text = text.slice(0, zone.index)
    }
    const time = / (\d{1,2}:\d{2}(?::\d{2})?)$/.exec(text)
    date = time === null ? text : text.slice(0, time.index)
    clock = time?.[1] ?? ''
    if (time === null && /[A-Za-z]/.test(text)) {
      // The name of a month without a time is a day in UTC.
      if (zone !== null && named === null && zone[1] === undefined) throw wrong()
      offset = 0
    }
  }
  const form = DATES.find(([form]) => form.test(date))
  if (form === undefined || (form[1] === 'ym' && date !== source.trim())) throw wrong()
  const parts = form[0].exec(date)!.slice(1)
  const part = (name: string, fallback: number): number => {
    const i = form[1].indexOf(name)
    const v = i < 0 ? undefined : parts[i]
    return v === undefined ? fallback : /\d/.test(v) ? Number(v) : MONTHS.findIndex(m => m.startsWith(v)) + 1
  }
  const [year, month, day] = [part('y', 1970), part('m', 1), part('d', 1)]
  const [hours = 0, minutes = 0, seconds = 0] = clock === '' ? [] : clock.split(':').map(Number)
  const d = new Date(Date.UTC(2000, month - 1, day))
  d.setUTCFullYear(year, month - 1, day)
  if (month < 1 || month > 12 || day < 1 || d.getUTCMonth() !== month - 1 || hours > 23 || minutes > 59 || seconds >= 60) throw wrong()
  return d.getTime() + Math.round(((hours * 60 + minutes - offset) * 60 + seconds) * 1000)
}

/** Short names of zones whose long name does not simply start with these letters. */
const ZONES: Record<string, string> = {
  'Central European Standard Time': 'CET', 'Central European Summer Time': 'CEST', 'Eastern European Standard Time': 'EET', 'Eastern European Summer Time': 'EEST',
  'Western European Standard Time': 'WET', 'Western European Summer Time': 'WEST', 'Coordinated Universal Time': 'UTC', 'Moscow Standard Time': 'MSK',
  'Singapore Standard Time': 'SGT', 'Hong Kong Standard Time': 'HKT', 'Taipei Standard Time': 'CST', 'Pakistan Standard Time': 'PKT', 'Indochina Time': 'ICT',
  'Western Indonesia Time': 'WIB', 'South Africa Standard Time': 'SAST', 'Brasilia Standard Time': 'BRT', 'Argentina Standard Time': 'ART'
}
const longNames = new Map<string, Intl.DateTimeFormat>()

/** Name of a zone as Java has it: 'EST' or 'Eastern Standard Time', and 'GMT+02:00' for a zone that is an offset. */
function zoneName (t: number, tz: string, offset: string, long: boolean): string {
  if (FIXED.test(tz) || /^Etc\/GMT[+-]/.test(tz)) return offset === '+00:00' ? zoneName(t, 'GMT', offset, long) : `GMT${offset}`
  if (/^(UTC|GMT|Etc\/GMT)$/.test(tz)) return long ? 'Greenwich Mean Time' : 'GMT'
  let format = longNames.get(tz)
  if (format === undefined) longNames.set(tz, format = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' }))
  const name = format.formatToParts(t).find(p => p.type === 'timeZoneName')?.value ?? ''
  if (/^GMT/.test(name)) return `GMT${offset}`
  return long ? name : ZONES[name] ?? name.replace(/[^A-Z]/g, '')
}

type TimePart = string | { letter: string, n: number }
const timePatterns = new Map<string, TimePart[]>()

function parseTimePattern (pattern: string): TimePart[] {
  let parts = timePatterns.get(pattern)
  if (parts === undefined) {
    parts = []
    for (const [run, quoted, letter] of pattern.matchAll(/'((?:[^']|'')*)(?:'|$)|([A-Za-z])\2*|[^'A-Za-z]+/g)) {
      if (quoted !== undefined) parts.push(run === "''" ? "'" : quoted.replaceAll("''", "'"))
      else if (letter === undefined) parts.push(run)
      else if ('GyYMLwWDdFEuaHkKhmsSzZX'.includes(letter)) parts.push({ letter, n: run.length })
      else throw new PineError(`'${letter}' in the time format '${pattern}' needs quotes around it`)
    }
    if (timePatterns.size > 1000) timePatterns.clear()
    timePatterns.set(pattern, parts)
  }
  return parts
}

/** Java-style date patterns, as `str.format_time` takes them. */
export function formatTime (t: number, pattern: string, tz: string): string {
  const d = local(t, tz)
  const pad = (v: number, n: number): string => `${v < 0 ? '-' : ''}${String(Math.abs(v)).padStart(n, '0')}`
  const minutes = offsetAt(t, tz) / MINUTE
  const hours = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60), 2)}`
  const rest = pad(Math.abs(minutes) % 60, 2)
  const [year, month, date, weekday, hour] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours()]
  const ofYear = Math.floor((d.getTime() - Date.UTC(year, 0, 1)) / DAY)
  // Weeks start on Sunday, and the one with 1 January is the first of its year.
  const nextYear = month === 11 && date + 6 - weekday > 31
  const week = nextYear ? 1 : Math.floor((ofYear + new Date(Date.UTC(year, 0, 1)).getUTCDay()) / 7) + 1
  const yearText = (v: number, n: number): string => n === 2 ? pad(v % 100, 2) : pad(v, n)
  return parseTimePattern(pattern).map(part => {
    if (typeof part === 'string') return part
    const { letter, n } = part
    switch (letter) {
      case 'G': return year > 0 ? 'AD' : 'BC'
      case 'y': return yearText(year, n)
      case 'Y': return yearText(nextYear ? year + 1 : year, n)
      case 'M': case 'L': return n >= 4 ? MONTHS[month] : n === 3 ? MONTHS[month].slice(0, 3) : pad(month + 1, n)
      case 'w': return pad(week, n)
      case 'W': return pad(Math.floor((date - 1 + (weekday - date + 1 + 35) % 7) / 7) + 1, n)
      case 'D': return pad(ofYear + 1, n)
      case 'd': return pad(date, n)
      case 'F': return pad(Math.floor((date - 1) / 7) + 1, n)
      case 'E': return n >= 4 ? DAYS[weekday] : DAYS[weekday].slice(0, 3)
      case 'u': return pad(weekday === 0 ? 7 : weekday, n)
      case 'a': return hour < 12 ? 'AM' : 'PM'
      case 'H': return pad(hour, n)
      case 'k': return pad(hour === 0 ? 24 : hour, n)
      case 'K': return pad(hour % 12, n)
      case 'h': return pad(hour % 12 === 0 ? 12 : hour % 12, n)
      case 'm': return pad(d.getUTCMinutes(), n)
      case 's': return pad(d.getUTCSeconds(), n)
      case 'S': return pad(d.getUTCMilliseconds(), n)
      case 'z': return zoneName(t, tz, `${hours}:${rest}`, n >= 4)
      case 'Z': return hours + rest
      default: return minutes === 0 ? 'Z' : n === 1 ? hours : n === 2 ? hours + rest : `${hours}:${rest}`
    }
  }).join('')
}
