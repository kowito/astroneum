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

const formatters = new Map<string, Intl.DateTimeFormat>()
const offsets = new Map<string, number>()

/** Milliseconds to add to UTC to get local time in `tz` at `t`. */
function offsetAt (t: number, tz: string): number {
  if (/^(Etc\/)?(UTC|GMT)[+-]?0?$/.test(tz)) return 0
  const fixed = /^(?:UTC|GMT)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(tz)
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

/** Start of the bar of timeframe `tf` that contains `t`. */
export function barStart (t: number, tf: Timeframe, tz: string): number {
  const wall = t + offsetAt(t, tz)
  const day = Math.floor(wall / DAY) * DAY
  switch (tf.unit) {
    case 'S': case 'm': {
      const size = tf.n * (tf.unit === 'S' ? 1000 : MINUTE)
      return t - (wall - day) % size
    }
    case 'D': return fromLocal(tf.n === 1 ? day : Math.floor(day / DAY / tf.n) * tf.n * DAY, tz)
    case 'W': {
      // 1970-01-05 was a Monday.
      const size = 7 * DAY * tf.n
      return fromLocal(Math.floor((day - 4 * DAY) / size) * size + 4 * DAY, tz)
    }
    case 'M': {
      const d = new Date(wall)
      const months = Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / tf.n) * tf.n
      return fromLocal(Date.UTC(Math.floor(months / 12), months % 12, 1), tz)
    }
  }
}

/** End of a bar of timeframe `tf` that opened at `start`. */
export function barEnd (start: number, tf: Timeframe, tz: string): number {
  if (tf.unit === 'M') {
    const d = local(start, tz)
    return fromLocal(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + tf.n, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()), tz)
  }
  return start + timeframeSeconds(tf) * 1000
}

// --- sessions --------------------------------------------------------------

interface Session { ranges: Array<[from: number, to: number]>, days: string }

const sessions = new Map<string, Session>()

function parseSession (text: string): Session {
  let s = sessions.get(text)
  if (s === undefined) {
    const [hours, days = '1234567'] = text.split(':')
    const ranges = hours === '24x7'
      ? [[0, 1440] as [number, number]]
      : hours.split(',').map((range): [number, number] => {
        const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(range.trim())
        if (m === null) throw new PineError(`'${text}' is not a session; write it like "0930-1600" or "0930-1600:23456"`)
        return [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])]
      })
    s = { ranges, days }
    sessions.set(text, s)
  }
  return s
}

/** Is `t` inside the session? Days are 1 (Sunday) to 7, and an overnight session belongs to the day it starts on. */
export function inSession (t: number, session: string, tz: string): boolean {
  const { ranges, days } = parseSession(session)
  const d = local(t, tz)
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes()
  const day = d.getUTCDay()
  const on = (weekday: number): boolean => days.includes(String(weekday + 1))
  return ranges.some(([from, to]) => {
    if (from < to) return minute >= from && minute < to && on(day)
    return (minute >= from && on(day)) || (minute < to && on((day + 6) % 7))
  })
}

// --- calendar --------------------------------------------------------------

export function isoWeek (d: Date): number {
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - (d.getUTCDay() || 7))
  const yearStart = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1)
  return Math.ceil(((thursday - yearStart) / DAY + 1) / 7)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Java-style date patterns, as `str.format_time` takes them. */
export function formatTime (t: number, pattern: string, tz: string): string {
  const d = local(t, tz)
  const pad = (v: number, n: number): string => String(v).padStart(n, '0')
  const offset = offsetAt(t, tz) / MINUTE
  const zone = (colon: string): string => `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60), 2)}${colon}${pad(Math.abs(offset) % 60, 2)}`
  return pattern.replace(/'([^']*)'|([A-Za-z])\2*/g, (run: string, quoted: string | undefined, c: string) => {
    if (quoted !== undefined) return quoted === '' ? "'" : quoted
    const n = run.length
    const h = d.getUTCHours()
    switch (c) {
      case 'y': return n === 2 ? pad(d.getUTCFullYear() % 100, 2) : pad(d.getUTCFullYear(), n)
      case 'M': return n >= 4 ? MONTHS[d.getUTCMonth()] : n === 3 ? MONTHS[d.getUTCMonth()].slice(0, 3) : pad(d.getUTCMonth() + 1, n)
      case 'd': return pad(d.getUTCDate(), n)
      case 'E': return n >= 4 ? DAYS[d.getUTCDay()] : DAYS[d.getUTCDay()].slice(0, 3)
      case 'H': return pad(h, n)
      case 'h': return pad(h % 12 === 0 ? 12 : h % 12, n)
      case 'm': return pad(d.getUTCMinutes(), n)
      case 's': return pad(d.getUTCSeconds(), n)
      case 'S': return pad(d.getUTCMilliseconds(), 3).slice(0, n)
      case 'a': return h < 12 ? 'AM' : 'PM'
      case 'w': return pad(isoWeek(d), n)
      case 'Z': return zone('')
      case 'X': return zone(':')
      case 'z': return tz
    }
    return run
  })
}
