/**
 * SessionVisualizer — renders the open, high, low and close of the last regular
 * session as persistent chart overlays, and shades the bars of extended hours.
 *
 * Usage:
 *   const sv = new SessionVisualizer(chart, { timezone: 'America/New_York' })
 *   sv.enable()
 *   // updates itself when bars are added or the chart scrolls/zooms
 *   sv.disable()
 */

import { registerOverlay } from '@/engine'
import type { Chart, CandleData, OverlayTemplate } from '@/engine'

export interface SessionConfig {
  /** IANA timezone, e.g. 'America/New_York'. Default: 'America/New_York' */
  timezone?: string
  /** Regular market open hour (0-23) in the configured timezone. Default: 9 (9:30 AM ET) */
  openHour?: number
  /** Regular market open minute. Default: 30 */
  openMinute?: number
  /** Regular market close hour. Default: 16 (4:00 PM ET) */
  closeHour?: number
  /** Regular market close minute. Default: 0 */
  closeMinute?: number
  /** Whether to shade the intraday bars that start outside the regular session. Default: true */
  showExtendedHours?: boolean
  /** Whether to show session high/low/open/close lines. Default: true */
  showSessionLevels?: boolean
}

const SESSION_GUIDE_GROUP = '__session_guides__'
const EXTENDED_HOURS = '__extended_hours__'

/** Faint, because overlays lie on top of the candles. */
const EXTENDED_HOURS_COLOR = 'rgba(120,123,134,0.1)'

/** Each pair of points is the first and the last bar of a band. One overlay holds them all. */
const extendedHours: OverlayTemplate = {
  name: EXTENDED_HOURS,
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ chart, coordinates, bounding }) => {
    const { bar } = chart.getBarSpace()
    const bands = []
    for (let i = 0; i + 1 < coordinates.length; i += 2) {
      const x = coordinates[i].x - bar / 2
      bands.push({ x, y: 0, width: coordinates[i + 1].x + bar / 2 - x, height: bounding.height })
    }
    return {
      type: 'rect',
      ignoreEvent: true,
      attrs: bands,
      styles: { style: 'fill', color: EXTENDED_HOURS_COLOR, borderRadius: 0 }
    }
  }
}

const DAY_MINUTES = 1440

/** How far back the last session is searched: markets close for a long weekend at most. */
const MAX_SESSION_AGE_MS = 7 * DAY_MINUTES * 60_000

/** No clock is changed within a quarter of an hour, so its bars share one look at the time zone. */
const QUARTER_MS = 15 * 60_000
const MAX_KNOWN_OFFSETS = 50_000

function maxInArray(arr: number[]): number {
  let max = -Infinity
  for (let i = 0; i < arr.length; i++) { if (arr[i] > max) max = arr[i] }
  return max
}

function minInArray(arr: number[]): number {
  let min = Infinity
  for (let i = 0; i < arr.length; i++) { if (arr[i] < min) min = arr[i] }
  return min
}

export class SessionVisualizer {
  private _chart: Chart
  private _config: Required<SessionConfig>
  private _enabled = false
  private _animFrame: number | null = null
  /** The levels on the chart, to leave them alone while the chart is panned. */
  private _shownLevels = ''
  /** The same for the shaded bands. */
  private _shownBands = ''
  /** Minutes that the clock is ahead of UTC, by quarter of an hour. */
  private readonly _offsets = new Map<number, number>()
  private readonly _clock: Intl.DateTimeFormat
  private readonly _onVisibleRangeChange = (): void => { this.refresh() }

  constructor(chart: Chart, config: SessionConfig = {}) {
    this._chart = chart
    this._config = {
      timezone: config.timezone ?? 'America/New_York',
      openHour: config.openHour ?? 9,
      openMinute: config.openMinute ?? 30,
      closeHour: config.closeHour ?? 16,
      closeMinute: config.closeMinute ?? 0,
      showExtendedHours: config.showExtendedHours ?? true,
      showSessionLevels: config.showSessionLevels ?? true,
    }
    this._clock = new Intl.DateTimeFormat('en-US', {
      timeZone: this._config.timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    })
  }

  get enabled(): boolean { return this._enabled }

  enable(): void {
    if (this._enabled) return
    this._enabled = true
    registerOverlay(extendedHours)
    this._chart.subscribeAction('onVisibleRangeChange', this._onVisibleRangeChange)
    this._refresh()
  }

  disable(): void {
    if (!this._enabled) return
    this._enabled = false
    this._chart.unsubscribeAction('onVisibleRangeChange', this._onVisibleRangeChange)
    this._removeGuides()
    this._removeBands()
    if (this._animFrame !== null) {
      cancelAnimationFrame(this._animFrame)
      this._animFrame = null
    }
  }

  toggle(): void {
    if (this._enabled) { this.disable() } else { this.enable() }
  }

  /** Recomputes the levels and the shading in the next frame. Runs by itself when the visible range changes. */
  refresh(): void {
    if (!this._enabled) return
    if (this._animFrame !== null) cancelAnimationFrame(this._animFrame)
    this._animFrame = requestAnimationFrame(() => {
      this._animFrame = null
      this._refresh()
    })
  }

  /** Minutes since 1970 on the clock of the configured timezone. */
  private _localMinutes(timestamp: number): number {
    const quarter = Math.floor(timestamp / QUARTER_MS)
    let offset = this._offsets.get(quarter)
    if (offset === undefined) {
      const start = quarter * QUARTER_MS
      const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {}
      for (const { type, value } of this._clock.formatToParts(start)) parts[type] = Number(value)
      const { year = 1970, month = 1, day = 1, hour = 0, minute = 0 } = parts
      offset = (Date.UTC(year, month - 1, day, hour, minute) - start) / 60_000
      if (this._offsets.size >= MAX_KNOWN_OFFSETS) this._offsets.clear()
      this._offsets.set(quarter, offset)
    }
    return Math.floor(timestamp / 60_000) + offset
  }

  /** The day of the regular session that a bar starts in, or null outside the session. */
  private _sessionDay(timestamp: number): number | null {
    const { openHour, openMinute, closeHour, closeMinute } = this._config
    const open = openHour * 60 + openMinute
    // A session may go past midnight; the same open and close mean the whole day.
    const length = (closeHour * 60 + closeMinute - open + DAY_MINUTES - 1) % DAY_MINUTES + 1
    const sinceOpen = this._localMinutes(timestamp) - open
    const day = Math.floor(sinceOpen / DAY_MINUTES)
    return sinceOpen - day * DAY_MINUTES < length ? day : null
  }

  /** The bars of the last regular session. For bars of a day or more, the last bar. */
  private _lastSession(data: CandleData[]): CandleData[] {
    const last = data[data.length - 1]

    const bars: CandleData[] = []
    let sessionDay: number | null = null
    for (let i = data.length - 1; i >= 0; i--) {
      const bar = data[i]
      if (last.timestamp - bar.timestamp > MAX_SESSION_AGE_MS) break
      const day = this._sessionDay(bar.timestamp)
      if (day === null) continue
      if (sessionDay !== null && day !== sessionDay) break
      sessionDay = day
      bars.push(bar)
    }
    return bars.length > 0 ? bars.reverse() : [last]
  }

  /** The first and the last bar of every stretch outside the regular session, one after the other. */
  private _extendedHours(data: CandleData[]): number[] {
    const timespan = this._chart.getPeriod()?.timespan
    if (timespan !== 'second' && timespan !== 'minute' && timespan !== 'hour') return []

    // One screen more on either side: the bands are there when the chart is moved.
    const { from, to } = this._chart.getVisibleRange()
    const margin = to - from
    const end = Math.min(data.length, to + margin)
    const edges: number[] = []
    let inBand = false
    for (let i = Math.max(0, from - margin); i < end; i++) {
      const { timestamp } = data[i]
      if (this._sessionDay(timestamp) !== null) {
        inBand = false
      } else if (inBand) {
        edges[edges.length - 1] = timestamp
      } else {
        edges.push(timestamp, timestamp)
        inBand = true
      }
    }
    return edges
  }

  private _refresh(): void {
    const data = this._chart.getDataList()
    if (this._config.showSessionLevels) this._showLevels(data)
    if (this._config.showExtendedHours) this._showBands(this._extendedHours(data))
  }

  private _showBands(edges: number[]): void {
    const key = edges.join()
    if (key === this._shownBands) return
    if (edges.length === 0) {
      this._removeBands()
      return
    }
    this._shownBands = key
    const points = edges.map(timestamp => ({ timestamp }))
    try {
      if (this._chart.overrideOverlay({ groupId: EXTENDED_HOURS, points })) return
      this._chart.createOverlay({
        name: EXTENDED_HOURS,
        groupId: EXTENDED_HOURS,
        lock: true,
        // Below the drawings, which start at 0.
        zLevel: -1,
        points
      })
    } catch { /* chart may be disposed */ }
  }

  private _removeBands(): void {
    this._shownBands = ''
    try { this._chart.removeOverlay({ groupId: EXTENDED_HOURS }) } catch { /* ignore */ }
  }

  private _showLevels(data: CandleData[]): void {
    const sessionBars = data.length > 0 ? this._lastSession(data) : []
    const prices = sessionBars.length === 0
      ? []
      : [
          sessionBars[0].open,
          sessionBars[sessionBars.length - 1].close,
          maxInArray(sessionBars.map(b => b.high)),
          minInArray(sessionBars.map(b => b.low))
        ]
    const key = prices.join()
    if (key === this._shownLevels) return
    this._removeGuides()
    this._shownLevels = key

    if (prices.length > 0) {
      const [openPrice, closePrice, high, low] = prices
      const levels = [
        { price: openPrice, label: 'Open', color: 'rgba(41,98,255,0.45)', style: 'solid' as const },
        { price: closePrice, label: 'Close', color: 'rgba(255,255,255,0.35)', style: 'dashed' as const },
        { price: high, label: 'High', color: 'rgba(34,171,148,0.45)', style: 'solid' as const },
        { price: low, label: 'Low', color: 'rgba(247,82,95,0.45)', style: 'solid' as const },
      ]

      for (const lvl of levels) {
        try {
          this._chart.createOverlay({
            name: 'priceLine',
            groupId: SESSION_GUIDE_GROUP,
            lock: true,
            visible: true,
            mode: 'normal',
            points: [{ value: lvl.price }],
            extendData: lvl.label,
            styles: {
              line: {
                color: lvl.color,
                size: 1,
                style: lvl.style,
                dashedValue: [4, 4],
              },
            },
          })
        } catch { /* chart may be disposed */ }
      }
    }
  }

  private _removeGuides(): void {
    this._shownLevels = ''
    try { this._chart.removeOverlay({ groupId: SESSION_GUIDE_GROUP }) } catch { /* ignore */ }
  }
}

export default SessionVisualizer
