/**
 * When a market trades, and where its days and bars begin and end. Days are counted
 * from 1970. A trading day has the date its last minute falls on: a session from
 * 17:00 to 17:00 that starts on a Sunday is Monday's.
 */
import { DAY, daysTo, fromLocal, local, timeframeSeconds, type Timeframe } from './time'
import { PineError } from './values'

const MINUTE = 60_000
const MINUTES = 1440
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const WEEKDAYS = [1, 2, 3, 4, 5]

/** Trading without a pause: minutes after midnight, more than 1440 on the next day, and the weekdays of its last minute (0 is Sunday). */
interface Run { from: number, to: number, days: number[] }

/** The hours of single days that differ from those of the week. */
type Corrections = ReadonlyMap<number, Array<Pick<Run, 'from' | 'to'>>>

export type Span = [open: number, close: number]

export const isIntraday = ({ unit }: Timeframe): boolean => unit === 'S' || unit === 'm'

function parseRange (text: string): Pick<Run, 'from' | 'to'> | null {
  const m = /^(\d\d)(\d\d)-(\d\d)(\d\d)$/.exec(text)
  if (m === null) return null
  let from = Number(m[1]) * 60 + Number(m[2])
  const end = Number(m[3]) * 60 + Number(m[4])
  if (from >= MINUTES) {
    // Such a start is one on the next day, and its end comes within a day.
    const to = end === 0 ? MINUTES : end
    if (from >= 2 * MINUTES || to > from || to <= from - MINUTES) return null
    from -= MINUTES
  }
  const to = end % MINUTES
  return { from, to: to > from ? to : to + MINUTES }
}

/**
 * Read a session such as '0930-1600', '0900-1200,1300-1700:23456' or '0930-1600|1000-1300:7'.
 * Null when it does not start with a digit: then the session of the symbol is meant.
 */
function parseSession (text: string, lone: number[]): Run[] | null {
  const spec = text.trim()
  if (!/^\d/.test(spec)) return null
  if (spec === '24x7') return [{ from: 0, to: MINUTES, days: EVERY_DAY }]
  const wrong = (): PineError => new PineError(`'${text}' is not a session; write it like "0930-1600" or "0930-1600:23456"`)
  const sections = spec.replace(/\|$/, '').split('|').map(section => {
    const m = /^([^:]*)(?::([1-7]*))?$/.exec(section)
    if (m === null) throw wrong()
    const ranges = m[1] === '' ? [] : m[1].replace(/,$/, '').split(',').map(range => {
      const parsed = parseRange(range)
      if (parsed === null) throw wrong()
      return parsed
    })
    return { ranges, days: m[2] === undefined || m[2] === '' ? null : [...m[2]].map(d => Number(d) - 1) }
  })
  if (sections.filter(s => s.days === null).length > 1) throw wrong()
  // For a day that is named more than once, the last one counts. The rest of the week goes by the section without days.
  const named = (day: number): number => sections.findLastIndex(s => s.days?.includes(day) === true)
  const others = /^[\d-]+$/.test(spec) ? lone : WEEKDAYS
  return sections.flatMap(({ ranges, days }, i) => {
    const own = days === null ? others.filter(day => named(day) < 0) : EVERY_DAY.filter(day => named(day) === i)
    return own.length === 0 ? [] : ranges.map(range => ({ ...range, days: own }))
  })
}

const modulo = (a: number, n: number): number => a - Math.floor(a / n) * n
/** 1 January 1970 was a Thursday. */
const weekdayOf = (day: number): number => modulo(day + 4, 7)
const mondayOf = (day: number): number => day - modulo(day + 3, 7)
const yearOf = (day: number): number => new Date(day * DAY).getUTCFullYear()
const firstMonday = (year: number): number => mondayOf(daysTo(year, 1, 1) + 6)

export class Hours {
  private readonly spans = new Map<number, Span[]>()
  /** The weekdays there is trading on. */
  private readonly weekdays: number[]

  /** `given` tells that these are the real hours, and not just days from midnight to midnight. */
  constructor (private readonly runs: Run[], readonly timezone: string, readonly given: boolean, private readonly corrections: Corrections = new Map()) {
    this.weekdays = EVERY_DAY.filter(day => runs.some(run => run.days.includes(day)))
  }

  /** The same times of the day in another zone. */
  in (timezone: string): Hours { return new Hours(this.runs, timezone, this.given, this.corrections) }

  corrected (corrections: Corrections): Hours { return new Hours(this.runs, this.timezone, this.given, corrections) }

  // --- days ----------------------------------------------------------------

  /** When there is trading on a day. */
  on (day: number): Span[] {
    let spans = this.spans.get(day)
    if (spans === undefined) {
      const at = (minute: number): number => fromLocal((day * MINUTES + minute) * MINUTE, this.timezone)
      spans = (this.corrections.get(day) ?? this.runs.filter(run => run.days.includes(weekdayOf(day)))).map(({ from, to }): Span => {
        const shift = to > MINUTES ? MINUTES : 0
        // The clocks can change between the last minute and the end.
        return [at(from - shift), at(to - shift - 1) + MINUTE]
      }).sort((a, b) => a[0] - b[0])
      if (this.spans.size > 50_000) this.spans.clear()
      this.spans.set(day, spans)
    }
    return spans
  }

  trades (day: number): boolean { return this.weekdays.includes(weekdayOf(day)) }

  private midnight (day: number): number { return fromLocal(day * DAY, this.timezone) }

  openOf (day: number): number { return this.on(day)[0]?.[0] ?? this.midnight(day) }

  closeOf (day: number): number { return this.on(day).at(-1)?.[1] ?? this.midnight(day + 1) }

  /** The trading day at an instant. */
  dayAt (t: number): number {
    const date = Math.floor(local(t, this.timezone).getTime() / DAY)
    const next = this.on(date + 1)
    return next.length > 0 && next[0][0] <= t ? date + 1 : date
  }

  /** The trading day of a daily bar. Datafeeds also date them by midnight in UTC, whatever the time zone. */
  dayOfBar (t: number): number {
    return t % DAY === 0 && !this.on(this.dayAt(t)).some(span => span[0] === t) ? t / DAY : this.dayAt(t)
  }

  /** The day itself or the next one with trading. */
  private from (day: number): number {
    for (let i = 0; i < 7; i++) if (this.trades(day + i)) return day + i
    return day
  }

  private before (day: number): number {
    for (let i = 1; i <= 7; i++) if (this.trades(day - i)) return day - i
    return day - 1
  }

  // --- periods of days, weeks and months -----------------------------------

  /** Number of trading days from the start of the year up to and including `day`. */
  private countTo (day: number, start: number): number {
    const weeks = Math.floor((day - start + 1) / 7)
    let count = weeks * this.weekdays.length
    for (let d = start + weeks * 7; d <= day; d++) if (this.trades(d)) count++
    return count
  }

  private nth (start: number, index: number): number {
    const each = this.weekdays.length
    let day = start + Math.floor(index / each) * 7
    for (let left = index % each; ; day++) if (this.trades(day) && left-- === 0) return day
  }

  /** The first day of the bar that a day is in. Bars of more than one day, week or month are counted from the start of each year. */
  private firstOf (day: number, { unit, n }: Timeframe): number {
    if (unit === 'W') {
      const monday = mondayOf(day)
      const first = firstMonday(yearOf(monday))
      return first + Math.floor((monday - first) / 7 / n) * n * 7
    }
    const year = yearOf(day)
    if (unit === 'M') return daysTo(year, Math.floor(new Date(day * DAY).getUTCMonth() / n) * n + 1, 1)
    if (n === 1 || this.weekdays.length === 0) return day
    const start = daysTo(year, 1, 1)
    return this.nth(start, Math.floor(Math.max(0, this.countTo(day, start) - 1) / n) * n)
  }

  /** The first day of the bar after the one that starts on `first`. */
  private after (first: number, { unit, n }: Timeframe): number {
    const year = yearOf(first)
    if (unit === 'W') return Math.min(first + 7 * n, firstMonday(year + 1))
    const newYear = daysTo(year + 1, 1, 1)
    if (unit === 'M') return Math.min(newYear, daysTo(year, new Date(first * DAY).getUTCMonth() + 1 + n, 1))
    if (n === 1 || this.weekdays.length === 0) return first + 1
    const start = daysTo(year, 1, 1)
    return Math.min(newYear, this.nth(start, this.countTo(first, start) - 1 + n))
  }

  /** First and last day of the bar that a day is in, with trading on both if there is any. */
  daysOf (day: number, timeframe: Timeframe): { first: number, last: number, next: number } {
    const first = this.firstOf(day, timeframe)
    const next = this.after(first, timeframe)
    return timeframe.unit === 'D' && timeframe.n === 1
      ? { first: day, last: day, next: this.from(next) }
      : { first: this.from(first), last: this.before(next), next: this.from(next) }
  }

  /** The same for the bar that is a number of bars earlier, or later when it is negative. */
  daysBack (day: number, timeframe: Timeframe, bars: number): { first: number, last: number, next: number } {
    let days = this.daysOf(day, timeframe)
    for (let i = 0; i < bars; i++) days = this.daysOf(this.before(days.first), timeframe)
    for (let i = 0; i < -bars; i++) days = this.daysOf(days.next, timeframe)
    return days
  }

  // --- bars ----------------------------------------------------------------

  /** Start of the bar of a timeframe that is open at `t`. */
  startOf (t: number, timeframe: Timeframe): number {
    if (!isIntraday(timeframe)) return this.openOf(this.daysOf(this.dayAt(t), timeframe).first)
    const size = timeframeSeconds(timeframe) * 1000
    const day = this.dayAt(t)
    let open = -Infinity
    // Bars are counted from the last time that trading began.
    for (let d = day; open === -Infinity && d > day - 7; d--) for (const span of this.on(d)) if (span[0] <= t) open = span[0]
    if (open === -Infinity) open = this.midnight(day)
    return open + Math.floor((t - open) / size) * size
  }

  /** End of a bar that starts at `t`: the last one of a day can be shorter, and a week ends with its last day of trading. */
  endOf (t: number, timeframe: Timeframe): number {
    if (!isIntraday(timeframe)) return this.closeOf(this.daysOf(this.dayOfBar(t), timeframe).last)
    const end = t + timeframeSeconds(timeframe) * 1000
    if (!this.given) return end
    const close = this.closeOf(this.dayAt(t))
    return close > t ? Math.min(end, close) : end
  }

  // --- the bars of a session -----------------------------------------------

  /** The stretch of trading at `t` (0), the one that began before it (-1) or the one that begins after it (1). */
  private spanAt (t: number, direction: -1 | 0 | 1): Span | null {
    const day = this.dayAt(t)
    if (direction === 0) return [...this.on(day), ...this.on(day + 1)].findLast(span => span[0] <= t && t < span[1]) ?? null
    for (let i = 0; i < 60; i++) {
      const span = direction < 0 ? this.on(day + 1 - i).findLast(s => s[0] < t) : this.on(day + i).find(s => s[0] > t)
      if (span !== undefined) return span
    }
    return null
  }

  /**
   * The bar of a timeframe at `t` when only this session is traded, or null outside of it.
   * `bars` goes back from there, and `intraday` tells that the chart's bars are shorter than a day.
   * Undefined for bars that a session does not change.
   */
  bar (t: number, timeframe: Timeframe, bars: number, intraday: boolean): Span | null | undefined {
    const { unit, n } = timeframe
    if (isIntraday(timeframe)) return this.bucket(t, timeframeSeconds(timeframe) * 1000, bars)
    if (n !== 1 || this.weekdays.length === 0) return undefined
    if (unit !== 'D') {
      // Weeks and months go on from one to the next.
      let days = this.daysOf(this.dayAt(t), timeframe)
      if (t < this.openOf(days.first)) days = this.daysBack(days.first, timeframe, 1)
      else if (t >= this.openOf(days.next)) days = this.daysOf(days.next, timeframe)
      if (bars !== 0) days = this.daysBack(days.first, timeframe, bars)
      return [this.openOf(days.first), intraday ? this.openOf(days.next) : this.closeOf(days.last)]
    }
    const date = this.dayAt(t)
    const inside = [date + 1, date].find(d => this.trades(d) && this.openOf(d) <= t && t < this.closeOf(d))
    let day = inside
    let left = bars
    if (day === undefined) {
      if (left === 0) return null
      // Outside, the first step leads to the day that was last, or comes next.
      day = left > 0 ? (this.trades(date) && this.openOf(date) <= t ? date : this.before(date)) : (this.trades(date) && this.openOf(date) > t ? date : this.from(date + 1))
      left -= Math.sign(left)
    }
    for (; left > 0; left--) day = this.before(day)
    for (; left < 0; left++) day = this.from(day + 1)
    return [this.openOf(day), this.closeOf(day)]
  }

  private bucket (t: number, size: number, bars: number): Span | null {
    const count = (span: Span): number => Math.max(1, Math.ceil((span[1] - span[0]) / size))
    let span = this.spanAt(t, 0)
    let index: number
    if (span !== null) index = Math.floor((t - span[0]) / size) - bars
    else if (bars === 0) return null
    else {
      span = this.spanAt(bars > 0 ? t + 1 : t, bars > 0 ? -1 : 1)
      if (span === null) return null
      index = bars > 0 ? count(span) - 1 - bars : -bars - 1
    }
    for (; index < 0; index += count(span)) {
      const last = this.spanAt(span[0], -1)
      if (last === null) return null
      span = last
    }
    while (index >= count(span)) {
      index -= count(span)
      const next = this.spanAt(span[0], 1)
      if (next === null) return null
      span = next
    }
    const start = span[0] + index * size
    return [start, Math.min(start + size, span[1])]
  }
}

const known = new Map<string, Hours | null>()

/** Hours for a session as text, or null when it means those of the symbol. */
function read (session: string, timezone: string, lone: number[]): Hours | null {
  const key = `${timezone}|${lone.length}|${session}`
  let hours = known.get(key)
  if (hours === undefined) {
    const runs = parseSession(session, lone)
    hours = runs === null ? null : new Hours(runs, timezone, true)
    if (known.size > 500) known.clear()
    known.set(key, hours)
  }
  return hours
}

/** Read single days with other hours, such as { '2026-11-27': '0930-1300' }. Days without trading have no bars anyway, and count like the others. */
function parseCorrections (corrections: unknown): Corrections {
  const days: Array<[number, Array<Pick<Run, 'from' | 'to'>>]> = []
  for (const [date, text] of Object.entries(corrections as Record<string, unknown>)) {
    const day = Date.parse(date) / DAY
    const ranges = String(text).split(',').map(range => parseRange(range.trim())).filter(range => range !== null)
    if (Number.isInteger(day) && ranges.length > 0) days.push([day, ranges])
  }
  return new Map(days)
}

/** The hours of a symbol. Without a session, a day is one from midnight to midnight. */
export function hoursOf (session: unknown, timezone: string, corrections?: unknown): Hours {
  const own = typeof session === 'string' ? read(session, timezone, WEEKDAYS) : null
  if (own === null) return new Hours([{ from: 0, to: MINUTES, days: EVERY_DAY }], timezone, false)
  if (typeof corrections !== 'object' || corrections === null) return own
  let corrected = exceptions.get(corrections)
  if (corrected?.own !== own) {
    corrected = { own, hours: own.corrected(parseCorrections(corrections)) }
    exceptions.set(corrections, corrected)
  }
  return corrected.hours
}

const exceptions = new WeakMap<object, { own: Hours, hours: Hours }>()

const moved = new WeakMap<Hours, Map<string, Hours>>()

/** The hours that an argument of a script stands for. Before v5, a session without days was for weekdays. */
export function sessionHours (session: string, timezone: string, own: Hours, version: number): Hours {
  const hours = read(session, timezone, version < 5 ? WEEKDAYS : EVERY_DAY)
  if (hours !== null) return hours
  if (timezone === own.timezone) return own
  // The same times of the day, in another zone.
  const zones = moved.get(own) ?? new Map<string, Hours>()
  moved.set(own, zones)
  const other = zones.get(timezone) ?? own.in(timezone)
  zones.set(timezone, other)
  return other
}
