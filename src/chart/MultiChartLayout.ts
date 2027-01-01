import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'

import AstroneumChart from './AstroneumChart'

import type { AstroneumOptions, AstroneumHandle, SymbolInfo, Period } from '@/types'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Number of charts in a multi-chart view. */
export type MultiChartCount = 2 | 4 | 8 | 16

/** A slot configuration within the layout. */
export interface MultiChartSlot {
  symbol: SymbolInfo
  period: Period
}

/** Options for creating a MultiChartLayout. */
export interface MultiChartLayoutOptions extends Omit<AstroneumOptions, 'symbol' | 'period'> {
  /** The DOM element (or id) to render the layout into. */
  container: string | HTMLElement
  /**
   * Number of charts to display. Determines the grid.
   * 2  → 1×2 (two columns)
   * 4  → 2×2
   * 8  → 2×4
   * 16 → 4×4
   */
  count?: MultiChartCount
  /** Initial slot configuration. Defaults to the first symbol/period for all slots. */
  slots?: MultiChartSlot[]
  /** Symbol / period used for slots with no explicit configuration. */
  symbol: SymbolInfo
  period: Period
  /** Whether to sync crosshair across all charts (default: true). */
  syncCrosshair?: boolean
  /** Whether to sync symbol and period across all charts (default: false). */
  syncSymbolPeriod?: boolean
  /** localStorage key for layout persistence. Pass null to disable. */
  storageKey?: string | null
}

/** A single chart entry inside the layout. */
interface ChartEntry {
  container: HTMLDivElement
  instance: AstroneumHandle
  root: Root
}

// ---------------------------------------------------------------------------
// Grid helpers
// ---------------------------------------------------------------------------

const COUNTS: MultiChartCount[] = [2, 4, 8, 16]

interface GridDef { cols: number; rows: number }

function getGrid(count: MultiChartCount): GridDef {
  switch (count) {
    case 2: return { cols: 2, rows: 1 }
    case 4: return { cols: 2, rows: 2 }
    case 8: return { cols: 4, rows: 2 }
    case 16: return { cols: 4, rows: 4 }
    default: return { cols: 2, rows: 1 }
  }
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

interface PersistedLayout {
  count: MultiChartCount
  slots: MultiChartSlot[]
}

function saveLayout(key: string, data: PersistedLayout): void {
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch {
    // ignore quota errors
  }
}

function isSlot(value: unknown): value is MultiChartSlot {
  const slot = value as Partial<MultiChartSlot> | null
  return typeof slot?.symbol?.ticker === 'string' &&
    typeof slot.period?.multiplier === 'number' &&
    typeof slot.period.timespan === 'string'
}

/** What is in the storage may come from another version or from the user; only valid parts are used. */
function loadLayout(key: string): { count?: MultiChartCount; slots: Array<MultiChartSlot | undefined> } {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null') as { count?: unknown; slots?: unknown } | null
    return {
      count: COUNTS.find(count => count === data?.count),
      slots: Array.isArray(data?.slots) ? data.slots.map(slot => isSlot(slot) ? slot : undefined) : []
    }
  } catch {
    return { slots: [] }
  }
}

// ---------------------------------------------------------------------------
// MultiChartLayout
// ---------------------------------------------------------------------------

/**
 * Manages a grid of Astroneum chart instances inside a single container.
 *
 * @example
 * ```ts
 * const layout = new MultiChartLayout({
 *   container: 'chart-root',
 *   count: 4,
 *   symbol: { ticker: 'AAPL' },
 *   period: { multiplier: 1, timespan: 'day', text: 'D' },
 *   datafeed: myDatafeed,
 *   storageKey: 'my-layout'
 * })
 * ```
 */
export default class MultiChartLayout {
  private _container: HTMLElement
  private _count: MultiChartCount
  private _charts: ChartEntry[] = []
  private readonly _initialSlots: Array<MultiChartSlot | undefined>
  private _theme: string | undefined
  private _locale: string | undefined
  private _options: MultiChartLayoutOptions
  private _storageKey: string | null
  private _syncCrosshair: boolean
  private _syncSymbolPeriod: boolean
  private _activeIndex = 0
  private _wrapperEl: HTMLDivElement | null = null

  constructor(options: MultiChartLayoutOptions) {
    this._options = options
    this._theme = options.theme
    this._locale = options.locale
    this._count = options.count ?? 2
    this._storageKey = options.storageKey !== undefined ? options.storageKey : 'astroneum-multi-layout'
    this._syncCrosshair = options.syncCrosshair ?? true
    this._syncSymbolPeriod = options.syncSymbolPeriod ?? false

    // Resolve container
    if (typeof options.container === 'string') {
      const el = document.getElementById(options.container)
      if (!el) throw new Error(`MultiChartLayout: container #${options.container} not found`)
      this._container = el
    } else {
      this._container = options.container
    }

    const persisted = this._storageKey ? loadLayout(this._storageKey) : { slots: [] }
    this._count = persisted.count ?? this._count
    const slots = options.slots ?? []
    this._initialSlots = Array.from({ length: Math.max(persisted.slots.length, slots.length) }, (_, i) => persisted.slots[i] ?? slots[i])

    this._render()
  }

  // -------------------------------------------------------------------------
  // Private
  // -------------------------------------------------------------------------

  private _render(): void {
    const wrapper = document.createElement('div')
    wrapper.className = 'astroneum-multi-layout'
    Object.assign(wrapper.style, {
      display: 'grid',
      width: '100%',
      height: '100%',
      gap: '2px',
      boxSizing: 'border-box'
    })
    this._wrapperEl = wrapper
    // In the page first, so that the charts are created at their real size
    this._container.innerHTML = ''
    this._container.appendChild(wrapper)
    this._updateCells()
  }

  /** Adds or removes charts until there are as many as the grid has cells. The others stay as they are. */
  private _updateCells(): void {
    const { cols, rows } = getGrid(this._count)
    Object.assign(this._wrapperEl!.style, {
      gridTemplateColumns: `repeat(${cols}, 1fr)`,
      gridTemplateRows: `repeat(${rows}, 1fr)`
    })
    for (const { root, container } of this._charts.splice(this._count)) {
      root.unmount()
      container.remove()
    }
    while (this._charts.length < this._count) this._addChart(this._charts.length)
    this._setActive(Math.min(this._activeIndex, this._count - 1))
  }

  private _addChart(index: number): void {
    const slot = this._initialSlots[index] ?? { symbol: this._options.symbol, period: this._options.period }
    const cellEl = document.createElement('div')
    cellEl.className = 'astroneum-multi-cell'
    Object.assign(cellEl.style, {
      position: 'relative',
      overflow: 'hidden',
      minWidth: '0',
      minHeight: '0'
    })
    // Click to set active
    cellEl.addEventListener('click', () => { this._setActive(index) }, { capture: true })
    this._wrapperEl!.appendChild(cellEl)

    // Build per-chart options (omit symbol/period from template)
    const slotOptions: AstroneumOptions = {
      ...this._options,
      theme: this._theme,
      locale: this._locale,
      symbol: slot.symbol,
      period: slot.period,
      drawingBarVisible: false // in multi-layout, drawing bar takes too much space
    }

    let chartHandle: AstroneumHandle | null = null
    const root = createRoot(cellEl)
    flushSync(() => {
      root.render(
        React.createElement(AstroneumChart, {
          ...slotOptions,
          style: { width: '100%', height: '100%', ...slotOptions.style }, // of the cell
          ref: (chart: AstroneumHandle | null) => { if (chart) chartHandle = chart }
        })
      )
    })
    if (!chartHandle) throw new Error('MultiChartLayout: chart initialization failed')
    const entry: ChartEntry = { container: cellEl, instance: chartHandle, root }
    this._charts.push(entry)

    // Crosshair sync: every chart shows the others' crosshair at the same time.
    if (this._syncCrosshair) {
      entry.instance.onCrosshairMove((data: unknown) => {
        for (const other of this._charts) {
          if (other !== entry) other.instance.setCrosshair(data)
        }
      })
    }
  }

  private _setActive(index: number): void {
    const prev = this._charts[this._activeIndex]
    if (prev) {
      prev.container.style.outline = ''
    }
    this._activeIndex = index
    const next = this._charts[index]
    if (next) {
      next.container.style.outline = '2px solid #1677ff'
    }
  }

  private _destroy(): void {
    for (const { root } of this._charts) {
      root.unmount()
    }
    this._charts = []
    if (this._wrapperEl) {
      this._wrapperEl.remove()
      this._wrapperEl = null
    }
  }

  private _persist(): void {
    if (!this._storageKey) return
    // From the charts: their toolbar changes the symbol and the period as well.
    const slots = this._charts.map(({ instance }) => ({ symbol: instance.getSymbol(), period: instance.getPeriod() }))
    saveLayout(this._storageKey, { count: this._count, slots })
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /** Change the layout grid (2 | 4 | 8 | 16). The charts that remain keep their state. */
  setCount(count: MultiChartCount): void {
    this._count = count
    this._updateCells()
    this._persist()
  }

  /** Get the count of charts. */
  getCount(): MultiChartCount {
    return this._count
  }

  /** Get the chart instance at a given index. */
  getChart(index: number): AstroneumHandle | undefined {
    return this._charts[index]?.instance
  }

  /** Get all chart instances. */
  getAllCharts(): AstroneumHandle[] {
    return this._charts.map(c => c.instance)
  }

  /** Get the index of the currently active (focused) chart. */
  getActiveIndex(): number {
    return this._activeIndex
  }

  /** Get the currently active chart instance. */
  getActiveChart(): AstroneumHandle | undefined {
    return this._charts[this._activeIndex]?.instance
  }

  /**
   * Set the symbol for a specific chart slot (or all slots if syncSymbolPeriod is on).
   */
  setSymbol(symbol: SymbolInfo, index?: number): void {
    const targets = this._syncSymbolPeriod
      ? this._charts.map((_, i) => i)
      : [index ?? this._activeIndex]

    for (const i of targets) {
      const chart = this._charts[i]
      if (chart) {
        chart.instance.setSymbol(symbol)
      }
    }
    this._persist()
  }

  /**
   * Set the period for a specific chart slot (or all slots if syncSymbolPeriod is on).
   */
  setPeriod(period: Period, index?: number): void {
    const targets = this._syncSymbolPeriod
      ? this._charts.map((_, i) => i)
      : [index ?? this._activeIndex]

    for (const i of targets) {
      const chart = this._charts[i]
      if (chart) {
        chart.instance.setPeriod(period)
      }
    }
    this._persist()
  }

  /** Set theme for all charts. */
  setTheme(theme: string): void {
    this._theme = theme
    for (const { instance } of this._charts) {
      instance.setTheme(theme)
    }
  }

  /** Set locale for all charts. */
  setLocale(locale: string): void {
    this._locale = locale
    for (const { instance } of this._charts) {
      instance.setLocale(locale)
    }
  }

  /** Save current layout to localStorage immediately. */
  saveLayout(): void {
    this._persist()
  }

  /** Destroy all charts and clean up the DOM. */
  destroy(): void {
    this._destroy()
  }
}
