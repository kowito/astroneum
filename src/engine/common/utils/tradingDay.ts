const DAY = 86_400_000

const clocks = new Map<string, Intl.DateTimeFormat | null>()

/** Milliseconds that the clocks of `timezone` are ahead of UTC at `time`. */
function offsetAt (time: number, timezone: string): number {
  if (timezone === 'UTC') return 0
  let clock = clocks.get(timezone)
  if (clock === undefined) {
    try {
      clock = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric'
      })
    } catch {
      // An unknown name must not stop the indicator: it goes by UTC then.
      clock = null
    }
    clocks.set(timezone, clock)
  }
  if (clock === null) return 0
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {}
  for (const { type, value } of clock.formatToParts(time)) parts[type] = Number(value)
  const { year = 1970, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts
  return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(time / 1000) * 1000
}

/** The next midnight after `time`, on the clocks of `timezone`. */
function endOfDay (time: number, timezone: string): number {
  const offset = offsetAt(time, timezone)
  const midnight = (Math.floor((time + offset) / DAY) + 1) * DAY
  // The clocks may be changed in the course of the day.
  return midnight - offsetAt(midnight - offset, timezone)
}

/** Ends of the days found so far, by time zone and first bar: live ticks ask for the same ones each time. */
const knownEnds = new Map<string, number>()
const MAX_KNOWN_ENDS = 20_000

/**
 * Returns a function that tells whether a bar is the first one of a trading day.
 * It has to be called with every bar in turn, oldest first.
 */
export function createDayDetector (timezone = 'UTC'): (timestamp: number) => boolean {
  let end = -Infinity
  return timestamp => {
    if (timestamp < end) return false
    const key = `${timezone}|${timestamp}`
    let known = knownEnds.get(key)
    if (known === undefined) {
      known = endOfDay(timestamp, timezone)
      if (knownEnds.size >= MAX_KNOWN_ENDS) knownEnds.clear()
      knownEnds.set(key, known)
    }
    end = known
    return true
  }
}
